import { normalizeChatMessageParts, type ChatMessagePart } from "../protocol/chat-message.ts";
import { normalizeTokenUsage } from "../utils/token-usage.ts";
import { getMediaMessages, isMediaMessage, mediaOwner } from "../media/context.ts";
import { getAutomationRuntime } from '../automation/runtime.ts';
import { registerAutomationToolGuard } from '../automation/tool-guard.ts';
import type { MediaAttachment } from "../media/media-input.ts";
import { deliveryReceiptsFromEntries } from "../artifacts/file-delivery.ts";
/**
 * Session Management RPC Handlers
 *
 * Handles session lifecycle: new, resume, list, and switch sessions.
 * Each creates/opens JSONL storage, builds a new AgentHarness, and
 * updates the shared refs.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AgentHarness } from "../vendor/agent/harness/agent-harness.ts";
import type { AgentHarnessOptions } from "../vendor/agent/harness/types.ts";
import { Session } from "../vendor/agent/harness/session/session.ts";
import { JsonlSessionStorage } from "../vendor/agent/harness/session/jsonl-storage.ts";
import type { Skill } from "../vendor/agent/harness/types.ts";
import type { Model } from "../vendor/ai/base.ts";
import type { RpcCommand, ConversationMode } from "../utils/types.ts";
import { emitEvent, setCurrentSessionId } from "../rpc.ts";
import { resetAllModuleState } from "../agent-state.ts";
import { createLogger } from "../utils/logger.ts";
import { getSessionsDir, isConversationMode, readModeMetadata, writeModeMetadata } from "../config.ts";
import { createActivityLogger, type ActivityLogger } from "../utils/activity-logger.ts";
import { ensureDir } from "../utils/ensure-dir.ts";
import { isSafeSessionId } from "../utils/session-id.ts";
import { editSessionGroup, groupGatewaySession, sessionGroups } from "../session-groups.ts";
import { openOrCreateSessionStorage, repairSessionTree } from "../session-storage.ts";
import { automationResultSummary, automationToolIdentity, redactSensitiveData, subscribeToHarnessEvents } from "../harness-events.ts";
import { buildSystemPrompt } from "../system-prompt.ts";
import { clearPendingOrchestration, hasIncompleteOrchestration, readOrchestrationState } from "../long-task-orchestrator.ts";
import { getDeliveryManager, notifyHarnessReplaced } from "../extensions/index.ts";
import { registerLlmMetadataHook, registerMainLlmContextThrottle } from "../llm-metadata-hook.ts";
import { stripDeliveryDecision } from "../protocol/agent-result-schema.ts";
import { parseSessionRuntimeContextInput, type SessionRuntimeContextInput } from "../runtime-context.ts";
import { withSessionTransition } from "../session-transition-state.ts";
import {
  type HandlerDeps,
  type HandlerMutableState,
  messageText,
  saveSessionName,
  INTERNAL_PATTERNS,
} from "./types.ts";

const log = createLogger("core");
export { isSafeSessionId };

// Only the persisted branch knows which generic MCP calls targeted automation.
// Apply the live disclosure policy before sending display history to any client.
function displayParts(message: unknown, calls: Map<string, boolean>, visibleText = ''): ChatMessagePart[] {
  let remaining = visibleText.length;
  return normalizeChatMessageParts(message).flatMap((part): ChatMessagePart[] => {
    if (part.type === 'text') {
      // The trailing delivery decision can span multiple native text blocks.
      const text = part.text.slice(0, remaining).replace(/\nhogagent-media-control:[0-9a-f-]{36}/g, '');
      remaining = Math.max(0, remaining - part.text.length);
      return text ? [{ type: 'text', text }] : [];
    }
    if (part.type === 'toolCall') {
      const automation = automationToolIdentity(part.name, part.arguments);
      if (part.id) calls.set(part.id, !!automation);
      return [{ ...part, arguments: automation ?? redactSensitiveData(part.arguments) }];
    }
    if (part.type === 'toolResult') {
      const known = part.toolCallId ? calls.get(part.toolCallId) : undefined;
      const hidden = known || automationToolIdentity(part.name ?? '')
        || (known === undefined && (!part.name || part.name === 'mcp_call_tool'));
      const output = hidden ? automationResultSummary({ content: part.output }, part.isError ? 'error' : 'completed')
        : redactSensitiveData(part.output);
      return [{ ...part, output }];
    }
    return [part];
  });
}

export function createSessionHandlers(deps: HandlerDeps, state: HandlerMutableState) {
  const { harnessRef, config, toolRegistry, allSkills, executionEnv } = deps;

  // Track the sessionId bound to the current Harness (separate from config.sessionId)
  // A writable display switch can change config.sessionId without rebinding the Harness.
  let harnessSessionId = config.sessionId;

  // Track the actual session data source loaded in Harness memory
  // A writable display switch invalidates this marker so resume rebuilds the Harness.
  // Read-only history must leave both markers untouched, including during execution.
  let harnessLoadedSessionId = config.sessionId;

  // ─── Helper: Build harness options for a new/resumed session ──────────

  function buildHarnessOptions(session: Session): AgentHarnessOptions {
    return {
      env: executionEnv,
      session,
      model: harnessRef.current.getModel(),
      tools: toolRegistry.snapshotTopLevel(),
      thinkingLevel: (state.quickThinkingOverride ? state.savedThinkingLevel : null)
        ?? harnessRef.current.getThinkingLevel(),
      resources: { skills: allSkills },
      getApiKeyAndHeaders: deps.resolveMainLlmAuth,
      systemPrompt: ({ env: _env, model, activeTools, resources }) => {
        return buildSystemPrompt({
          workspaceDir: config.workspaceDir,
          sessionTaskDir: config.sessionTaskDir,
          model,
          skills: (resources.skills ?? []) as Skill[],
          activeTools,
          currentMode: deps.currentModeRef.value,
          theme: config.theme,
          projectDir: config.projectDir,
          runtimeContext: deps.runtimeContext.getSnapshot(),
        });
      },
    } as AgentHarnessOptions;
  }

  interface PreparedSessionTransition {
    sessionId: string;
    sessionTaskDir: string;
    session: Session;
    harness: AgentHarness;
    activityLogger: ActivityLogger;
    unsubscribe: () => void;
  }

  /** Build and wire the target Harness without changing the active session. */
  function prepareSessionTransition(
    sessionId: string,
    sessionTaskDir: string,
    session: Session,
  ): PreparedSessionTransition {
    const harness = new AgentHarness(buildHarnessOptions(session));
    const activityLogger = createActivityLogger(join(sessionTaskDir, "log.txt"));
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeToHarnessEvents(harness, activityLogger, config);
      // These hooks read mutable tracking/config only when a request begins, so
      // registering them during preparation does not expose the target early.
      registerLlmMetadataHook(harness, deps.llmTracking);
      registerAutomationToolGuard(harness);
      registerMainLlmContextThrottle(harness);
    } catch (error) {
      unsubscribe?.();
      activityLogger.close();
      throw error;
    }
    return { sessionId, sessionTaskDir, session, harness, activityLogger, unsubscribe };
  }

  /** Retire the old Harness, then synchronously publish one prepared target. */
  async function commitSessionTransition(
    prepared: PreparedSessionTransition,
    suppliedSessionContext: SessionRuntimeContextInput | undefined,
    mode: ConversationMode | null,
    lockSessionName: boolean,
  ): Promise<void> {
    // Reconcile the prepared snapshot and publish under the tool-write queue.
    // Extension callbacks run after releasing it because they may register tools.
    let published = false;
    try {
      await withSessionTransition(async () => {
        // Abort may wait for an executing extension tool that itself registers tools.
        // Never hold the registry queue while waiting for that tool to unwind.
        try { await harnessRef.current.abort(); } catch { /* Harness may already be idle. */ }
        await toolRegistry.withStableTools(async () => {
          const tools = toolRegistry.snapshotTopLevel();
          await prepared.harness.setTools(tools, tools.map(tool => tool.name));
          getAutomationRuntime()?.resetSession();
          deps.activityLoggerRef.current.close();
          if (state.unsubscribe) state.unsubscribe();
          deps.runtimeContext.bindSession(
            prepared.sessionId,
            prepared.sessionTaskDir,
            suppliedSessionContext,
          );
          config.sessionId = prepared.sessionId;
          config.sessionTaskDir = prepared.sessionTaskDir;
          config.projectId = undefined;
          config.projectDir = undefined;
          setCurrentSessionId(prepared.sessionId);
          harnessRef.current = prepared.harness;
          deps.sessionRef.current = prepared.session;
          deps.activityLoggerRef.current = prepared.activityLogger;
          state.unsubscribe = prepared.unsubscribe;
          harnessSessionId = prepared.sessionId;
          harnessLoadedSessionId = prepared.sessionId;
          deps.llmTracking.sessionId = prepared.sessionId;
          deps.currentModeRef.value = mode;

          state.switchedSession = false;
          state.sessionNameSaved = lockSessionName;
          state.quickThinkingOverride = false;
          state.savedThinkingLevel = null;
          resetSessionState();
          published = true;
        });

        // Extension notifications are failure-isolated internally and observe the
        // fully committed Harness/runtime/config tuple.
        await notifyHarnessReplaced(prepared.harness);
      });
    } finally {
      if (!published) {
        prepared.unsubscribe();
        prepared.activityLogger.close();
      }
    }
  }

  // ─── Helper: Reset session-scoped state ───────────────────────────────

  function resetSessionState(): void {
    clearPendingOrchestration();
    // Reset ALL module-level flags (internalMode, suppressUserBubble,
    // complexAssistantCount, mainTurnStarted, pre-planning clarification,
    // buffered message) — keep in sync with resetAllModuleState()
    resetAllModuleState();
  }

  // ─── onNewSession ────────────────────────────────────────────────────

  async function onNewSession(command: RpcCommand): Promise<void> {
    let suppliedSessionContext: SessionRuntimeContextInput | undefined;
    try {
      suppliedSessionContext = command.session_context === undefined
        ? undefined
        : parseSessionRuntimeContextInput(command.session_context);
    } catch (err) {
      emitEvent({
        type: "error",
        error: err instanceof Error ? err.message : String(err),
        command_type: "new_session",
      });
      return;
    }
    // 1. Validate session ID before any destructive operations
    const customId = command.session_id;
    if (customId !== undefined && typeof customId !== "string") {
      emitEvent({
        type: "error",
        error: "session_id must be a string",
        command_type: "new_session",
      });
      return;
    }
    let newSessionId: string;
    if (customId && customId.trim()) {
      newSessionId = customId.trim();
      if (!isSafeSessionId(newSessionId)) {
        emitEvent({
          type: "error",
          error: "session_id contains illegal characters",
          command_type: "new_session",
        });
        return;
      }
      // Guard: reject IDs that match existing sessions to prevent data loss
      const sessionsDir = getSessionsDir(config.user);
      const existingFile = join(sessionsDir, `${newSessionId}.jsonl`);
      if (existsSync(existingFile)) {
        emitEvent({
          type: "error",
          error: `Session '${newSessionId}' already exists. Use switch_session or resume_session to access historical sessions.`,
          command_type: "new_session",
        });
        return;
      }
    } else {
      newSessionId = crypto.randomUUID();
    }

    const sessionTaskDir = join(config.workspaceDir, "tasks", newSessionId);
    const sessionsDir = getSessionsDir(config.user);
    const sessionFilePath = join(sessionsDir, `${newSessionId}.jsonl`);
    let prepared: PreparedSessionTransition;
    try {
      // Phase 1 — prepare target resources while the old session remains fully
      // active. A failure here does not close its logger, unsubscribe events, or
      // publish target config/runtime state.
      await ensureDir(sessionTaskDir);
      const storage = await openOrCreateSessionStorage(
        executionEnv,
        sessionFilePath,
        config.workspaceDir,
        newSessionId,
      );
      prepared = prepareSessionTransition(newSessionId, sessionTaskDir, new Session(storage));
    } catch (error) {
      log.error("Failed to prepare new session", { error: String(error) });
      emitEvent({
        type: "error",
        error: `Failed to create session: ${error instanceof Error ? error.message : String(error)}`,
        command_type: "new_session",
      });
      return;
    }

    // Phase 2 — retire the old Harness and publish the prepared target.
    await commitSessionTransition(prepared, suppliedSessionContext, null, false);
    groupGatewaySession(config.user, newSessionId);
    log.info("New session created", { sessionId: newSessionId });
    // A new session has no historical-file boundary for automatic delivery.
    getDeliveryManager()?.setAutoDeliveryModifiedAfter(null);

    emitEvent({ type: "session_created", session_id: newSessionId });
  }

  // ─── onResumeSession ──────────────────────────────────────────────────

  async function onResumeSession(command: RpcCommand): Promise<void> {
    // Resume a historical session as writable (in-process, no restart needed)
    if (command.mode !== undefined && !isConversationMode(command.mode)) {
      emitEvent({
        type: "error",
        error: "resume_session.mode must be quick, standard, or long_task",
        command_type: "resume_session",
      });
      return;
    }
    const requestedMode = isConversationMode(command.mode) ? command.mode : undefined;
    const sessionId = typeof command.session_id === "string" ? command.session_id : undefined;
    if (!sessionId) {
      emitEvent({
        type: "error",
        error: "resume_session requires 'session_id' field",
        command_type: "resume_session",
      });
      return;
    }
    if (!isSafeSessionId(sessionId)) {
      emitEvent({
        type: "error",
        error: "session_id contains illegal characters",
        command_type: "resume_session",
      });
      return;
    }
    let suppliedSessionContext: SessionRuntimeContextInput | undefined;
    try {
      suppliedSessionContext = command.session_context === undefined
        ? undefined
        : parseSessionRuntimeContextInput(command.session_context);
    } catch (err) {
      emitEvent({
        type: "error",
        error: err instanceof Error ? err.message : String(err),
        command_type: "resume_session",
      });
      return;
    }
    // Guard: skip if Harness is already bound to this session AND loaded data matches (fast path)
    // Writable display switches invalidate harnessLoadedSessionId; read-only views do not.
    if (sessionId === harnessSessionId && sessionId === harnessLoadedSessionId) {
      log.info("Resume session skipped — already active", { sessionId });
      await withSessionTransition(() => toolRegistry.withStableTools(async () => {
        state.switchedSession = false;
        // Bug 8 fix: Recalculate taskDir using sessionId instead of relying on config.sessionTaskDir
        // (switch_session(read_only=false) may have updated config.sessionTaskDir to a different session)
        const correctTaskDir = join(config.workspaceDir, "tasks", sessionId);
        deps.runtimeContext.bindSession(sessionId, correctTaskDir, suppliedSessionContext);
        const hasIncomplete = hasIncompleteOrchestration(correctTaskDir);
        const modeMeta = readModeMetadata(correctTaskDir);
        deps.currentModeRef.value = requestedMode ?? modeMeta?.mode ?? null;
        state.sessionNameSaved = true;
        emitEvent({
          type: "ready",
          session_id: sessionId,
          _resumed: true,
          has_incomplete_orchestration: hasIncomplete,
          capabilities: deps.getCapabilitiesFn(),
          mode: deps.currentModeRef.value,
        });
      }));
      return;
    }
    const sessionsDir = getSessionsDir(config.user);
    const sessionFile = join(sessionsDir, `${sessionId}.jsonl`);
    if (!existsSync(sessionFile)) {
      emitEvent({
        type: "error",
        error: `Session not found: ${sessionId}`,
        command_type: "resume_session",
      });
      return;
    }

    const sessionTaskDir = join(config.workspaceDir, "tasks", sessionId);
    let prepared: PreparedSessionTransition;
    let restoredMode: ConversationMode | null;
    try {
      // Phase 1 — target storage validation/repair and Harness wiring happen
      // before any active-session state is retired or published.
      await ensureDir(sessionTaskDir);
      const storage = await openOrCreateSessionStorage(
        executionEnv,
        sessionFile,
        config.workspaceDir,
        sessionId,
      );
      await repairSessionTree(storage, sessionId);
      const resumedSession = new Session(storage);
      const modeMeta = readModeMetadata(sessionTaskDir);
      restoredMode = requestedMode ?? modeMeta?.mode ?? null;
      prepared = prepareSessionTransition(sessionId, sessionTaskDir, resumedSession);
    } catch (err) {
      log.error("Failed to prepare resumed session", { error: String(err) });
      emitEvent({
        type: "error",
        error: `Failed to resume session: ${err instanceof Error ? err.message : String(err)}`,
        command_type: "resume_session",
      });
      return;
    }

    log.info("Resuming session", { sessionId });
    await commitSessionTransition(prepared, suppliedSessionContext, restoredMode, true);
    groupGatewaySession(config.user, sessionId);
    // Only files written from this successful writable restoration onward may
    // be picked up by the automatic-delivery fallback.
    getDeliveryManager()?.setAutoDeliveryModifiedAfter(Date.now());

    emitEvent({
      type: "ready",
      session_id: sessionId,
      _resumed: true,
      has_incomplete_orchestration: hasIncompleteOrchestration(sessionTaskDir),
      capabilities: deps.getCapabilitiesFn(),
      mode: deps.currentModeRef.value,
    });
  }

  // ─── onListSessions ───────────────────────────────────────────────────

  async function onSessionGroup(command: RpcCommand): Promise<void> {
    try {
      await editSessionGroup(config.user, config.sessionId, command);
      onListSessions(command.request_id);
    } catch (error) {
      emitEvent({ type: "session_group_error", request_id: command.request_id,
        reason: error instanceof Error && error.message === "invalid_name" ? "invalid_name" : "save_failed" });
    }
  }

  function onListSessions(requestId?: unknown): void {
    const sessionsDir = getSessionsDir(config.user);
    const sessions: Array<{ id: string; title?: string; createdAt: string; messageCount: number }> = [];
    try {
      const files = existsSync(sessionsDir) ? readdirSync(sessionsDir).filter((f) => f.endsWith(".jsonl")).sort() : [];
      for (const file of files) {
        try {
          const sessionIdFromName = file.replace(/\.jsonl$/, "");
          const content = readFileSync(join(sessionsDir, file), "utf-8");
          const lines = content.split("\n").filter((l) => l.trim());
          if (lines.length === 0) continue;
          // Try to find session header (may not be the first line in some cases)
          let sessionId = sessionIdFromName;
          let createdAt = "";
          for (const line of lines) {
            try {
              const entry = JSON.parse(line);
              if (entry.type === "session" && entry.id) {
                sessionId = entry.id;
                createdAt = entry.timestamp || "";
                break;
              }
            } catch { /* skip */ }
          }
          // If no session header found, use file stat for timestamp
          if (!createdAt) {
            try {
              const stat = statSync(join(sessionsDir, file));
              createdAt = stat.birthtime.toISOString();
            } catch { createdAt = new Date().toISOString(); }
          }
          // Count user messages and scan for session_name in a single pass
          let userMessageCount = 0;
          let firstUserMessage = "";
          let sessionNameFromJsonl: string | undefined;
          for (const line of lines) {
            try {
              const entry = JSON.parse(line);
              if (entry.message?.role === "user") {
                userMessageCount++;
                if (!firstUserMessage) {
                  const text = entry.message.content?.[0]?.text || "";
                  // Skip system-internal prompts (clarification, orchestrator re-prompt, retry)
                  const isInternal = INTERNAL_PATTERNS.some((p) => p.test(text));
                  if (!isInternal && text.length >= 2) firstUserMessage = text.slice(0, 30);
                }
              }
              // Check for session_name in session_info entries (last write wins)
              if (entry.type === "session_info" && entry.name_kind === "session_name" && entry.name) {
                sessionNameFromJsonl = entry.name.slice(0, 30);
              }
            } catch { /* skip invalid lines */ }
          }
          // Try to get title: session_name > first prompt/goals > rolling values > first user message
          let title: string | undefined = sessionNameFromJsonl;
          if (!title) {
            try {
              const taskDir = join(config.workspaceDir, "tasks", sessionId);
              const modeMeta = readModeMetadata(taskDir);
              if (modeMeta?.firstOptimizedPrompt) {
                title = modeMeta.firstOptimizedPrompt.slice(0, 30);
              } else if (modeMeta?.firstGoals?.length) {
                title = modeMeta.firstGoals[0]!.slice(0, 30);
              } else if (modeMeta?.optimizedPrompt) {
                title = modeMeta.optimizedPrompt.slice(0, 30);
              } else if (modeMeta?.goals && modeMeta.goals.length > 0) {
                title = modeMeta.goals[0]!.slice(0, 30);
              }
            } catch { /* ignore */ }
          }
          if (!title) title = firstUserMessage || undefined;
          log.debug("Session list entry", { sessionId, file, userMessageCount, title: title?.slice(0, 20), lineCount: lines.length });
          // Skip empty sessions (no user messages) and clean up their files
          if (userMessageCount === 0) {
            // Bug 9 fix: Do not perform file deletion on read path (avoid concurrent ENOENT race condition)
            // Log only — empty session cleanup is handled by shutdown callbacks
            log.debug("Skipping empty session from list", { sessionId, lineCount: lines.length });
            continue; // always skip empty sessions from the list
          }
          sessions.push({
            id: sessionId,
            title,
            createdAt,
            messageCount: userMessageCount,
          });
        } catch { /* skip invalid files */ }
      }
      // Sort by creation time, newest first
      sessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } catch (err) {
      log.error("Failed to list sessions", { error: String(err) });
    }
    log.info("Session list result", { totalFiles: sessions.length, currentSessionId: config.sessionId, sessionIds: sessions.map(s => s.id.slice(0, 8)) });
    emitEvent({ type: "session_list", sessions, current_session_id: config.sessionId, request_id: requestId,
      ...sessionGroups(config.user, [config.sessionId, ...sessions.map(s => s.id)]) });
  }

  // ─── onSwitchSession ─────────────────────────────────────────────────

  async function onSwitchSession(command: RpcCommand): Promise<void> {
    const sessionId = typeof command.session_id === "string" ? command.session_id : undefined;
    const readOnly = command.read_only === true;
    const reportError = (error: string) => emitEvent({
      type: readOnly ? "session_history_error" : "error",
      session_id: sessionId,
      command_type: "switch_session",
      read_only: readOnly,
      error,
    });
    if (!sessionId) {
      reportError("switch_session requires 'session_id' field");
      return;
    }
    if (!isSafeSessionId(sessionId)) {
      reportError("session_id contains illegal characters");
      return;
    }
    const sessionsDir = getSessionsDir(config.user);
    const sessionFile = join(sessionsDir, `${sessionId}.jsonl`);
    if (!existsSync(sessionFile)) {
      reportError(`Session not found: ${sessionId}`);
      return;
    }
    try {
      // 1. Open session with auto-repair (handles missing headers)
      const storage = readOnly
        ? await JsonlSessionStorage.open(executionEnv, sessionFile)
        : await openOrCreateSessionStorage(executionEnv, sessionFile, config.workspaceDir, sessionId);
      if ((await storage.getMetadata()).id !== sessionId) throw new Error('Native history identity mismatch');

      // 2. Validate and repair session tree integrity
      if (!readOnly) await repairSessionTree(storage, sessionId);

      // 3. Read the complete active branch, including entries before compaction.
      const switchSession = new Session(storage);
      const branch = await switchSession.getBranch();
      const fullHistory = readOnly && command.full_history === true;
      const context = { messages: branch.flatMap(entry => entry.type === 'message' ? [entry.message] : []) };
      const messageEntries = new Map(branch.flatMap(entry => entry.type === 'message' ? [[entry.message, entry] as const] : []));
      // Classify the complete active branch before compaction or empty/tool-only
      // messages are filtered. A cumulative count cannot locate interleaved final
      // answers, follow-ups, or messages retained after compaction.
      const thinkingMessages = new Set<typeof context.messages[number]>();
      let internalReply = false;
      for (const entry of branch) {
        if (entry.type !== "message") continue;
        if (entry.message.role === "user") {
          const text = messageText(entry.message);
          const internalPrompt = INTERNAL_PATTERNS.some(pattern => pattern.test(text))
            || /^## Planning Only\b/.test(text)
            || /^Your previous response did not (?:provide a complete, valid execution plan|include the required structured output JSON block)\./.test(text);
          internalReply = internalPrompt && !/^## Task Execution Complete\b/.test(text);
        } else if (entry.message.role === "assistant" && internalReply) {
          thinkingMessages.add(entry.message);
        }
      }

      // Display reads the complete persisted branch; model compaction must not erase process history.
      // Consumption includes all persisted
      // assistant calls, including compacted history and abandoned retry branches.
      const messages: Array<{ role: string; content: string; type: string; stopReason?: string; attachments?: MediaAttachment[]; parts?: ChatMessagePart[]; id?: string; timestamp?: number | string; artifact_control_stripped?: true }> = [];
      const usageHistory: Array<{ input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: number }> = [];
      const persistedEntries = await switchSession.getEntries();
      const deliveryFiles = deliveryReceiptsFromEntries(persistedEntries, sessionId);
      for (const entry of persistedEntries) {
        if (entry.type !== "message" || entry.message.role !== "assistant") continue;
        const u = entry.message.usage;
        if (!u) continue;
        usageHistory.push({
          ...normalizeTokenUsage(u),
          cost: u.cost?.total || 0,
        });
      }
      let firstUserMessage = "";
      const branchMessages = branch.flatMap(entry => entry.type === "message" ? [entry.message] : []);
      const mediaRecords = getMediaMessages(branchMessages);
      const mediaById = new Map(mediaRecords.filter(record => record.details?.id).map(record => [record.details!.id, record]));
      const owners = new Map(mediaRecords.map(record => [record, mediaOwner(record, context.messages)]));
      const standalone = new Set(mediaRecords.filter(record => record.details?.text !== undefined && !owners.get(record)
        && (!record.details?.cue || mediaOwner(record, branchMessages))));
      const renderedStandalone = new Set<typeof mediaRecords[number]>();
      const renderStandalone = (record: typeof mediaRecords[number]) => {
        if (!standalone.has(record) || renderedStandalone.has(record)) return;
        renderedStandalone.add(record);
        const text = record.details!.text!;
        messages.push({ role: "user", content: text, type: "message", attachments: record.details!.attachments });
        if (!firstUserMessage && text.length >= 2) firstUserMessage = text.slice(0, 30);
      };
      // Media retained across compaction owns its original input, never a later user message.
      for (const record of standalone) if (!getMediaMessages(context.messages).some(item => item.details?.id === record.details?.id)) renderStandalone(record);
      const automationCalls = new Map<string, boolean>();
      for (const msg of context.messages) {
        if (isMediaMessage(msg)) { renderStandalone(mediaById.get(msg.details?.id) ?? msg); continue; }
        const role = msg.role;
        if (role === 'user') automationCalls.clear();
        const entry = messageEntries.get(msg);
        const nativeTime = (msg as { timestamp?: number | string }).timestamp;
        const identity = { ...(entry ? { id: entry.id } : {}), ...(nativeTime !== undefined ? { timestamp: nativeTime } : {}) };
        if (!fullHistory && role === "toolResult") {
          messages.push({ role, content: "", type: "message", parts: displayParts(msg, automationCalls), ...identity });
          continue;
        }
        if (fullHistory && role === 'assistant') {
          if (['error','aborted'].includes((msg as any).stopReason)) {
            // Preserve only the terminal boundary so capture can discard earlier
            // fragments of this turn; never expose its error/partial text.
            if (!thinkingMessages.has(msg)) messages.push({ role, content: '', type: 'message', stopReason: (msg as any).stopReason });
            continue;
          }
          if ((msg as any).content?.some?.((block: any) => block.type === 'toolCall')) continue;
        }
        if (role === "user" || role === "assistant") {
          const text = messageText(msg as any);
          const attached = role === "user" ? mediaRecords.filter(record => owners.get(record) === msg) : [];
          const pendingMedia = attached.flatMap(record => record.details?.attachments ?? []);
          // Skip internal user messages (system-generated prompts, clarification, etc.)
          if (role === "user") {
            const isInternal = INTERNAL_PATTERNS.some((p) => p.test(text));
            if (isInternal && !attached.length) continue;
            if (!firstUserMessage && text.length >= 2) firstUserMessage = text.slice(0, 30);
          }
          const visibleText = role === "assistant" ? stripDeliveryDecision(text) : attached.find(record => record.details?.text !== undefined)?.details?.text ?? text;
          const parts = !fullHistory && role === "assistant" ? displayParts(msg, automationCalls, visibleText) : undefined;
          if (role !== "assistant" || visibleText.trim() || parts?.length || msg.stopReason === 'aborted' || msg.stopReason === 'error') {
            messages.push({ role, content: visibleText.replace(/\nhogagent-media-control:[0-9a-f-]{36}/g, ""),
              type: thinkingMessages.has(msg) ? "thinking" : "message", ...(!fullHistory ? identity : {}),
              ...(!fullHistory && role === "assistant" && visibleText !== text ? { artifact_control_stripped: true } : {}),
              ...(parts?.length ? { parts } : {}), ...(role === 'assistant' ? { stopReason: msg.stopReason } : {}),
              ...(role === "user" && pendingMedia.length ? { attachments: pendingMedia } : {}) });
          }
        }
      }

      // Full-history reads are paged from the persisted branch, never the compaction summary.
      // Display preserves the native branch and stable entry identities.
      const historyStart = command.after_entry_id === undefined ? 0 : Number(command.after_entry_id) + 1;
      if (fullHistory && (!Number.isSafeInteger(historyStart) || historyStart < 0 || historyStart > messages.length)) throw new Error('Invalid full-history cursor');

      // 4. Read mode metadata early (needed for both title and message type marking)
      const targetTaskDir = join(config.workspaceDir, "tasks", sessionId);
      const modeMeta = readModeMetadata(targetTaskDir);
      // Pre-planning questions are emitted without a main-model turn. Restore
      // their durable text; group questions already in history become visible chat.
      try {
        const checkpoint = readOrchestrationState(targetTaskDir);
        const question = checkpoint?.pendingQuestion;
        if (!fullHistory && checkpoint?.status === 'clarification_suspended' && typeof question === 'string' && question.trim()) {
          const existing = [...messages].reverse().find(message => message.role === 'assistant' && message.content.includes(question));
          if (existing) existing.type = 'message';
          else messages.push({ role: 'assistant', content: question, type: 'message' });
        }
      } catch { /* Corrupt execution state must not prevent reading native history. */ }

      // 4b. Replace optimized user messages with original inputs (long_task only)
      // Audit LLM rewrites user prompts via classifyIntent → optimizedPrompt stored in JSONL.
      // originalUserMessages preserves what the user actually typed.
      if (modeMeta?.mode === "long_task" && modeMeta.originalUserMessages?.length) {
        const originals = modeMeta.originalUserMessages;
        let origIdx = 0;
        for (let i = 0; i < messages.length && origIdx < originals.length; i++) {
          if (messages[i]!.role === "user") {
            if (!messages[i]!.attachments?.length) messages[i]!.content = originals[origIdx]!;
            origIdx++;
          }
        }
      }

      // 5. Get session title: session_name > stable mode metadata > first user message
      let title = (await switchSession.getSessionName())?.slice(0, 30) || "";
      if (!title) {
        if (modeMeta?.firstOptimizedPrompt) {
          title = modeMeta.firstOptimizedPrompt.slice(0, 30);
        } else if (modeMeta?.firstGoals?.length) {
          title = modeMeta.firstGoals[0]!.slice(0, 30);
        } else if (modeMeta?.optimizedPrompt) {
          title = modeMeta.optimizedPrompt.slice(0, 30);
        } else if (modeMeta?.goals && modeMeta.goals.length > 0) {
          title = modeMeta.goals[0]!.slice(0, 30);
        }
      }
      if (!title) title = firstUserMessage;

      // 6. Update current session ID and set read-only mode (skip in read_only mode)
      if (!readOnly) {
        await withSessionTransition(() => toolRegistry.withStableTools(async () => {
          config.sessionId = sessionId;
          setCurrentSessionId(sessionId);
          config.sessionTaskDir = join(config.workspaceDir, "tasks", sessionId);
          config.projectId = undefined;
          config.projectDir = undefined;
          deps.runtimeContext.bindSession(sessionId, config.sessionTaskDir);
          // POOL-007 fix: Clean up module-level state from old session on session switch to prevent cross-session pollution
          resetAllModuleState();
          clearPendingOrchestration();
          // NOTE: the target session's orchestration-state.json is intentionally preserved
          // (previously deleted as "Bug 4 fix") — resume_session reports
          // has_incomplete_orchestration so an unfinished orchestration stays resumable.
          // Auto-resume only happens on the next prompt via processLongTaskMessage.
          state.switchedSession = true;
          // Writable display switches require an explicit resume to rebuild the Harness.
          harnessLoadedSessionId = sessionId;
        }));
      }

      // Delivery is an event/task-history fact, not a filename convention.
      // Restore only persisted native receipts; never scan names to invent delivery.

      // 8. Restore per-sub-agent token stats persisted by the sub-agent extension
      let subAgentUsage: Array<Record<string, unknown>> | undefined;
      try {
        const subUsageFile = join(targetTaskDir, "sub-agent-usage.json");
        if (existsSync(subUsageFile)) {
          const parsed = JSON.parse(readFileSync(subUsageFile, "utf8"));
          // Legacy aggregate-object format: expose as a single synthetic record
          const entries: unknown[] = Array.isArray(parsed)
            ? parsed
            : (parsed && typeof parsed === "object" ? [{ id: "legacy-total", status: "completed", ...parsed }] : []);
          const valid = entries.filter(
            (e): e is Record<string, unknown> => !!e && typeof e === "object" && (Number((e as Record<string, unknown>).totalTokens) || 0) > 0,
          );
          if (valid.length > 0) subAgentUsage = valid;
        }
      } catch { /* corrupt usage file is non-fatal */ }

      // 9. Restore audit LLM token usage persisted by audit-classifier
      let auditUsage: Array<Record<string, unknown>> | undefined;
      try {
        const auditUsageFile = join(targetTaskDir, "audit-usage.json");
        if (existsSync(auditUsageFile)) {
          const parsed = JSON.parse(readFileSync(auditUsageFile, "utf8"));
          if (Array.isArray(parsed) && parsed.length > 0) {
            auditUsage = parsed.filter(
              (e): e is Record<string, unknown> => !!e && typeof e === "object",
            );
          }
        }
      } catch { /* corrupt audit usage file is non-fatal */ }

      emitEvent({
        type: "session_switched",
        session_id: sessionId,
        messages: fullHistory ? messages.slice(historyStart, historyStart + 200).map((message, index) => ({...message, id: String(historyStart + index)})) : messages,
        ...(fullHistory ? { history_complete: true, hasMore: historyStart + 200 < messages.length } : {}),
        title,
        mode: modeMeta?.mode || null,
        files: deliveryFiles,
        usageHistory: usageHistory.length > 0 ? usageHistory : undefined,
        subAgentUsage,
        auditUsage,
      });
      log.info("Switched to session", { sessionId });
    } catch (err) {
      log.error("Failed to switch session", { error: String(err) });
      reportError(`Failed to load session: ${String(err)}`);
    }
  }

  // ─── ensureSession: called by prompt/steer/follow_up handlers ───────
  // Auto-switch session based on session_id, avoiding requiring client to send resume_session before prompt
  deps.ensureSessionRef.current = async (sessionId: string, mode?: string) => {
    // Path injection protection: reject illegal characters
    if (!isSafeSessionId(sessionId)) {
      // Throw (not just emit) so onPrompt aborts — otherwise the prompt would
      // continue executing in the wrong session context
      throw new Error(`Invalid session_id format: ${sessionId}`);
    }
    // Already matched current session and Harness data not polluted → skip
    if (sessionId === config.sessionId && sessionId === harnessLoadedSessionId) {
      return;
    }
    const sessionsDir = getSessionsDir(config.user);
    const sessionFile = join(sessionsDir, `${sessionId}.jsonl`);
    if (existsSync(sessionFile)) {
      await onResumeSession({ type: "resume_session", session_id: sessionId, mode });
    } else {
      await onNewSession({ type: "new_session", session_id: sessionId });
    }
    // Verify the switch actually succeeded — onResumeSession/onNewSession emit
    // error events internally but do not throw; without this check onPrompt would
    // proceed in the stale session context (wrong history, wrong taskDir)
    if (config.sessionId !== sessionId) {
      throw new Error(`Failed to switch to session: ${sessionId}`);
    }
  };

  return { onNewSession, onResumeSession, onListSessions, onSessionGroup, onSwitchSession };
}

import { getInstructionScope } from "./instruction-scope.ts";
import { userInputQuestion } from "./protocol/user-input.ts";
import { normalizeTokenUsage } from "./utils/token-usage.ts";
/**
 * Harness Event Subscription
 *
 * Subscribes to AgentHarness events and re-emits them as RPC events.
 * Handles turn tracking, message streaming, tool execution events,
 * and turn-limit enforcement.
 */

import type { AgentHarness } from "./vendor/agent/harness/agent-harness.ts";
import type { AgentHarnessEvent } from "./vendor/agent/harness/types.ts";
import type { HogAgentConfig, RpcEvent } from "./utils/types.ts";
import type { ActivityLogger } from "./utils/activity-logger.ts";
import { emitEvent } from "./rpc.ts";
import { notifyBeforeAgentEnd } from "./extensions/index.ts";
import { createLogger } from "./utils/logger.ts";
import { getSearchSetupRuntime } from "./search-setup.ts";
import { getAutomationRuntime } from "./automation/runtime.ts";
import { classifyAssistantMessageTerminal } from "./utils/llm-error.ts";
import {
  isHarnessFinalizationDeferred,
  isAbortRequested,
  isInternalMode,
  isSuppressUserBubble,
  setMainTurnStarted,
  incrementComplexAssistantCount,
  MAX_TURNS_PER_PROMPT,
  TURNS_REMINDER_BEFORE_LIMIT,
} from "./agent-state.ts";
import { parseDeliveryDecision, hasInvalidDeliverySelection, stripDeliveryDecision } from "./protocol/agent-result-schema.ts";

const log = createLogger("core");
interface AutomationToolIdentity { server: string; tool: string }
export function automationToolIdentity(toolName: string, input?: unknown): AutomationToolIdentity | undefined {
  for (const [prefix, server] of [['mcp__hogagent_cua__', 'hogagent-cua'], ['mcp__hogagent_playwright__', 'hogagent-playwright']] as const) {
    if (toolName.startsWith(prefix)) return { server, tool: toolName.slice(prefix.length) };
  }
  const args = input && typeof input === 'object' ? input as Record<string, unknown> : undefined;
  if (toolName === 'mcp_call_tool' && (args?.server === 'hogagent-cua' || args?.server === 'hogagent-playwright')) {
    return { server: args.server, tool: typeof args.tool === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(args.tool) ? args.tool : 'unknown' };
  }
  return undefined;
}
export function automationResultSummary(result: unknown, status: 'running' | 'completed' | 'error') {
  const content = result && typeof result === 'object' ? (result as { content?: unknown }).content : undefined;
  const allowedTypes = new Set(['text', 'image', 'audio', 'resource', 'resource_link']);
  const types = Array.isArray(content) ? content.map(block => typeof block?.type === 'string' && allowedTypes.has(block.type) ? block.type : 'unknown') : typeof result === 'string' ? ['text'] : [];
  return { status, content_types: [...new Set(types)] };
}

export function subscribeToHarnessEvents(harness: AgentHarness, activityLogger: ActivityLogger, config: HogAgentConfig): () => void {
  // Track tool call names for activity logging
  const toolCallNames = new Map<string, string>();
  const automationToolCalls = new Map<string, AutomationToolIdentity>();
  // Accumulate LLM text response for activity log
  let llmResponseBuffer = "";
  let turnIndex = 0;
  let hasToolCalls = false;
  let reminderSent = false; // Prevent duplicate reminders within one session
  let turnLimitReached = false;
  const terminalFields = (message?: Record<string, unknown>) => {
    if (turnLimitReached) return { reason: "max_turn_requests" };
    if (isAbortRequested()) return { reason: "cancelled" };
    const terminal = classifyAssistantMessageTerminal(message ?? {});
    if (terminal.stopReason === "aborted") return { reason: "cancelled" };
    const content = Array.isArray(message?.content) ? message.content as Array<{ type?: string; text?: string }> : [];
    if (terminal.terminalStatus !== 'error' && !isInternalMode() && !content.some(block => block.type === 'toolCall')
      && userInputQuestion(content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n'))) return { reason: 'waiting_for_user' };
    return terminal.terminalStatus === "error"
      ? { reason: "error", ...(terminal.errorMessage ? { error: terminal.errorMessage } : {}) }
      : { reason: "completed" };
  };
  // P2 #18: in internal mode both message_start and the thinking_start stream event
  // map to a thinking_start RPC event — dedupe so the frontend gets exactly one
  // thinking_start per thinking block.
  let thinkingStartEmitted = false;

  const unsubscribe = harness.subscribe(async (event: AgentHarnessEvent) => {
    // Re-emit harness events as RPC events
    switch (event.type) {
      case "agent_start":
        turnIndex = 0; // Reset turn counter for new agent session
        reminderSent = false;
        turnLimitReached = false;
        emitEvent({ type: "agent_start" });
        break;

      case "agent_end": {
        activityLogger.setStatus("completed");
        // Don't close logger here — agent_end fires after every prompt response,
        // but the session may continue with more user messages.
        // Logger is closed on new_session or process shutdown.
        // A nested final-summary prompt ends while the outer long_task lifecycle is
        // still active. Its terminal boundary is deferred to the outer prompt so
        // consumers see one authoritative agent_end after orchestration_completed.
        if (isHarnessFinalizationDeferred() || getAutomationRuntime()?.hasHandoff()) break;
        const finalMessage = [...event.messages].reverse().find(message => message.role === "assistant") as unknown as Record<string, unknown> | undefined;
        let deliveryError: string | undefined;
        if (!isInternalMode() && terminalFields(finalMessage).reason === "completed") {
          try {
            if (await notifyBeforeAgentEnd() === false) deliveryError = "Delivery finalization failed";
          } catch (error) {
            deliveryError = error instanceof Error ? error.message : String(error);
          }
        }
        if (deliveryError && !isAbortRequested()) emitEvent({ type: "error", error: deliveryError });
        emitEvent({
          type: "agent_end",
          message_count: event.messages.length,
          ...(deliveryError && !isAbortRequested() ? { reason: "error", error: deliveryError } : terminalFields(finalMessage)),
        });
        break;
      }

      case "turn_start":
        turnIndex++;
        setMainTurnStarted(true);
        // For subsequent turns (after tool execution), log a new "call llm" entry
        if (turnIndex > 1 && hasToolCalls) {
          activityLogger.log("call llm", "(tool results)", "");
        }
        hasToolCalls = false;
        emitEvent({ type: "turn_start" });
        break;

      case "turn_end":
        // Warn LLM when approaching turn limit (inject steering message)
        const remainingTurns = MAX_TURNS_PER_PROMPT - turnIndex;
        if (event.toolResults.length > 0 && !reminderSent && remainingTurns <= TURNS_REMINDER_BEFORE_LIMIT && remainingTurns > 0) {
          reminderSent = true;
          const warning = `⚠️ System reminder: This session is approaching the turn limit (approximately ${remainingTurns} turns remaining). Please complete the following immediately:\n1. Stop any unnecessary tool calls\n2. Summarize the completed work and append the structured result required by the current prompt\nDo not proceed with any new operations.`;
          log.warn("Turn limit approaching, injecting completion reminder", { turnIndex, remainingTurns });
          harness.steer(warning).catch((err) => {
            log.error("Failed to steer turn-limit reminder", { error: err instanceof Error ? err.message : String(err) });
          });
        }
        // Force abort if turn limit exceeded (prevents infinite tool-call loops)
        if (turnIndex >= MAX_TURNS_PER_PROMPT && event.toolResults.length > 0) {
          turnLimitReached = true;
          log.warn("Turn limit reached, aborting agent loop", { turns: turnIndex, limit: MAX_TURNS_PER_PROMPT });
          emitEvent({ type: "error", error: `Maximum turn limit reached (${MAX_TURNS_PER_PROMPT}), auto-terminated. Reason: Too many LLM calls in a single turn. Please simplify the task or split it into multiple sessions.` });
          void harness.abort().catch(error => log.warn("Turn-limit abort hook failed", { error: String(error) }));
        }
        // Attach the turn's assistant text so the orchestrator can capture the final
        // reply on the boundary (Gateway caches content from the last no-tool turn_end;
        // without it, text-delivery task results stay empty and validation always fails)
        const turnMsg = event.message as unknown as { content?: Array<{ type?: string; text?: string }> };
        const rawTurnText = Array.isArray(turnMsg.content)
          ? turnMsg.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n")
          : "";
        const deliveryDecision = rawTurnText && event.toolResults.length === 0 && (!isInternalMode() || isHarnessFinalizationDeferred())
          ? parseDeliveryDecision(rawTurnText)
          : undefined;
        if (deliveryDecision) {
          if (deliveryDecision && config.artifactRunState) config.artifactRunState.deliveryDecision = deliveryDecision;
        }
        if (config.artifactRunState && !deliveryDecision && event.toolResults.length === 0 && (!isInternalMode() || isHarnessFinalizationDeferred())) {
          config.artifactRunState.invalidDeliverySelection = hasInvalidDeliverySelection(rawTurnText);
        }
        const turnText = stripDeliveryDecision(rawTurnText);
        emitEvent({
          type: "turn_end",
          has_tool_results: event.toolResults.length > 0,
          ...terminalFields(event.message as unknown as Record<string, unknown>),
          ...(turnText ? { content: turnText } : {}),
          ...(deliveryDecision ? { delivery_decision: deliveryDecision, artifact_control_stripped: true } : {}),
        });
        break;

      case "message_start":
        // Suppress user message bubbles during final notification ("Task Execution Complete" prompt)
        if (isSuppressUserBubble() && event.message.role === "user") break;
        thinkingStartEmitted = false;
        if (isInternalMode() && event.message.role === "assistant") {
          emitEvent({ type: "thinking_start", role: event.message.role });
          thinkingStartEmitted = true;
        } else {
          emitEvent({
            type: "message_start",
            role: event.message.role,
          });
        }
        break;

      case "message_update": {
        // Suppress user message updates during final notification
        if (isSuppressUserBubble() && event.message.role === "user") break;
        // Extract text delta from the assistantMessageEvent streaming protocol
        const ase = (event as any).assistantMessageEvent;
        let deltaText = "";
        let thinkingText = "";
        if (ase?.type === "text_delta" && typeof ase.delta === "string") {
          deltaText = ase.delta;
        } else if (ase?.type === "thinking_delta" && typeof ase.delta === "string") {
          thinkingText = ase.delta;
        } else if (ase?.type === "thinking_start") {
          if (!thinkingStartEmitted) {
            emitEvent({ type: "thinking_start", role: event.message.role });
            thinkingStartEmitted = true;
          }
        } else if (ase?.type === "thinking_end") {
          emitEvent({ type: "thinking_end", role: event.message.role });
          thinkingStartEmitted = false;
        } else if (ase?.type === "toolcall_start") {
          // LLM started generating a tool call — extract tool name from partial message
          const msgContent = (event.message as any).content;
          const toolBlock = msgContent?.[ase.contentIndex];
          const toolName = toolBlock?.name || "unknown";
          emitEvent({
            type: "tool_call_stream",
            phase: "start",
            role: event.message.role,
            tool_name: toolName,
          });
        } else if (ase?.type === "toolcall_end") {
          // A field and its value can span arbitrary deltas. Project the
          // completed arguments once, never forward unclassified fragments.
          const toolName = ase.toolCall?.name || 'unknown';
          const hidden = toolName === 'mcp_call_tool' || toolName === 'unknown' || !!automationToolIdentity(toolName);
          emitEvent({
            type: "tool_call_stream",
            phase: "delta",
            role: event.message.role,
            tool_call_id: ase.toolCall?.id,
            tool_name: toolName,
            delta: hidden ? '' : JSON.stringify(redactSensitiveData(ase.toolCall?.arguments)) ?? '',
            ...(hidden ? { redacted: true } : {}),
          });
          emitEvent({
            type: "tool_call_stream",
            phase: "end",
            role: event.message.role,
            tool_name: ase.toolCall?.name,
            tool_call_id: ase.toolCall?.id,
          });
        }
        // Accumulate assistant text for activity log (also in internal mode)
        if (deltaText && event.message.role === "assistant") {
          llmResponseBuffer += deltaText;
        }
        // Emit thinking event separately
        if (thinkingText) {
          emitEvent({
            type: "thinking",
            role: event.message.role,
            delta: thinkingText,
          });
        }
        // Emit text event — redirect to thinking during internal mode
        if (deltaText) {
          if (isInternalMode() && event.message.role === "assistant") {
            emitEvent({
              type: "thinking",
              role: event.message.role,
              delta: deltaText,
            });
          } else {
            emitEvent({
              type: "message_update",
              role: event.message.role,
              delta: deltaText,
            });
          }
        }
        break;
      }

      case "message_end": {
        // Suppress user message end during final notification
        if (isSuppressUserBubble() && event.message.role === "user") break;
        const msg = event.message as unknown as Record<string, unknown>;
        const terminal = event.message.role === "assistant"
          ? classifyAssistantMessageTerminal(msg)
          : undefined;
        // Update activity log with LLM response text (also in internal mode)
        if (event.message.role === "assistant" && llmResponseBuffer) {
          activityLogger.updateLastOutput(llmResponseBuffer);
          llmResponseBuffer = "";
        }
        if (isInternalMode() && event.message.role === "assistant") {
          // Track internal assistant calls for orchestration statistics
          incrementComplexAssistantCount();
          thinkingStartEmitted = false;
          const thinkPayload = { type: "thinking_end", role: event.message.role } as Record<string, unknown>;
          if (msg.usage) thinkPayload.usage = { ...msg.usage as object, ...normalizeTokenUsage(msg.usage) };
          emitEvent(thinkPayload as RpcEvent);
        } else {
          const endPayload = {
            type: "message_end",
            role: event.message.role,
          } as Record<string, unknown>;
          if (event.message.role === "assistant" && msg.usage) endPayload.usage = { ...msg.usage as object, ...normalizeTokenUsage(msg.usage) };
          if (terminal) {
            endPayload.terminal_status = terminal.terminalStatus;
            if (terminal.stopReason) endPayload.stop_reason = terminal.stopReason;
            if (terminal.errorMessage) endPayload.error_message = terminal.errorMessage;
          }
          emitEvent(endPayload as RpcEvent);
        }
        // Keep the standalone error event for clients that do not yet recognize terminal message_end fields.
        // Exception: benign end-of-turn misfires (e.g. Gemini MALFORMED_FUNCTION_CALL
        // after it already produced its final text) — the reply was streamed normally
        // and turn_end/agent_end follow, so don't surface an error to the user.
        if (terminal?.independentError && !isAbortRequested()) {
          log.error("LLM call failed", { error: terminal.errorMessage });
          emitEvent({ type: "error", error: terminal.independentError });
        } else if (terminal?.stopReason === "error" && terminal.errorMessage && !isAbortRequested()) {
          log.warn("LLM reported benign end-of-turn error, suppressing error event", { error: terminal.errorMessage });
        } else if (event.message.role !== "assistant") {
          // Preserve legacy behavior defensively: emit a standalone error if a non-assistant message carries a provider error.
          const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
          const errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : undefined;
          if (stopReason === "error" && errorMessage) {
            log.error("LLM call failed", { error: errorMessage });
            emitEvent({ type: "error", error: `LLM call failed: ${errorMessage}` });
          }
        }
        break;
      }

      case "tool_execution_start": {
        hasToolCalls = true;
        toolCallNames.set(event.toolCallId, event.toolName);
        const fileOps = ["read", "write", "edit"];
        const action = fileOps.includes(event.toolName) ? "operate file" : "execute tool";
        const automation = automationToolIdentity(event.toolName, event.args);
        if (automation) automationToolCalls.set(event.toolCallId, automation);
        // Redact sensitive data before logging to prevent secrets in log files
        const redactedArgs = automation ?? redactSensitiveData(event.args);
        const argsStr = event.args ? JSON.stringify(redactedArgs) : "";
        activityLogger.log(action as any, `${event.toolName}(${argsStr})`, "");
        emitEvent({
          type: "tool_execution_start",
          tool_call_id: event.toolCallId,
          tool_name: event.toolName,
          args: redactedArgs,
          ...(automation ? { redacted: true } : {}),
        });
        break;
      }

      case "tool_execution_update": {
        const automation = automationToolCalls.get(event.toolCallId) ?? automationToolIdentity(event.toolName);
        const hidden = !!automation || event.toolName === 'mcp_call_tool' && !toolCallNames.has(event.toolCallId);
        emitEvent({
          type: "tool_execution_update",
          tool_call_id: event.toolCallId,
          tool_name: event.toolName,
          output: hidden ? automationResultSummary(event.partialResult, 'running') : redactSensitiveData(event.partialResult),
          ...(hidden ? { redacted: true, ...(automation ?? {}) } : {}),
        });
        break;
      }

      case "tool_execution_end": {
        const toolName = toolCallNames.get(event.toolCallId) ?? event.toolName;
        const fileOps = ["read", "write", "edit"];
        const action = fileOps.includes(toolName) ? "operate file" : "execute tool";
        const automation = automationToolCalls.get(event.toolCallId) ?? automationToolIdentity(toolName);
        const hidden = !!automation || toolName === 'mcp_call_tool' && !toolCallNames.has(event.toolCallId);
        const summary = hidden ? automationResultSummary(event.result, event.isError ? 'error' : 'completed') : undefined;
        const logResult = summary ?? redactSensitiveData(typeof event.result === 'string' ? event.result : event.result?.content);
        const resultStr = (typeof logResult === 'string' ? logResult : JSON.stringify(logResult) ?? '').slice(0, 50);
        activityLogger.log(action as any, `${toolName}(${event.toolCallId})`, event.isError ? `error: ${resultStr}` : resultStr);
        toolCallNames.delete(event.toolCallId);
        automationToolCalls.delete(event.toolCallId);
        emitEvent({
          type: "tool_execution_end",
          tool_call_id: event.toolCallId,
          tool_name: event.toolName,
          is_error: event.isError,
          ...(summary ? { redacted: true, ...automation, output: summary } : {}),
        });
        break;
      }

      case "tool_result":
        if (['main', 'long_task_group'].includes(getInstructionScope()) && event.toolName === 'web_search'
          && (event.details as { error?: string } | undefined)?.error === 'not_configured') getSearchSetupRuntime()?.requestSetup();
        // content_compressed event is emitted by the content-compressor extension
        // (with full payload: tool_call_id, original_length, compressed_length)
        // No need to emit here to avoid duplicate events with inconsistent payloads.
        break;

      case "session_compact":
        emitEvent({
          type: "session_compact",
          from_hook: event.fromHook,
        });
        break;
    }
  });

  return unsubscribe;
}

// ===== Sensitive data redaction utilities =====

/** Regex matching common secret/credential field names */
const SENSITIVE_KEY_PATTERN =
  /api[_-]?key|token|secret|password|credential|access[_-]?key|private[_-]?key|\bauth(?:orization)?(?:[_-](?:key|token))?\b(?!or)/i;

/** Check whether a key name represents a sensitive field */
function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/** Mask a sensitive value: keep first 2 and last 2 chars, replace middle with **** */
function maskValue(value: unknown): string {
  if (value !== null && typeof value === 'object') return '****';
  const str = String(value);
  if (str.length <= 4) return "****";
  return str.slice(0, 2) + "****" + str.slice(-2);
}

/** Tool text can contain JSON inside ordinary prose. Preserve its spelling outside masked values. */
function redactSensitiveString(str: string): string {
  if (!isSensitiveKey(str) && !str.includes('\\u')) return str;
  // read() prefixes every file line with its number and │. A JSON key,
  // colon and value can each be on a different numbered line.
  const fields = /("(?:[^"\\\r\n]|\\.)*")(?:\s|^\d+│)*:(?:\s|^\d+│)*/gm;
  const primitive = /"(?:[^"\\\r\n]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  let output = '', copied = 0;
  for (let field = fields.exec(str); field; field = fields.exec(str)) {
    let key: string;
    try { key = JSON.parse(field[1]!); } catch { continue; }
    if (!isSensitiveKey(key)) continue;
    const start = fields.lastIndex;
    let end = start, masked = '****';
    if (str[start] === '{' || str[start] === '[') {
      // Skip the entire sensitive container, including braces inside strings.
      let depth = 0, quoted = false;
      do {
        const char = str[end++];
        if (quoted && char === '\\') end++;
        else if (char === '"') quoted = !quoted;
        else if (!quoted && (char === '{' || char === '[')) depth++;
        else if (!quoted && (char === '}' || char === ']')) depth--;
      } while (depth && end < str.length);
    } else {
      primitive.lastIndex = start;
      const value = primitive.exec(str);
      if (value) {
        end = primitive.lastIndex;
        try { masked = maskValue(JSON.parse(value[0])); } catch { /* Mask malformed escapes in tool text. */ }
      } else if (str[start] === '"') {
        // A progress snapshot or a file being written can end inside a
        // sensitive string. A raw newline cannot belong to that JSON value.
        const lineEnd = str.slice(start).search(/[\r\n]/);
        end = lineEnd < 0 ? str.length : start + lineEnd;
      } else continue;
    }
    output += str.slice(copied, start) + JSON.stringify(masked);
    copied = fields.lastIndex = end;
  }
  const redacted = output + str.slice(copied);
  // JSONL and MCP records may store a second JSON document as a string.
  // Decode complete escapes only. With an interrupted outer string, close
  // its available prefix just for parsing and preserve the original boundary.
  if (!/\\(?:"|u0022)/.test(redacted)) return redacted;
  const quoted = /"(?:[^"\\\r\n]|\\(?:u[\da-fA-F]{4}|[^u\r\n]))*("|(?:\\(?:u[\da-fA-F]{0,3})?)?(?=[\r\n]|$))/g;
  return redacted.replace(quoted, (token, ending: string) => {
    if (!token.includes('\\')) return token;
    const complete = ending === '"';
    const encoded = complete ? token : token.slice(0, token.length - ending.length) + '"';
    let decoded: string;
    try { decoded = JSON.parse(encoded); } catch { return token; }
    const nested = redactSensitiveString(decoded);
    if (decoded === nested) return token;
    const masked = JSON.stringify(nested);
    return complete ? masked : masked.slice(0, -1);
  });
}

/** Recursively traverse an object/array and redact sensitive field values */
export function redactSensitiveData(data: unknown): unknown {
  if (typeof data === "string") return redactSensitiveString(data);
  if (Array.isArray(data)) return data.map(redactSensitiveData);
  if (data && typeof data === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (isSensitiveKey(key)) {
        result[key] = maskValue(value);
      } else {
        result[key] = redactSensitiveData(value);
      }
    }
    return result;
  }
  return data;
}

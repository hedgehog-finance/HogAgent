import { isSessionTransitionInProgress } from "../../src/session-transition-state.ts";
import { createPromptHandlers } from "../../src/handlers/prompt-handlers.ts";
import { resetAllModuleState } from "../../src/agent-state.ts";
import * as extensions from "../../src/extensions/index.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openStorage: vi.fn(),
  repairTree: vi.fn(),
  setTargetTools: vi.fn(),
}));

vi.mock("../../src/session-storage.ts", () => ({
  openOrCreateSessionStorage: mocks.openStorage,
  repairSessionTree: mocks.repairTree,
}));

vi.mock("../../src/vendor/agent/harness/agent-harness.ts", () => ({
  AgentHarness: class MockAgentHarness {
    tools: any[] = [];
    readonly getTools = () => this.tools;
    readonly getActiveTools = () => this.tools;
    readonly setTools = vi.fn(async (tools: any[]) => { await mocks.setTargetTools(); this.tools = tools; });
    readonly abort = vi.fn().mockResolvedValue(undefined);
    readonly subscribe = vi.fn(() => vi.fn());
    readonly on = vi.fn(() => vi.fn());
    readonly options: unknown;

    constructor(options: unknown) {
      this.options = options;
    }
  },
}));

import { createSessionHandlers } from "../../src/handlers/session-handlers.ts";
import { sessionGroups } from "../../src/session-groups.ts";
import { RuntimeContextManager } from "../../src/runtime-context.ts";
import { enqueueCommand, registerHandler, setCurrentSessionId, unregisterHandler } from "../../src/rpc.ts";
import { AgentToolRegistry } from "../../src/tool-registry.ts";
import { JsonlSessionStorage } from "../../src/vendor/agent/harness/session/jsonl-storage.ts";
import { Session } from "../../src/vendor/agent/harness/session/session.ts";
import { InMemorySessionStorage } from "../../src/vendor/agent/harness/session/memory-storage.ts";
import { mediaMessage } from "../../src/media/context.ts";

function createFixture(workspaceDir: string) {
  vi.stubEnv("HOGAGENT_USER_DIR", join(workspaceDir, ".native"));
  const oldSessionId = "session-old";
  const oldTaskDir = join(workspaceDir, "tasks", oldSessionId);
  mkdirSync(oldTaskDir, { recursive: true });
  const oldHarness = {
    abort: vi.fn().mockResolvedValue(undefined),
    getModel: vi.fn(() => ({ id: "mock", provider: "mock", contextWindow: 128_000 })),
    getThinkingLevel: vi.fn(() => "medium"),
  };
  const oldLogger = { close: vi.fn() };
  const oldUnsubscribe = vi.fn();
  const runtimeContext = new RuntimeContextManager({ workspaceDir, mode: "rpc" });
  runtimeContext.bindSession(oldSessionId, oldTaskDir, {
    schema_version: "1.0",
    attributes: { tenant: "old" },
  });
  setCurrentSessionId(oldSessionId);

  const deps = {
    harnessRef: { current: oldHarness },
    sessionRef: { current: { id: oldSessionId } },
    config: {
      mode: "rpc",
      sessionId: oldSessionId,
      workspaceDir,
      sessionTaskDir: oldTaskDir,
      llmProvider: { provider: "mock", apiKey: "", models: [] },
      extensions: [],
      compaction: { autoCompactThreshold: 0.75 },
    },
    activityLoggerRef: { current: oldLogger },
    auditModelObjRef: { value: null },
    allSkills: [],
    toolRegistry: new AgentToolRegistry(),
    skillsConfig: {},
    executionEnv: {},
    currentModeRef: { value: "standard" },
    getCapabilitiesFn: vi.fn(() => ({})),
    ensureSessionRef: { current: null },
    llmTracking: { sessionId: oldSessionId, workId: "", taskId: "" },
    compactionManager: { run: vi.fn() },
    resolveMainLlmAuth: vi.fn(),
    runtimeContext,
  };
  const state = {
    switchedSession: false,
    sessionNameSaved: false,
    unsubscribe: oldUnsubscribe,
    quickThinkingOverride: false,
    savedThinkingLevel: null,
  };
  return { deps, state, oldHarness, oldLogger, oldUnsubscribe, runtimeContext, oldSessionId, oldTaskDir };
}

describe("session transition transaction", () => {
  afterEach(() => { resetAllModuleState(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  beforeEach(() => {
    mocks.openStorage.mockReset();
    mocks.setTargetTools.mockReset().mockResolvedValue(undefined);
    mocks.repairTree.mockReset().mockResolvedValue(undefined);
  });

  it('restores ordered native process blocks and tool results across compaction without changing capture semantics', async () => {
    const workspaceDir = join(tmpdir(), `hogagent-process-history-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    mkdirSync(join(workspaceDir, '.native', 'sessions', 'default'), { recursive: true });
    writeFileSync(join(workspaceDir, '.native', 'sessions', 'default', 'target.jsonl'), 'existing\n');
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    const call = { type: 'toolCall', id: 'call_read', name: 'read', arguments: { path: '中文.md' } };
    const nativeParts = [{ type: 'thinking', thinking: '先核对文件' }, call,
      { type: 'toolCall', id: 'generic', name: 'mcp_call_tool', arguments: { server: 'hogagent-cua', tool: 'type_text', arguments: { text: 'private-input' } } },
      { type: 'toolCall', id: 'direct', name: 'mcp__hogagent_playwright__browser_type', arguments: { text: 'private-input' } },
      { type: 'toolCall', id: 'ordinary', name: 'query', arguments: { params: { api_key: 'private-api-key' } } },
    ];
    await session.appendMessage({ role: 'user', content: '读取文件', timestamp: 1800000000000 });
    const callEntry = await session.appendMessage({ role: 'assistant', content: nativeParts, stopReason: 'toolUse', timestamp: 1800000000001 } as never);
    await session.appendMessage({ role: 'toolResult', toolCallId: 'call_read', toolName: 'read',
      content: [{ type: 'text', text: '完整结果\n' + 'x'.repeat(800) + '\n末尾' },
        { type: 'text', text: JSON.stringify({ access_token: 'private-token', password: 'private-"quoted-secret', title: '公开内容' }) },
        { type: 'text', text: JSON.stringify({ body: JSON.stringify({ token: 'private-in-jsonl' }) }) },
        { type: 'text', text: '1│{"password":"private-incomplete' }],
      isError: false, timestamp: 1800000000002 } as never);
    for (const [toolCallId, toolName] of [['direct', 'mcp__hogagent_playwright__browser_type'], ['generic', 'mcp_call_tool'], ['orphan', 'mcp_call_tool']]) {
      await session.appendMessage({ role: 'toolResult', toolCallId, toolName, isError: toolCallId === 'direct',
        content: [{ type: 'image', data: 'private-image' }, { type: 'text', text: 'private-output' }] } as never);
    }
    const finalEntry = await session.appendMessage({ role: 'assistant', content: [
      { type: 'text', text: '最终答复\n{"schema_version":"1.0",' },
      { type: 'text', text: '"type":"delivery_decision","mode":"none"}' },
    ], stopReason: 'stop', timestamp: 1800000000003 } as never);
    await session.appendCompaction('仅供模型使用的压缩摘要', finalEntry, 10000);
    vi.spyOn(storage, 'getMetadata').mockResolvedValue({ ...(await storage.getMetadata()), id: 'target' });
    vi.spyOn(JsonlSessionStorage, 'open').mockResolvedValue(storage as never);
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const handlers = createSessionHandlers(fixture.deps as never, fixture.state as never);
      await handlers.onSwitchSession({ type: 'switch_session', session_id: 'target', read_only: true });
      await handlers.onSwitchSession({ type: 'switch_session', session_id: 'target', read_only: true, full_history: true });
      const events = output.mock.calls.flatMap(([line]) => { try { return [JSON.parse(String(line))]; } catch { return []; } });
      const [display, capture] = events.filter(event => event.type === 'session_switched');
      expect(JSON.stringify(display.messages)).not.toMatch(/private-|delivery_decision|schema_version/);
      expect(display.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'toolResult', 'toolResult', 'toolResult', 'toolResult', 'assistant']);
      expect(display.messages[1]).toMatchObject({ id: callEntry, timestamp: 1800000000001,
        parts: [{ type: 'thinking', thinking: '先核对文件' }, { ...call, status: 'running' },
          { arguments: { server: 'hogagent-cua', tool: 'type_text' } },
          { arguments: { server: 'hogagent-playwright', tool: 'browser_type' } },
          { arguments: { params: { api_key: 'pr****ey' } } },
        ] });
      expect(display.messages[3].parts[0].output).toEqual({ status: 'error', content_types: ['image', 'text'] });
      expect(display.messages.at(-1)).toMatchObject({ id: finalEntry, content: '最终答复', parts: [{ type: 'text', text: '最终答复' }] });
      expect(display.messages.at(-1).artifact_control_stripped).toBe(true);
      for (const row of [...display.messages.slice(0, -1), ...capture.messages]) expect(row).not.toHaveProperty('artifact_control_stripped');
      expect(JSON.stringify(await session.getBranch())).toContain('private-input');
      expect(display.messages[2].parts).toMatchObject([{ type: 'toolResult', toolCallId: 'call_read', name: 'read', status: 'completed' }]);
      expect(JSON.stringify(display.messages[2])).toContain('末尾');
      expect(JSON.parse(display.messages[2].parts[0].output[1].text)).toEqual({
        access_token: 'pr****en', password: 'pr****et', title: '公开内容',
      });
      expect(JSON.parse(display.messages[2].parts[0].output[2].text).body).toBe('{"token":"pr****nl"}');
      expect(display.messages[2].parts[0].output[3].text).toBe('1│{"password":"****"');
      expect(JSON.stringify(await session.getBranch())).toContain('private-incomplete');
      expect(capture.messages.map((message: { content: string }) => message.content)).toEqual(['读取文件', '最终答复']);
      expect(capture.messages.every((message: { parts?: unknown }) => !message.parts)).toBe(true);
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(mocks.repairTree).not.toHaveBeenCalled();
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it('correlates concurrent display success and failed capture of the same session through the RPC scope', async () => {
    const workspaceDir = join(tmpdir(), `hogagent-history-rpc-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    const sessionsDir = join(workspaceDir, '.native', 'sessions', 'default');
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, 'target.jsonl'), 'existing\n');
    const storage = new InMemorySessionStorage();
    vi.spyOn(storage, 'getMetadata').mockResolvedValue({ ...(await storage.getMetadata()), id: 'target' });
    vi.spyOn(JsonlSessionStorage, 'open').mockResolvedValue(storage as never);
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const handlers = createSessionHandlers(fixture.deps as never, fixture.state as never);
    registerHandler('switch_session', handlers.onSwitchSession);
    try {
      const read = { type: 'switch_session', session_id: 'target', read_only: true } as const;
      enqueueCommand({ ...read, request_id: 'display' });
      enqueueCommand({ ...read, request_id: 'capture', full_history: true, after_entry_id: '99' });
      await vi.waitFor(() => {
        const events = output.mock.calls.flatMap(([line]) => {
          try { return [JSON.parse(String(line))]; } catch { return []; }
        });
        expect(events).toContainEqual(expect.objectContaining({ type: 'session_switched', session_id: 'target', request_id: 'display' }));
        expect(events).toContainEqual(expect.objectContaining({ type: 'session_history_error', session_id: 'target',
          request_id: 'capture', error: expect.stringContaining('Invalid full-history cursor') }));
      });
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
    } finally {
      unregisterHandler('switch_session');
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("pages full persisted history across compaction without switching the running session", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-memory-history-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    mkdirSync(join(workspaceDir, '.native', 'sessions', 'default'), { recursive: true });
    writeFileSync(join(workspaceDir, '.native', 'sessions', 'default', 'target.jsonl'), 'existing\n');
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    let retained = '';
    for (let i = 0; i < 105; i++) {
      await session.appendMessage({role:'user',content:`question ${i}`,timestamp:Date.now()});
      const id = await session.appendMessage({role:'assistant',content:[{type:'text',text:`answer ${i}`}],stopReason:'stop',timestamp:Date.now()} as any);
      if (i === 90) retained = id;
    }
    await session.appendMessage({role:'user',content:'failed question',timestamp:Date.now()});
    await session.appendMessage({role:'assistant',content:[{type:'text',text:'failed fragment'}],stopReason:'aborted',timestamp:Date.now()} as any);
    await session.appendCompaction('display-only compacted summary',retained,10000);
    const taskDir = join(workspaceDir, 'tasks', 'target');
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(join(taskDir, 'orchestration-state.json'), JSON.stringify({status:'clarification_suspended',pendingQuestion:'uncompleted clarification'}));
    vi.spyOn(storage,'getMetadata').mockResolvedValue({...(await storage.getMetadata()),id:'target'});
    vi.spyOn(JsonlSessionStorage,'open').mockResolvedValue(storage as any);
    const output=vi.spyOn(process.stdout,'write').mockImplementation(()=>true);
    try {
      const handlers=createSessionHandlers(fixture.deps as any,fixture.state as any);
      await handlers.onSwitchSession({type:'switch_session',session_id:'target',read_only:true,full_history:true});
      await handlers.onSwitchSession({type:'switch_session',session_id:'target',read_only:true,full_history:true,after_entry_id:'199'});
      const pages=output.mock.calls.flatMap(([line])=>{try{return [JSON.parse(String(line))];}catch{return [];}}).filter(e=>e.type==='session_switched');
      expect(pages).toHaveLength(2);
      expect(pages[0]).toMatchObject({history_complete:true,hasMore:true});
      expect(pages[1]).toMatchObject({history_complete:true,hasMore:false});
      const messages=pages.flatMap(p=>p.messages);
      expect(messages).toHaveLength(212);
      expect(messages[0].content).toBe('question 0');
      expect(messages.at(-3).content).toBe('answer 104');
      expect(messages.at(-1)).toMatchObject({role:'assistant',content:'',stopReason:'aborted'});
      expect(messages.some(message=>message.content.includes('failed fragment'))).toBe(false);
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
      expect(mocks.repairTree).not.toHaveBeenCalled();
    } finally {rmSync(workspaceDir,{recursive:true,force:true});}
  });

  it.each([false, true])('restores the pending question as a visible message, native question present=%s', async nativeQuestion => {
    const workspaceDir = join(tmpdir(), `hogagent-pending-question-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    mkdirSync(join(workspaceDir, '.native', 'sessions', 'default'), { recursive: true });
    writeFileSync(join(workspaceDir, '.native', 'sessions', 'default', 'target.jsonl'), 'existing\n');
    const taskDir = join(workspaceDir, 'tasks', 'target');
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(join(taskDir, 'orchestration-state.json'), JSON.stringify({
      status: 'clarification_suspended', classification: { optimizedPrompt: 'Compare evidence', complexity: 'complex', skipClarification: false, goals: [], acceptanceCriteria: [] },
      steps: [], groups: [], completedGroupIds: [], currentGroupIdx: 0, maxIterations: 2, userClarificationAnswer: '', groupFilesMapData: {},
      pendingQuestion: 'Which company?', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    if (nativeQuestion) {
      await session.appendMessage({ role: 'user', content: '## Planning Only\nPlan this task', timestamp: Date.now() });
      await session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: '[ASK_USER]\nWhich company?' }], timestamp: Date.now() } as any);
    }
    vi.spyOn(storage, 'getMetadata').mockResolvedValue({ ...(await storage.getMetadata()), id: 'target' });
    vi.spyOn(JsonlSessionStorage, 'open').mockResolvedValue(storage as any);
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any).onSwitchSession({ type: 'switch_session', session_id: 'target', read_only: true });
      const events = writeSpy.mock.calls.flatMap(([line]) => { try { return [JSON.parse(String(line))]; } catch { return []; } });
      const messages = events.find(event => event.type === 'session_switched')?.messages;
      expect(messages.filter((message: any) => message.content.includes('Which company?'))).toEqual([
        expect.objectContaining({ role: 'assistant', type: 'message' }),
      ]);
      if (nativeQuestion) expect(messages.find((message: { content: string }) => message.content.includes('Which company?')).parts)
        .toContainEqual(expect.objectContaining({ type: 'text', text: expect.stringContaining('Which company?') }));
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it.each(['missing', 'corrupt'])("reports %s read-only history separately from active execution errors", async (failure) => {
    const workspaceDir = join(tmpdir(), `hogagent-history-error-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    const fixture = createFixture(workspaceDir);
    if (failure === 'corrupt') writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "broken\n");
    vi.spyOn(JsonlSessionStorage, "open").mockRejectedValue(new Error("Invalid history"));
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      await handlers.onSwitchSession({ type: "switch_session", session_id: "target", read_only: true });
      await (fixture.deps.ensureSessionRef.current as any)(fixture.oldSessionId);
      const events = writeSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(events).toEqual([expect.objectContaining({
        type: "session_history_error", session_id: "target", read_only: true, error: expect.any(String),
      })]);
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
      expect(mocks.openStorage).not.toHaveBeenCalled();
      expect(mocks.repairTree).not.toHaveBeenCalled();
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it.each([false, true])("restores Long Task answers across tool-only messages, multiple rounds and compaction=%s", async (compact) => {
    const workspaceDir = join(tmpdir(), `hogagent-history-presentation-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "existing\n");
    mkdirSync(join(workspaceDir, "tasks", "target"), { recursive: true });
    writeFileSync(join(workspaceDir, "tasks", "target", "mode.json"), JSON.stringify({ mode: "long_task", complexAssistantCount: 28 }));
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    const append = (role: string, text: string) => session.appendMessage({
      role, content: text ? [{ type: "text", text }] : [{ type: "toolCall", id: randomUUID(), name: "read", arguments: {} }],
      api: "openai-completions", provider: "mock", model: "mock", stopReason: text ? "stop" : "toolUse", timestamp: Date.now(),
    } as any);
    await append("user", "普通问题");
    await append("assistant", "普通答复");
    await append("user", "## Planning Only\nPlan this task");
    for (let i = 0; i < 28; i++) await append("assistant", i % 5 === 0 ? `内部步骤 ${i}` : "");
    await append("user", "## Task Execution Complete\nSummarize the result");
    const example = '第一轮最终答复\n{"files":[{"path":"old.md"}]}';
    const firstAnswer = await append("assistant", example + '\n{"schema_version":"1.0","type":"delivery_decision","mode":"none"}');
    await append("user", "## Overall Task Objective\nAbandoned retry");
    await append("assistant", "废弃分支内容");
    await storage.setLeafId(firstAnswer);
    await append("user", "追问");
    await append("assistant", "正常追问答复");
    await append("user", "## Planning Only\nSecond task");
    await append("assistant", "第二轮计划");
    await append("user", "Your previous response did not provide a complete, valid execution plan. Return JSON.");
    await append("assistant", "计划格式修正");
    await append("user", "## Overall Task Objective\nSecond execution");
    await append("assistant", "第二轮执行");
    await append("user", "Your previous response did not include the required structured output JSON block. Return JSON.");
    await append("assistant", "执行格式修正");
    await append("user", "## Task Execution Complete\nSecond summary");
    await append("assistant", "第二轮最终答复");
    if (compact) await session.appendCompaction("压缩摘要", firstAnswer, 1000);
    vi.spyOn(storage, "getMetadata").mockResolvedValue({ ...(await storage.getMetadata()), id: "target" });
    vi.spyOn(JsonlSessionStorage, "open").mockResolvedValue(storage as any);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any).onSwitchSession({ type: "switch_session", session_id: "target", read_only: true });
      const events = writeSpy.mock.calls.flatMap(([line]) => { try { return [JSON.parse(String(line))]; } catch { return []; } });
      const messages = events.find(event => event.type === "session_switched")?.messages;
      expect(messages).toBeDefined();
      const answers = messages.filter((message: any) => message.role === "assistant" && message.type === "message");
      expect(answers.map((message: any) => message.content)).toEqual([
        "普通答复", example, "正常追问答复", "第二轮最终答复",
      ]);
      expect(answers[1]).toMatchObject({ artifact_control_stripped: true, parts: [{ type: 'text', text: example }] });
      expect(messages.some((message: any) => message.content === "废弃分支内容")).toBe(false);
      for (const text of ["第二轮计划", "计划格式修正", "第二轮执行", "执行格式修正"]) {
        expect(messages).toContainEqual(expect.objectContaining({ role: "assistant", content: text, type: "thinking" }));
      }
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it.each([false, true])("restores media on its original turn with delayed bindings and compaction=%s", async (compact) => {
    const workspaceDir = join(tmpdir(), `hogagent-media-history-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "existing\n");
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    const mainFile = { kind: "image" as const, path: "files/main.png" };
    const queuedFile = { kind: "video" as const, path: "files/queued.mp4" };
    const failedFile = { kind: "image" as const, path: "files/rejected.png" };
    const pending = mediaMessage([mainFile], undefined, "原始图片输入");
    const mainUser = { role: "user" as const, content: "## Planning Only\noptimized input", timestamp: 1 };
    await session.appendMessage(pending);
    await session.appendMessage(mainUser);
    // Binding facts and control references can be flushed after native user messages.
    await session.appendMessage({ ...pending, details: { ...pending.details!, owner: { timestamp: 1, text: mainUser.content } } });
    const cue = `hogagent-media-control:${randomUUID()}`;
    await session.appendMessage({ role: "user", content: `追加视频\n${cue}`, timestamp: 2 });
    await session.appendMessage(mediaMessage([queuedFile], cue, "追加视频"));
    await session.appendMessage(mediaMessage([failedFile], undefined, "未进入主模型的输入"));
    const keptId = await session.appendMessage({ role: "user", content: "后续普通问题", timestamp: 3 });
    await session.appendMessage(mediaMessage([{ kind: "image", path: "files/unconsumed.png" }], "never-consumed", "尚未消费"));
    if (compact) await session.appendCompaction("summary", keptId, 1000);
    vi.spyOn(storage, "getMetadata").mockResolvedValue({ ...(await storage.getMetadata()), id: "target" });
    vi.spyOn(JsonlSessionStorage, "open").mockResolvedValue(storage as any);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any).onSwitchSession({ type: "switch_session", session_id: "target", read_only: true });
      const events = writeSpy.mock.calls.flatMap(([line]) => { try { return [JSON.parse(String(line))]; } catch { return []; } });
      const messages = events.find(event => event.type === "session_switched")?.messages;
      expect(messages.filter((message: any) => message.role === "user")).toMatchObject([
        { role: "user", content: "原始图片输入", type: "message", attachments: [mainFile] },
        { role: "user", content: "追加视频", type: "message", attachments: [queuedFile] },
        { role: "user", content: "未进入主模型的输入", type: "message", attachments: [failedFile] },
        { role: "user", content: "后续普通问题", type: "message" },
      ]);
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it("restores consumption and active-branch history across compaction without replaying abandoned text", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-usage-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "existing\n");
    const fixture = createFixture(workspaceDir);
    const storage = new InMemorySessionStorage();
    const session = new Session(storage);
    const assistant = (text: string, input: number) => ({
      role: "assistant", content: [{ type: "text", text }], api: "openai-completions",
      provider: "mock", model: "mock", stopReason: "stop", timestamp: Date.now(),
      usage: { input, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: input + 5, cost: { total: 0 } },
    } as any);
    const oldId = await session.appendMessage(assistant("compacted text", 100));
    await session.appendMessage(assistant("abandoned text", 200));
    await storage.setLeafId(oldId);
    const keptId = await session.appendMessage(assistant("visible text", 300));
    await session.appendCompaction("summary", keptId, 1000);
    vi.spyOn(storage, "getMetadata").mockResolvedValue({ ...(await storage.getMetadata()), id: "target" });
    vi.spyOn(JsonlSessionStorage, "open").mockResolvedValue(storage as any);
    mocks.openStorage.mockResolvedValue(storage);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      const runtimeBefore = fixture.runtimeContext.getSnapshot();
      await handlers.onSwitchSession({ type: "switch_session", session_id: "target", read_only: true });
      // A read of another session must not invalidate the active Harness and
      // force the next follow-up through a destructive resume/rebuild.
      await (fixture.deps.ensureSessionRef.current as any)(fixture.oldSessionId);
      expect(fixture.deps.config.sessionId).toBe(fixture.oldSessionId);
      expect(fixture.deps.config.sessionTaskDir).toBe(fixture.oldTaskDir);
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.runtimeContext.getSnapshot()).toEqual(runtimeBefore);
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
      expect(fixture.oldUnsubscribe).not.toHaveBeenCalled();
      expect(fixture.oldLogger.close).not.toHaveBeenCalled();
      expect(fixture.state.switchedSession).toBe(false);
      const events = writeSpy.mock.calls.flatMap(([chunk]) => {
        try { return [JSON.parse(String(chunk))]; } catch { return []; }
      });
      const event = events.find((item) => item.type === "session_switched");
      expect(event).toBeDefined();
      expect(mocks.openStorage).not.toHaveBeenCalled();
      expect(mocks.repairTree).not.toHaveBeenCalled();
      expect(event.usageHistory.map((usage: any) => usage.totalTokens)).toEqual([105, 205, 305]);
      expect(event.messages.map((message: any) => message.content)).toEqual(["compacted text", "visible text"]);
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it.each(["new", "resume"])("groups Gateway sessions after a successful %s", async transition => {
    const workspace = join(tmpdir(), `hogagent-groups-${randomUUID()}`);
    const fixture = createFixture(workspace);
    vi.stubEnv("HOGAGENT_GATEWAY_MANAGED", "1");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      if (transition === "resume") {
        const dir = join(workspace, ".native", "sessions", "default");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "target.jsonl"), "existing\n");
        await handlers.onResumeSession({ type: "resume_session", session_id: "target" });
      } else {
        await handlers.onNewSession({ type: "new_session", session_id: "target" });
      }
      const { groups, membership } = sessionGroups(undefined, ["target", fixture.oldSessionId]);
      expect(groups.map(group => group.name)).toEqual(["Hedgehog-GW"]);
      expect(membership).toEqual({ target: groups[0]!.id });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each(["new", "resume"])("does not inherit a Quick thinking override on %s", async (transition) => {
    const workspaceDir = join(tmpdir(), `hogagent-session-thinking-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    const fixture = createFixture(workspaceDir);
    fixture.oldHarness.getThinkingLevel.mockReturnValue("off");
    fixture.state.quickThinkingOverride = true;
    (fixture.state as { savedThinkingLevel: string | null }).savedThinkingLevel = "high";
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      if (transition === "resume") {
        writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "existing\n");
        await handlers.onResumeSession({ type: "resume_session", session_id: "target" });
      } else {
        await handlers.onNewSession({ type: "new_session", session_id: "target" });
      }
      expect((fixture.deps.harnessRef.current as any).options.thinkingLevel).toBe("high");
      expect(fixture.state.quickThinkingOverride).toBe(false);
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("keeps the active session untouched when target preparation fails", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-prepare-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    const fixture = createFixture(workspaceDir);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockRejectedValue(new Error("storage unavailable"));

    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      await handlers.onNewSession({ type: "new_session", session_id: "session-new" });
      writeFileSync(join(workspaceDir, ".native", "sessions", "default", "session-resume.jsonl"), "existing\n");
      await handlers.onResumeSession({ type: "resume_session", session_id: "session-resume" });

      expect(fixture.oldLogger.close).not.toHaveBeenCalled();
      expect(fixture.oldUnsubscribe).not.toHaveBeenCalled();
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
      expect(fixture.deps.config.sessionId).toBe(fixture.oldSessionId);
      expect(fixture.deps.config.sessionTaskDir).toBe(fixture.oldTaskDir);
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.runtimeContext.getSnapshot().session?.session_id).toBe(fixture.oldSessionId);
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it.each([false, true])("reconciles tool writes that settle after target preparation (rollback=%s)", async rollback => {
    const workspaceDir = join(tmpdir(), `hogagent-session-tools-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    const registry = fixture.deps.toolRegistry;
    const base = { name: "read" } as any; const added = { name: "added" } as any;
    registry.register(base, { source: "builtin" });
    let oldTools = [base];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(fixture.oldHarness, {
      getTools: () => oldTools, getActiveTools: () => oldTools,
      setTools: async (tools: any[]) => { await gate; if (rollback) throw new Error("failed write"); oldTools = tools; },
    });
    const queued = vi.spyOn(registry, "withStableTools");
    try {
      const registration = registry.registerOnHarness(fixture.oldHarness as any, [added], { source: "extension" });
      const outcome = registration.catch(error => error);
      await Promise.resolve();
      const transition = createSessionHandlers(fixture.deps as any, fixture.state as any)
        .onNewSession({ type: "new_session", session_id: "session-new" });
      await vi.waitFor(() => expect(queued).toHaveBeenCalledTimes(2));
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      release(); await outcome; await transition;
      expect((fixture.deps.harnessRef.current as any).getTools()).toEqual(rollback ? [base] : [base, added]);
      expect(registry.snapshotTopLevel()).toEqual(rollback ? [base] : [base, added]);
    } finally { release(); rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it("allows aborting tools and replacement hooks to register without holding the publication lock", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-hook-tools-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    const registry = fixture.deps.toolRegistry;
    let tools: any[] = [];
    Object.assign(fixture.oldHarness, {
      getTools: () => tools, getActiveTools: () => tools,
      setTools: async (next: any[]) => { tools = next; },
    });
    const register = (name: string) => registry.registerOnHarness(
      () => fixture.deps.harnessRef.current as any, [{ name } as any], { source: "extension" },
    );
    fixture.oldHarness.abort.mockImplementationOnce(() => register("before_publication"));
    vi.spyOn(extensions, "notifyHarnessReplaced").mockImplementationOnce(() => register("after_publication"));
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any)
        .onNewSession({ type: "new_session", session_id: "session-new" });
      expect((fixture.deps.harnessRef.current as any).getTools().map((tool: any) => tool.name))
        .toEqual(["before_publication", "after_publication"]);
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it("keeps the old session published when target tool reconciliation fails", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-tools-fail-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    mocks.setTargetTools.mockRejectedValueOnce(new Error("target storage unavailable"));
    try {
      await expect(createSessionHandlers(fixture.deps as any, fixture.state as any)
        .onNewSession({ type: "new_session", session_id: "session-new" })).rejects.toThrow("target storage unavailable");
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.oldLogger.close).not.toHaveBeenCalled();
      expect(fixture.oldUnsubscribe).not.toHaveBeenCalled();
      expect(fixture.runtimeContext.getSnapshot().session?.session_id).toBe(fixture.oldSessionId);
    } finally { rmSync(workspaceDir, { recursive: true, force: true }); }
  });

  it.each(["new", "resume", "switch", "fast-resume"] as const)("waits for old cancellation callbacks before %s publication", async kind => {
    const workspaceDir = join(tmpdir(), `hogagent-session-abort-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const sessionsDir = join(workspaceDir, ".native", "sessions", "default");
    mkdirSync(sessionsDir, { recursive: true });
    if (kind === "resume" || kind === "switch") writeFileSync(join(sessionsDir, "session-new.jsonl"), "existing\n");
    mocks.openStorage.mockResolvedValue(new InMemorySessionStorage({ metadata: { id: "session-new", createdAt: new Date().toISOString() } }));
    const scopedTool = { name: "old_session_tool" } as any;
    fixture.deps.toolRegistry.register(scopedTool, { source: "extension" });
    let tools = [scopedTool];
    Object.assign(fixture.oldHarness, { getTools: () => tools, getActiveTools: () => tools,
      setTools: async (next: any[]) => { tools = next; } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const observed: string[] = [];
    vi.spyOn(extensions, "notifyAgentAbort").mockImplementationOnce(async () => {
      await gate;
      observed.push(fixture.deps.config.sessionId);
      await fixture.deps.toolRegistry.unregisterFromHarness(() => fixture.deps.harnessRef.current as any, [scopedTool.name]);
      observed.push("cleanup-tools");
      // Failure still completes the cancellation boundary and permits publication.
      if (kind === "resume") throw new Error("cleanup hook failed after removing its tool");
    });
    const replaced = vi.spyOn(extensions, "notifyHarnessReplaced").mockResolvedValue(undefined);
    const abort = createPromptHandlers(fixture.deps as any, fixture.state as any).onAbort();
    const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
    const transition = kind === "new" ? handlers.onNewSession({ type: "new_session", session_id: "session-new" })
      : kind === "switch" ? handlers.onSwitchSession({ type: "switch_session", session_id: "session-new" })
      : handlers.onResumeSession({ type: "resume_session", session_id: kind === "resume" ? "session-new" : fixture.oldSessionId,
          session_context: { schema_version: "1.0", attributes: { tenant: "new" } } });
    try {
      await vi.waitFor(() => expect(isSessionTransitionInProgress()).toBe(true));
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.deps.config.sessionId).toBe(fixture.oldSessionId);
      expect(fixture.runtimeContext.getSnapshot().session?.attributes).toEqual({ tenant: "old" });
      expect(replaced).not.toHaveBeenCalled();
    } finally { release(); await abort; await transition; rmSync(workspaceDir, { recursive: true, force: true }); }
    expect(observed).toEqual([fixture.oldSessionId, "cleanup-tools"]);
    expect((fixture.deps.harnessRef.current as any).getTools()).toEqual([]);
    expect(isSessionTransitionInProgress()).toBe(false);
    const events = write.mock.calls.map(([line]) => JSON.parse(String(line)));
    const completion = events.findIndex(event => event.type === "abort_completed");
    expect(events[completion].session_id).toBe(fixture.oldSessionId);
    expect(completion).toBeLessThan(events.findIndex(event => ["session_created", "session_switched", "ready"].includes(event.type)));
  });

  it("publishes a prepared new session as one committed tuple", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-commit-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    const fixture = createFixture(workspaceDir);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});

    try {
      const handlers = createSessionHandlers(fixture.deps as any, fixture.state as any);
      await handlers.onNewSession({
        type: "new_session",
        session_id: "session-new",
        session_context: {
          schema_version: "1.0",
          attributes: { tenant: "new" },
        },
      });

      expect(fixture.oldLogger.close).toHaveBeenCalledOnce();
      expect(fixture.oldUnsubscribe).toHaveBeenCalledOnce();
      expect(fixture.oldHarness.abort).toHaveBeenCalledOnce();
      expect(fixture.deps.config.sessionId).toBe("session-new");
      expect(fixture.deps.config.sessionTaskDir).toBe(join(workspaceDir, "tasks", "session-new"));
      expect(fixture.deps.harnessRef.current).not.toBe(fixture.oldHarness);
      expect(fixture.deps.llmTracking.sessionId).toBe("session-new");
      expect(fixture.runtimeContext.getSnapshot().session).toMatchObject({
        session_id: "session-new",
        attributes: { tenant: "new" },
      });
      const events = writeSpy.mock.calls.map(([line]) => JSON.parse(String(line).trim()));
      expect(events.some((event) => (
        event.type === "session_created" && event.session_id === "session-new"
      ))).toBe(true);
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("rejects an invalid resume mode before touching the active session", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-mode-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any).onResumeSession({
        type: "resume_session",
        session_id: "target",
        mode: "turbo",
      });
      const event = JSON.parse(String(writeSpy.mock.calls.at(-1)![0]));
      expect(event).toMatchObject({
        type: "error",
        command_type: "resume_session",
        error: expect.stringContaining("quick, standard, or long_task"),
      });
      expect(fixture.deps.harnessRef.current).toBe(fixture.oldHarness);
      expect(fixture.oldHarness.abort).not.toHaveBeenCalled();
      expect(mocks.openStorage).not.toHaveBeenCalled();
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("uses a validated requested resume mode and locks the restored session title", async () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-resume-mode-${randomUUID()}`);
    mkdirSync(join(workspaceDir, ".native", "sessions", "default"), { recursive: true });
    writeFileSync(join(workspaceDir, ".native", "sessions", "default", "target.jsonl"), "existing\n");
    mkdirSync(join(workspaceDir, "tasks", "target"), { recursive: true });
    writeFileSync(join(workspaceDir, "tasks", "target", "mode.json"), JSON.stringify({ mode: "standard" }));
    const fixture = createFixture(workspaceDir);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mocks.openStorage.mockResolvedValue({});
    try {
      await createSessionHandlers(fixture.deps as any, fixture.state as any).onResumeSession({
        type: "resume_session",
        session_id: "target",
        mode: "quick",
      });
      const events = writeSpy.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(events.at(-1)).toMatchObject({ type: "ready", session_id: "target", mode: "quick", _resumed: true });
      expect(fixture.deps.currentModeRef.value).toBe("quick");
      expect(fixture.state.sessionNameSaved).toBe(true);
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("reports the active Session ID in an empty session list", () => {
    const workspaceDir = join(tmpdir(), `hogagent-session-list-${randomUUID()}`);
    const fixture = createFixture(workspaceDir);
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      createSessionHandlers(fixture.deps as any, fixture.state as any).onListSessions();
      expect(JSON.parse(String(writeSpy.mock.calls.at(-1)![0]))).toMatchObject({
        type: "session_list",
        sessions: [],
        current_session_id: fixture.oldSessionId,
      });
    } finally {
      writeSpy.mockRestore();
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});

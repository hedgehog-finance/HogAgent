import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentHarness } from "../../src/vendor/agent/harness/agent-harness.ts";
import { NodeExecutionEnv } from "../../src/vendor/agent/harness/env/nodejs.ts";
import { Session } from "../../src/vendor/agent/harness/session/session.ts";
import { InMemorySessionStorage } from "../../src/vendor/agent/harness/session/memory-storage.ts";
import { register } from "../../src/vendor/ai/providers/openai-completions.ts";
import type { AgentTool } from "../../src/vendor/agent/types.ts";
import { configModelToAgentModel, withExplicitCache } from "../../src/model-utils.ts";
import { buildSystemPrompt } from "../../src/system-prompt.ts";
import { registerLlmMetadataHook } from "../../src/llm-metadata-hook.ts";
import { subscribeToHarnessEvents } from "../../src/harness-events.ts";
import { resetAllModuleState } from "../../src/agent-state.ts";
import { emitEvent } from "../../src/rpc.ts";
import type { ActivityLogger } from "../../src/utils/activity-logger.ts";
import type { HogAgentConfig } from "../../src/utils/types.ts";

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("../../src/utils/logger.ts", () => ({ createLogger: () => logs, logger: logs }));
vi.mock("../../src/rpc.ts", () => ({ emitEvent: vi.fn() }));
vi.mock("../../src/extensions/index.ts", () => ({ notifyBeforeAgentEnd: vi.fn(async () => {}) }));

beforeEach(() => { vi.clearAllMocks(); resetAllModuleState(); register(); });
afterEach(() => { vi.unstubAllGlobals(); resetAllModuleState(); });

async function runStream(deltas: Record<string, unknown>[], thinkingLevel: "off" | "low") {
  const chunks = [...deltas.map(delta => ({ delta, finish_reason: null })), { delta: {}, finish_reason: "stop" }];
  const sse = chunks.map(choice => `data: ${JSON.stringify({
    id: "fixture-response", object: "chat.completion.chunk", created: 1, model: "qwen3.8-flash",
    choices: [{ index: 0, ...choice }],
  })}\n\n`).join("") + "data: [DONE]\n\n";
  const fetchMock = vi.fn(async () => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", fetchMock); // No live API, credentials, or network access.
  const model = withExplicitCache(configModelToAgentModel(
    { id: "qwen3.8-flash", name: "Qwen", contextWindow: 128_000 },
    "hedgehog", "https://fixture.invalid/v1", true,
  ), false);
  const session = new Session(new InMemorySessionStorage());
  const harness = new AgentHarness({
    env: new NodeExecutionEnv({ cwd: tmpdir() }), session, model, tools: [] as AgentTool[], resources: {}, thinkingLevel,
    getApiKeyAndHeaders: async () => ({ apiKey: "fixture-secret" }),
    systemPrompt: () => buildSystemPrompt({
      workspaceDir: tmpdir(), sessionTaskDir: tmpdir(), model, skills: [], activeTools: [], currentMode: "quick",
    }),
  });
  registerLlmMetadataHook(harness, { sessionId: "fixture-session", workId: "", taskId: "" });
  subscribeToHarnessEvents(harness, {
    setStatus: vi.fn(), updateLastOutput: vi.fn(), log: vi.fn(),
  } as unknown as ActivityLogger, {} as HogAgentConfig);
  await harness.prompt("fixture private user prompt");
  expect(fetchMock).toHaveBeenCalledOnce();
  const request = JSON.parse((fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1].body as string);
  const entries = await session.getEntries();
  const assistant = entries.reverse().find(entry => entry.type === "message" && entry.message.role === "assistant");
  expect(assistant?.type).toBe("message");
  if (assistant?.type !== "message" || assistant.message.role !== "assistant") throw new Error("Missing assistant");
  expect(assistant.message.stopReason).toBe("stop");
  const events = vi.mocked(emitEvent).mock.calls.map(([event]) => event);
  return { request, message: assistant.message, events };
}

describe("Qwen response channel transport", () => {
  it.each(["reasoning_content", "reasoning", "reasoning_text"])("keeps %s separate through RPC and native storage", async field => {
    const { request, message, events } = await runStream([
      { [field]: "fixture analysis" },
      { [field]: " continued", content: "用户答案" },
      { content: "，完整。" },
    ], "low");
    expect(request.enable_thinking).toBe(true);
    expect(JSON.stringify(request)).not.toContain("cache_control");
    expect(message.content.filter(block => block.type === "thinking")).toEqual([
      { type: "thinking", thinking: "fixture analysis continued", thinkingSignature: field },
    ]);
    expect(message.content.filter(block => block.type === "text")).toEqual([{ type: "text", text: "用户答案，完整。" }]);
    expect(events.filter(event => event.type === "thinking").map(event => event.delta).join("")).toBe("fixture analysis continued");
    expect(events.filter(event => event.type === "message_update").map(event => event.delta).join("")).toBe("用户答案，完整。");
    expect(logs.info).toHaveBeenCalledWith("LLM request channels", expect.objectContaining({ thinkingLevel: "low", enableThinking: true }));
    expect(logs.info).toHaveBeenCalledWith("LLM response channels", expect.objectContaining({
      responseId: "fixture-response", textChars: 8, thinkingChars: 26,
    }));
    const diagnostics = JSON.stringify(logs.info.mock.calls);
    for (const secret of ["fixture-secret", "fixture private user prompt", "fixture analysis", "用户答案"]) {
      expect(diagnostics).not.toContain(secret);
    }
  });

  it("explicitly disables Qwen thinking and includes the direct-answer contract in Quick", async () => {
    const text = "我需要先说明证据边界。这是给用户的完整解释。";
    const { request, message, events } = await runStream([{ content: text }], "off");
    expect(request.enable_thinking).toBe(false);
    expect(request.tools).toBeUndefined();
    expect(request.messages[0].content).toContain("## Response channels");
    expect(request.messages[0].content).toContain("do not simulate a thinking channel");
    expect(request.messages[0].content).toContain("switch to Standard (标准模式)");
    expect(request.messages[0].content).not.toContain("\n<available_skills>\n");
    expect(message.content).toEqual([{ type: "text", text }]);
    expect(events.filter(event => event.type === "thinking")).toEqual([]);
    expect(events.filter(event => event.type === "message_update").map(event => event.delta).join("")).toBe(text);
  });

  it("preserves unmarked upstream content as evidence instead of guessing a boundary", async () => {
    const text = "fixture internal draft\n\nfixture answer";
    const { message } = await runStream([{ content: text }], "off");
    expect(message.content).toEqual([{ type: "text", text }]);
    expect(logs.info).toHaveBeenCalledWith("LLM response channels", expect.objectContaining({ thinkingChars: 0, textChars: text.length }));
  });
});

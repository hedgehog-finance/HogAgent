import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentHarness } from "../../src/vendor/agent/harness/agent-harness.ts";
import type { AgentHarnessEvent } from "../../src/vendor/agent/harness/types.ts";
import type { ActivityLogger } from "../../src/utils/activity-logger.ts";
import type { HogAgentConfig, RpcEvent } from "../../src/utils/types.ts";

vi.mock("../../src/rpc.ts", () => ({ emitEvent: vi.fn() }));
vi.mock("../../src/extensions/index.ts", () => ({ notifyBeforeAgentEnd: vi.fn(async () => {}) }));

import { notifyBeforeAgentEnd } from "../../src/extensions/index.ts";
import { emitEvent } from "../../src/rpc.ts";
import { MAX_TURNS_PER_PROMPT, resetAllModuleState, setAbortRequested, setHarnessFinalizationDeferred } from "../../src/agent-state.ts";
import { subscribeToHarnessEvents } from "../../src/harness-events.ts";
import { AutomationRuntime, setAutomationRuntime } from "../../src/automation/runtime.ts";

describe("assistant message_end terminal protocol", () => {
  afterEach(() => { setAutomationRuntime(undefined); });
  let listener: ((event: AgentHarnessEvent) => void | Promise<void>) | undefined;

  beforeEach(() => {
    vi.mocked(emitEvent).mockReset();
    resetAllModuleState();
    listener = undefined;

    const harness = {
      steer: vi.fn(async () => {}), abort: vi.fn(async () => ({ clearedSteer: [], clearedFollowUp: [] })),
      subscribe: (handler: (event: AgentHarnessEvent) => void | Promise<void>) => {
        listener = handler;
        return () => {};
      },
    } as unknown as AgentHarness;
    const activityLogger = {
      setStatus: vi.fn(),
      updateLastOutput: vi.fn(),
    } as unknown as ActivityLogger;

    subscribeToHarnessEvents(harness, activityLogger, {} as HogAgentConfig);
  });

  const emittedEvents = (): RpcEvent[] => vi.mocked(emitEvent).mock.calls.map(([event]) => event);

  it("marks only turns whose delivery decision has already been removed from the reply", async () => {
    const content = '上次使用的格式如下。\n{"files":[{"path":"old.md"}]}';
    const decision = { schema_version: "1.0", type: "delivery_decision", mode: "none" };
    for (const text of [content, content + "\n" + JSON.stringify(decision)]) {
      const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] };
      await listener?.({ type: "turn_end", message, toolResults: [] } as unknown as AgentHarnessEvent);
    }
    const [legacy, resolved] = emittedEvents();
    expect(legacy).toMatchObject({ type: "turn_end", content });
    expect(legacy).not.toHaveProperty("artifact_control_stripped");
    expect(resolved).toMatchObject({ type: "turn_end", content, artifact_control_stripped: true, delivery_decision: decision });
  });

  it("emits an error terminal message_end and keeps the independent error event", () => {
    listener?.({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "provider unavailable",
        content: [],
      },
    } as unknown as AgentHarnessEvent);

    expect(emittedEvents()).toEqual([
      {
        type: "message_end",
        role: "assistant",
        terminal_status: "error",
        stop_reason: "error",
        error_message: "provider unavailable",
      },
      { type: "error", error: "LLM call failed: provider unavailable" },
    ]);
  });

  it("marks a benign tail error as success without emitting an independent error", () => {
    listener?.({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "finishReason: MALFORMED_FUNCTION_CALL",
        content: [{ type: "text", text: "完整内容" }],
      },
    } as unknown as AgentHarnessEvent);

    expect(emittedEvents()).toEqual([{
      type: "message_end",
      role: "assistant",
      terminal_status: "success",
      stop_reason: "error",
      error_message: "finishReason: MALFORMED_FUNCTION_CALL",
    }]);
  });

  it.each([false, true])("accepts a final reply at the turn budget and stops unfinished tool loops (tools=%s)", async hasTools => {
    const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };
    for (let turn = 0; turn < MAX_TURNS_PER_PROMPT; turn++) await listener?.({ type: "turn_start" } as AgentHarnessEvent);
    await listener?.({ type: "turn_end", message, toolResults: hasTools ? [{}] : [] } as unknown as AgentHarnessEvent);
    await listener?.({ type: "agent_end", messages: [message] } as unknown as AgentHarnessEvent);
    expect(emittedEvents().at(-1)).toMatchObject({ type: "agent_end", reason: hasTools ? "max_turn_requests" : "completed" });
    expect(emittedEvents().filter(event => event.type === "error")).toHaveLength(hasTools ? 1 : 0);
  });

  it.each([false, new Error("delivery failed")])("reports delivery failure once (%s)", async failure => {
    if (failure === false) vi.mocked(notifyBeforeAgentEnd).mockResolvedValueOnce(false);
    else vi.mocked(notifyBeforeAgentEnd).mockRejectedValueOnce(failure);
    await listener?.({ type: "agent_end", messages: [] } as unknown as AgentHarnessEvent);
    expect(emittedEvents().map(event => event.type)).toEqual(["error", "agent_end"]);
    expect(emittedEvents().at(-1)).toMatchObject({ reason: "error" });
  });

  it("honors cancellation while delivery is settling", async () => {
    vi.mocked(notifyBeforeAgentEnd).mockImplementationOnce(async () => { setAbortRequested(true); return true; });
    await listener?.({ type: "agent_end", messages: [] } as unknown as AgentHarnessEvent);
    expect(emittedEvents()).toEqual([{ type: "agent_end", message_count: 0, reason: "cancelled" }]);
  });

  it("defers the nested final-summary agent_end to the outer long_task lifecycle", async () => {
    setHarnessFinalizationDeferred(true);
    await listener?.({
      type: "agent_end",
      messages: [],
    } as unknown as AgentHarnessEvent);

    expect(emittedEvents()).toEqual([]);
  });
  it("suppresses native agent_end while automation handoff belongs to the outer Prompt", async () => {
    setAutomationRuntime({ hasHandoff: () => true } as unknown as AutomationRuntime);
    setHarnessFinalizationDeferred(false);
    await listener?.({ type: 'agent_end', messages: [] } as unknown as AgentHarnessEvent);
    expect(emittedEvents()).toEqual([]);
  });

  it.each([
    [{ stopReason: "error", errorMessage: "provider unavailable", content: [] }, "error"],
    [{ stopReason: "aborted", content: [] }, "cancelled"],
    [{ stopReason: "error", errorMessage: "finishReason: MALFORMED_FUNCTION_CALL", content: [{ type: "text", text: "完整内容" }] }, "completed"],
    [{ stopReason: "stop", content: [{ type: "text", text: "recovered" }] }, "completed"],
  ])("carries the final assistant outcome on run boundaries: %j", async (fields, reason) => {
    const message = { role: "assistant", ...fields };
    await listener?.({ type: "turn_end", message, toolResults: [] } as unknown as AgentHarnessEvent);
    await listener?.({ type: "agent_end", messages: [
      { role: "toolResult", isError: true, content: [{ type: "text", text: "earlier tool failure" }] }, message,
    ] } as unknown as AgentHarnessEvent);
    expect(emittedEvents().filter(event => event.type === "turn_end" || event.type === "agent_end"))
      .toEqual([expect.objectContaining({ type: "turn_end", reason }), expect.objectContaining({ type: "agent_end", reason })]);
    if (reason === "error") expect(emittedEvents().at(-1)?.error).toBe("provider unavailable");
    if (reason === "completed") expect(emittedEvents().at(-1)?.error).toBeUndefined();
  });
});

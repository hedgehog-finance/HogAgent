import { AgentHarness } from "../../src/vendor/agent/harness/agent-harness.ts";
import { NodeExecutionEnv } from "../../src/vendor/agent/harness/env/nodejs.ts";
import { Session } from "../../src/vendor/agent/harness/session/session.ts";
import { InMemorySessionStorage } from "../../src/vendor/agent/harness/session/memory-storage.ts";
import { describe, expect, it, vi } from "vitest";
import { Type } from "@sinclair/typebox";
import { AgentToolRegistry, isTopLevelOnlyTool } from "../../src/tool-registry.ts";
import type { AgentTool } from "../../src/vendor/agent/types.ts";

function tool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: name,
    parameters: Type.Object({}),
    execute: vi.fn(async () => ({ content: [{ type: "text" as const, text: name }], details: {} })),
  };
}

describe("AgentToolRegistry", () => {
  it("rejects reentrant tool updates from an awaited Harness subscriber and recovers the queue", async () => {
    const base = tool("read"); const added = tool("added");
    const registry = new AgentToolRegistry([{ tool: base, registration: { source: "builtin" } }]);
    const harness = new AgentHarness({ env: new NodeExecutionEnv({ cwd: process.cwd() }),
      session: new Session(new InMemorySessionStorage()), tools: [base],
      model: { id: "mock", name: "fixture", api: "openai-completions", provider: "fixture", baseUrl: "http://127.0.0.1", contextWindow: 200_000,
        maxTokens: 1000, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    });
    const unsubscribe = harness.subscribe(async event => {
      if (event.type === "tools_update") {
        await registry.registerOnHarness(harness, [tool("nested")], { source: "extension" });
      }
    });
    await expect(registry.registerOnHarness(harness, [added], { source: "extension" })).rejects.toThrow(/reentrant/i);
    expect(registry.namesTopLevel()).toEqual(["read"]);
    expect(harness.getTools()).toEqual([base]);
    unsubscribe();
    await registry.registerOnHarness(harness, [added], { source: "extension" });
    expect(harness.getTools()).toEqual([base, added]);
  }, 1500);

  it("allows callbacks inherited from a finished queue operation to enqueue later", async () => {
    const registry = new AgentToolRegistry();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let delayed!: Promise<string>;
    await registry.withStableTools(async () => {
      delayed = gate.then(() => registry.withStableTools(async () => "done"));
    });
    release();
    await expect(delayed).resolves.toBe("done");
  });

  it("keeps external MCP tools top-level only", () => {
    const base = tool("read");
    const external = tool("mcp_discover");
    const registry = new AgentToolRegistry([
      { tool: base, registration: { source: "builtin" } },
      { tool: external, registration: { source: "external_mcp", topLevelOnly: true } },
    ]);
    expect(registry.snapshotTopLevel().map((item) => item.name)).toEqual(["read", "mcp_discover"]);
    expect(registry.snapshotSubAgent().map((item) => item.name)).toEqual(["read"]);
    expect(isTopLevelOnlyTool(external)).toBe(true);
  });

  it("fails closed on name collisions", () => {
    const registry = new AgentToolRegistry();
    registry.register(tool("duplicate"), { source: "builtin" });
    expect(() => registry.register(tool("duplicate"), { source: "external_mcp", topLevelOnly: true }))
      .toThrow(/Duplicate tool name/);
  });

  it("isolates rollback from another asynchronous tool registration", async () => {
    const base = tool("read");
    const first = tool("first"); const second = tool("second");
    const registry = new AgentToolRegistry([{ tool: base, registration: { source: "builtin" } }]);
    let tools = [base];
    let activeTools = [base];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const harness = {
      getTools: () => tools, getActiveTools: () => activeTools,
      setTools: vi.fn(async (next: AgentTool[], active: string[]) => {
        if (next.includes(second)) throw new Error("storage unavailable");
        await gate;
        tools = next; activeTools = next.filter(item => active.includes(item.name));
      }),
    };
    const registration = registry.registerOnHarness(harness as any, [first], { source: "extension" });
    const failed = registry.registerOnHarness(harness as any, [second], { source: "extension" });
    const rejection = expect(failed).rejects.toThrow("storage unavailable");
    release(); await registration; await rejection;
    expect(registry.namesTopLevel()).toEqual(["read", "first"]);
    expect(tools).toEqual([base, first]);
    expect(activeTools).toEqual([base, first]);
  });

  it("applies removal after a pending registration of the same tool", async () => {
    const base = tool("read"); const added = tool("added");
    const registry = new AgentToolRegistry([{ tool: base, registration: { source: "builtin" } }]);
    let tools = [base];
    const harness = { getTools: () => tools, getActiveTools: () => tools,
      setTools: vi.fn(async (next: AgentTool[]) => { tools = next; }) };
    await Promise.all([
      registry.registerOnHarness(harness as any, [added], { source: "extension" }),
      registry.unregisterFromHarness(harness as any, ["added"]),
    ]);
    expect(registry.namesTopLevel()).toEqual(["read"]);
    expect(tools).toEqual([base]);
  });

  it("resolves queued extension writes against the published replacement", async () => {
    const base = tool("read"); const added = tool("added");
    const registry = new AgentToolRegistry([{ tool: base, registration: { source: "builtin" } }]);
    const makeHarness = () => {
      let tools = [base];
      return { getTools: () => tools, getActiveTools: () => tools,
        setTools: vi.fn(async (next: AgentTool[]) => { tools = next; }) };
    };
    const old = makeHarness(); const replacement = makeHarness(); let current = old;
    const publication = registry.withStableTools(async () => { current = replacement; });
    const registration = registry.registerOnHarness(() => current as any, [added], { source: "extension" });
    await Promise.all([publication, registration]);
    expect(old.getTools()).toEqual([base]);
    expect(replacement.getTools()).toEqual([base, added]);
  });

  it("serializes a Quick scope change behind an outstanding full-tool write", async () => {
    const base = tool("read"); const added = tool("added");
    const registry = new AgentToolRegistry([{ tool: base, registration: { source: "builtin" } }]);
    let tools = [base]; let active = [base];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const harness = { getTools: () => tools, getActiveTools: () => active,
      setTools: vi.fn(async (next: AgentTool[], names: string[]) => {
        await gate; tools = next; active = next.filter(item => names.includes(item.name));
      }),
      setActiveTools: vi.fn(async (names: string[]) => { active = tools.filter(item => names.includes(item.name)); }),
    };
    const registration = registry.registerOnHarness(harness as any, [added], { source: "extension" });
    await Promise.resolve();
    expect(registry.namesTopLevel()).toEqual(["read"]);
    expect(registry.snapshotSubAgent()).toEqual([base]);
    const quick = registry.setActiveTools(harness as any, []);
    expect(harness.setActiveTools).not.toHaveBeenCalled();
    release(); await Promise.all([registration, quick]);
    expect(active).toEqual([]);
    await registry.registerOnHarness(harness as any, [tool("later")], { source: "extension" });
    expect(active).toEqual([]);
  });

  it("restores a scoped tool list after an extension has removed one of its tools", async () => {
    const base = tool("read"); const registry = new AgentToolRegistry();
    const harness = { getTools: () => [base], setActiveTools: vi.fn(async () => {}) };
    await registry.setActiveTools(harness as any, ["read", "removed"]);
    expect(harness.setActiveTools).toHaveBeenCalledWith(["read"]);
  });

  it("does not activate a new tool when the harness currently exposes a scoped subset", async () => {
    const base = tool("read");
    const external = tool("mcp_discover");
    const registry = new AgentToolRegistry([
      { tool: base, registration: { source: "builtin" } },
    ]);
    let tools = [base];
    let activeTools: AgentTool[] = [];
    const harness = {
      getTools: () => tools,
      getActiveTools: () => activeTools,
      setTools: vi.fn(async (nextTools: AgentTool[], activeNames: string[]) => {
        tools = nextTools;
        activeTools = nextTools.filter((item) => activeNames.includes(item.name));
      }),
    };
    await registry.registerOnHarness(harness as any, [external], { source: "external_mcp", topLevelOnly: true });
    expect(activeTools).toEqual([]);
  });
});

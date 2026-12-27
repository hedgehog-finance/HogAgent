# HogAgent Extension APIs and Interfaces

## Overview

See the [current capability inventory](capability-inventory.md) for all five modules, default states and exact tool counts. Module initialization and tool registration are distinct: `external-mcp` can load without exposing tools.

Extensions are the primary mechanism for adding functionality to HogAgent beyond the built-in tools. They can register tools, use Pi's hook system to intercept tool results, and emit RPC events.

Tool snapshots (including Sub-Agent snapshots) expose only committed registrations. Await `registerTool`/`unregisterTool`: operations share a queue with main-session tool scopes and session publication, and resolve the current Harness when execution begins. A registration cannot commit only to a retired Harness or overwrite a Quick/planning/final-summary restriction. Session replacement reconciles tools after any pending commit/rollback; `onHarnessReplaced` runs outside the queue and may await further registrations. Restoring a saved scope omits tools removed while that scope was active.

Do not await another registration, removal or tool-scope change from an awaited `tools_update` callback: it would wait for the transaction currently invoking that callback. HogAgent rejects this reentry explicitly and permits the original transaction to roll back. Make the change after the owning update Promise has settled; `onHarnessReplaced` remains outside the queue and supports awaited registration. Independent callers still queue normally.

Session publication waits for any previously started `onAgentAbort` callbacks without holding the tool queue, allowing those callbacks to finish tool cleanup against the old session. All cancellation callbacks run even when one throws synchronously, and settlement waits for every callback. Fast resume and writable history switches share this boundary; read-only history does not wait for cancellation.

HogAgent ships with **5 built-in extensions**:
- `content-compressor` — Automatic tool result compression
- `sub-agent` — Isolated sub-agent spawning
- `delivery-manager` — Run-policy-aware real-file delivery; `deliver_files` remains a compatibility tool
- `artifact-manifest` — Always-on internal artifact classification, provenance and task snapshots; never a delivery
- `external-mcp` — Independent standard MCP Client with allowlisted capabilities and operation recovery

---

## IExtension Interface

Every extension must implement this interface:

```typescript
interface IExtension {
  /** Unique name (kebab-case). */
  name: string;

  /** Semantic version. */
  version: string;

  /**
   * Initialize the extension.
   * @param context - HogAgentContext providing extension APIs
   * @param config - Optional config from hogagent.json extensions[].config
   */
  initialize(context: HogAgentContext, config?: unknown): Promise<void>;

  /** Awaited before a terminal agent_end event for the current run. */
  beforeAgentEnd?(): Promise<void>;

  /** Awaited when the active Agent run is aborted. */
  onAgentAbort?(): Promise<void>;

  /** Optional shutdown hook (called in reverse init order). */
  shutdown?(): Promise<void>;

  /**
   * Called after new_session/resume_session replaces the AgentHarness instance.
   * Extensions holding harness event hooks (e.g. tool_result interceptors)
   * must re-attach them here — hooks on the old harness are dead.
   */
  onHarnessReplaced?(harness: AgentHarness): void | Promise<void>;

  /**
   * Called when the extension's persisted config changes at runtime (save_settings).
   * Lets loaded extensions apply new settings without a process restart.
   * Extensions disabled at startup are never loaded, so enabling one still requires a restart.
   */
  applyConfigUpdate?(enabled: boolean, config?: unknown): void | Promise<void>;
}
```

---

## HogAgentContext API

The `HogAgentContext` is passed to every extension during initialization:

### Tool Registration

```typescript
/** Register a tool available to the LLM. */
registerTool(tool: unknown, registration?: AgentToolRegistration): Promise<void>;

/** Remove a tool by name. */
unregisterTool(name: string, ...additionalNames: string[]): Promise<void>;
```

**Tool object shape (AgentTool):**
```typescript
{
  name: string;               // snake_case identifier
  label: string;             // Human-readable name
  description: string;        // Description for LLM
  parameters: TSchema;        // TypeBox schema
  execute: (
    toolCallId: string,
    params: unknown,          // Cast internally
    signal?: AbortSignal,
    onUpdate?: (update: unknown) => void
  ) => Promise<AgentToolResult>;
}
```

### Event System

```typescript
/** Subscribe to a local event. Returns unsubscribe function. */
on(event: string, handler: (...args: unknown[]) => void): () => void;

/** Emit event to stdout (RPC) and local listeners. */
emitEvent(event: RpcEvent): void;
```

### Configuration & State

```typescript
getConfig(): HogAgentConfig;
getSessionId(): string;
getWorkspaceDir(): string;

/** Access the underlying Pi AgentHarness for hook registration. */
getHarness(): AgentHarness;
```

The effective thinking level of a quick-mode prompt may be overridden by the RPC command's optional `thinking_level`. This override is scoped to prompt execution and does not update `llm-settings.json`; extensions should treat `getHarness().getThinkingLevel()` as runtime state and must not persist it as a user setting.

---

## Pi Hook System

The key integration point for extensions is Pi's `AgentHarness` hook system, accessed via `context.getHarness()`.

### `tool_result` Hook

Intercepts tool results **before** they enter the session context. Can modify or replace the result.

```typescript
const harness = context.getHarness();
const unsub = harness.on("tool_result", (event: ToolResultEventArgs) => {
  // event contains:
  //   type: "tool_result"
  //   toolCallId: string
  //   toolName: string
  //   input: unknown
  //   content: Array<{ type: string; text?: string; ... }>
  //   details: unknown
  //   isError: boolean

  if (shouldCompress(event.content)) {
    const compressed = compress(event.content);
    // Return a ToolResultPatch to replace the result:
    return { content: compressed };
  }

  // Return undefined to keep original
  return undefined;
});
```

**ToolResultPatch fields:**
- `content?` — Replace result content blocks
- `details?` — Replace details metadata
- `isError?` — Override error flag
- `terminate?` — Stop agent execution after this result

### `subscribe()` — Observe All Events

```typescript
harness.subscribe((event: AgentHarnessEvent) => {
  // Read-only observation of all harness events
  // event.type: "agent_start" | "agent_end" | "turn_start" | "turn_end"
  //           | "message_start" | "message_update" | "message_end"
  //           | "tool_execution_start" | "tool_execution_end" | etc.
});
```

### Other Hooks

```typescript
// Intercept before LLM provider payload is sent
harness.on("before_provider_payload", (event) => {
  // Can modify system prompt, messages, tools before sending to LLM
});

// Intercept before agent starts
harness.on("before_agent_start", () => {
  // Can inject messages or modify state before a new run
});
```

---

## Built-in Extensions Reference

### 1. content-compressor

**Purpose:** Optionally reduces large tool results using the `tool_result` hook. It is not a hard context-capacity guarantee.

Content compression is off by default. Disabling takes effect at the next idle RPC boundary after the current top-level task finishes: both retrieval tools and their model-visible definitions are removed, the hook is detached, and cached Entry IDs expire. Enabling always requires a process restart. Threshold changes apply only to an already active compressor. Both save_settings and Gateway reload_config await the same extension configuration application; failures are reported rather than acknowledged as applied.

**Compression strategies** (threshold unit: **tokens**, default `5000`, configurable via `textThreshold`):

| Content | Condition | Action |
|---------|-----------|--------|
| Any text | < threshold tokens | Keep original |
| Structured JSON | ≥ threshold | Keep full structure, sample long arrays in place (head + omitted-count marker + tail) via a progressive ladder |
| Markdown (has headings) | ≥ threshold | Table of Contents (progressive depth 3→2→1) |
| Other text | ≥ threshold | Head/tail preview |

While enabled, compressed tool-result text is stored in-memory (max 200 entries, FIFO) and retrievable via `get_tool_details` / `query_tool_result`. This does not restore text omitted by a producing tool such as a bounded `read`.

**Skip compression rules:**

| Scenario | Condition | Reason |
|----------|-----------|--------|
| Runtime disabled | `enabled: false` | Hook and retrieval tools are removed; no new compression |
| Tool error | `isError` or `details.error` | Keep the original failure and recovery guidance, even at low thresholds |
| Retrieval tools | `get_tool_details`, `query_tool_result` | Prevent double-compression loop |
| Raw read | any tool called with `raw=true` | LLM explicitly requests uncompressed |
| Targeted read | `read(path, offset/limit/section)` | LLM intentionally reads a slice |
| Tool opt-out | Tool result `details: { skipCompress: true }` | Includes bounded read pages; preserves continuation hints |

**Lifecycle behavior:**
- `onHarnessReplaced` — re-attaches the `tool_result` hook only while compression remains active to the new Harness after `new_session`/`resume_session` (hooks on the old Harness are dead). The in-memory store is kept so recent entry IDs stay retrievable in-process.
- Initialization registers both retrieval tools as an array via `registerTool` before attaching the compression hook. Registration and removal share the registry's transaction/rollback implementation; failed initialization leaves no compression hook or partially registered tools.
- `applyConfigUpdate` — asynchronous; disabling removes both tools through one registry/Harness update before detaching the hook and clearing the store. The registry restores the exact tool order, registration metadata and active subset on failure, including session-storage failures; the extension does not re-register tools individually. Enabling after disable is deferred to process restart.

**Tools provided:**

| Tool | Description |
|------|-------------|
| `get_tool_details` | Retrieve full uncompressed text by entry ID (supports `lines`/`offset` pagination) |
| `query_tool_result` | Query structured JSON data (filter, sort, aggregate, group_by, field selection) |

**Events emitted:**
- `content_compressed` — `{ tool_call_id, original_length, compressed_length }`

---

### 2. sub-agent

**Purpose:** Allows the main agent to spawn sub-agents using independent Pi AgentHarness instances.

**Architecture:**
```
Main AgentHarness
  └── spawn_sub_agent tool call
       └── Creates:
           ├── InMemorySessionStorage (no persistence)
           ├── Session
           ├── New AgentHarness (independent, shares model config)
           └── Activity log: log-sub-<N>.txt
```

**Tools provided:**

| Tool | Description |
|------|-------------|
| `spawn_sub_agent` | Spawn a sub-agent for a task |

**Parameters:**
- `task_description` (required) — What the sub-agent should do
- `skills` — Optional names of skills to load from the parent's available inventory
- `max_turns` — Positive integer turn budget, including format repair (default: 50)
- `timeout_seconds` — Finite positive timeout in seconds (default: 900s)

**Lifecycle behavior:**
- `applyConfigUpdate` — `save_settings` pushes `maxTurns` / `timeoutSeconds` defaults at runtime (no restart needed).
- Each spawn reads the parent's **current** Harness via `context.getHarness()`, so model changes and session rebuilds are reflected. Sub-agents use their own fixed `minimal` thinking level.
- An already-aborted parent signal prevents any sub-agent model request. The parent abort listener is removed when the sub-agent settles, including failures.
- Execution and the single optional format repair share the same turn budget and cancellation checks. A valid final reply on the last allowed turn completes normally; an unfinished tool loop or a repair requiring another turn returns `max_turns_reached`. Format repair has no active tools or skills and cannot redo business work.
- Parent cancellation and shutdown return `cancelled`; only the sub-agent's own elapsed deadline returns `timeout`. Cancellation is checked again immediately before provider dispatch, including during asynchronous Harness preparation. Both outcomes retain any reported usage.
- Provider failures return `error` without a format-repair request. Cancellation during execution or repair cannot return `completed`; parent cancellation returns `cancelled`, while only the local deadline returns `timeout`.

**Working model:**
- Sub-agent shares the parent's `sessionTaskDir` (`<workspace>/tasks/<session-id>/`)
- No independent filesystem namespace — file operations share the same roots; inherited Bash retains its configured sandbox mode
- Declared `output_files` must be regular files from the Session task directory or Project `publish/src/data`; directories, missing paths, workspace-root and arbitrary external-path fallbacks are filtered out with a warning. Directories are not expanded automatically.
- Independent `InMemorySessionStorage` + `Session` + `AgentHarness`
- `thinkingLevel: "minimal"` for lightweight reasoning
- Each sub-agent has its own activity log: `log-sub-<N>.txt`

**Events emitted:**
- `sub_agent_spawned` — `{ session_id, sub_agent_id, skills, task_description, timestamp }`
- `sub_agent_completed` — `{ session_id, sub_agent_id, status, turns_used, usage?, timestamp }`
  - `session_id` — the session that spawned the sub-agent (captured at spawn time, so late completions after a session switch are still attributed correctly)
  - `usage` — aggregated token usage of the sub-agent's own LLM calls: `{ input, output, cacheRead, cacheWrite, totalTokens }` (shown per sub-agent in the WebUI token stats panel and added to the main agent's totals)

**Usage persistence:** each completed sub-agent appends one record (its aggregated stats: `{ id, status, turns_used, input, output, cacheRead, cacheWrite, totalTokens, timestamp }`) to `<sessionTaskDir>/sub-agent-usage.json`; `switch_session` reads this file and returns it as `subAgentUsage`, so the WebUI rebuilds the per-sub-agent table and merges the values into the main agent's totals after session switch/reload.

**Registry auto-append:** on completion the extension also appends one line to `<sessionTaskDir>/sub-agent-list.txt` in the form `Sub-agent-<index>:<session_id>:<status>:<output_files>` (file created with a `# Sub-agent Registry` header when absent), so neither the main agent nor sub-agents need to maintain the registry manually.

---

### 3. delivery-manager

**Purpose:** Delivers existing managed files through the conversation event protocol. Automatic selection uses the reconciled Manifest and run delivery policy; it does not independently scan filenames.

**Configuration:**
- No extra config needed. Deliveries are stored directly in the session task directory.

**Tools provided:**

| Tool | Description |
|------|-------------|
| `deliver_files` | Deliver one or more existing managed files in a single call. Paths must resolve inside the current Session/Project artifact roots. Params: `files` (array of `{ path: string, summary?: string }`). Internal `.hedgehog/`, intermediate and out-of-root paths are rejected. |

**Automatic finalization:** On the awaited `beforeAgentEnd` lifecycle, standalone HogAgent first reconciles the Manifest, then resolves the effective run-scoped `delivery_decision`. `deliverables` and `raw_data` select only current files in this run's Manifest changes; `selected_files` resolves exact non-intermediate Manifest entries; `none` emits nothing. Session defaults to `deliverables`, Project defaults to `none`. If the required Manifest hook did not run or produced no valid Manifest, automatic delivery fails closed instead of scanning filenames. Restored sessions keep the mtime cutoff for role-based automatic delivery so unchanged historical outputs are not resent.

**Idempotency (mtime-based):** `deliver_files` tracks each delivered file's `mtime`. Re-delivering an unchanged file (same mtime) is skipped with an `[already delivered]` note instead of emitting a duplicate `delivery` event. This applies to session-task-dir files, workspace-relative paths, and external absolute paths (within `sessionTaskDir`/`projectDir`) alike.

Project files remain available through the Project Manifest/API. They are sent to chat only when a locked policy or the final `delivery_decision` selects them; an explicit compatible `deliver_files` call is subject to the same locked policy. In an unlocked standalone run, a successful compatibility-tool call becomes the run's `selected_files` decision.

**Events emitted:**
- `delivery` — `{ path, session_id, description, mime_type, size, timestamp }`
  - `path` is workspace-relative when the file is inside the workspace.

---

### 4. artifact-manifest

**Purpose:** In standalone mode, updates the hidden `.hedgehog/artifact-manifest.json` and per-run snapshots before `agent_end`. Gateway-owned runs skip this write so Gateway performs one authoritative reconciliation. It classifies intermediate, raw, regular and deliverable files, records current-task changes and integrity warnings, and never emits a delivery event. See [Artifact Manifest](./artifact-manifest.md).

### 5. external-mcp

**Purpose:** Connects independently configured external MCP services. When an effective server is enabled, registers the existing five meta tools (`mcp_discover`, `mcp_call_tool`, `mcp_read_resource`, `mcp_get_prompt`, `mcp_operation`) and any configured allowlisted direct `mcp__<server>__<tool>` exposure. Both forms are top-level-only; Quick and Sub-Agents do not receive them. With no effective enabled servers, it registers none.

Configuration lives in system/workspace `mcp-servers.json`. Service installation, connectivity, capability allowlists and native-operation state are separate from extension enablement. Use existing settings/probe/reload RPCs; see [External MCP](external-mcp.md) and [computer automation](computer-automation.md). No payment/setup/reconciliation tool is added by this extension.

---

## Writing a Custom Extension

### Step 1: Create the Extension

```typescript
// Source checkout: extensions/my-extension/index.ts
import { Type } from "@sinclair/typebox";
import type { IExtension, HogAgentContext } from "../../src/utils/types.ts";

export class MyExtension implements IExtension {
  name = "my-extension";
  version = "1.0.0";
  private unsubs: Array<() => void> = [];

  async initialize(context: HogAgentContext): Promise<void> {
    // Register a custom tool
    await context.registerTool({
      name: "my_custom_tool",
      label: "My Custom Tool",
      description: "Does something useful",
      parameters: Type.Object({
        input: Type.String({ description: "Input data" }),
      }),
      execute: async (_id, rawParams) => {
        const params = rawParams as { input: string };
        return { content: [{ type: "text", text: `Processed: ${params.input}` }] };
      },
    });

    // Use Pi hook to observe tool execution
    const harness = context.getHarness();
    const unsub = harness.on("tool_result", (event) => {
      if (event.toolName === "my_custom_tool") {
        context.emitEvent({ type: "my_tool_executed", tool_call_id: event.toolCallId });
      }
      return undefined;
    });
    this.unsubs.push(unsub);
  }

  async shutdown(): Promise<void> {
    for (const unsub of this.unsubs) unsub();
  }
}

export default new MyExtension();
```

### Step 2: Deploy

Place compiled `index.js` in:
- `~/.hogagent/extensions/my-extension/index.js` (system)
- `<workspace>/extensions/my-extension/index.js` (workspace)

### Step 3: Configure (Optional)

Merge an entry into `hogagent.json` (preserve existing settings and entries):
```json
{
  "extensions": [
    { "name": "my-extension", "enabled": true, "config": { "key": "value" } }
  ]
}
```

### Step 4: Verify

Start HogAgent — the `ready` event's capabilities will include your extension name and registered tools.

---

## Extension Discovery Order

1. **Built-in extensions** (fixed order):
   1. `content-compressor` (only when explicitly enabled)
   2. `sub-agent`
   3. `artifact-manifest` (always enabled; old config cannot disable the internal protocol)
   4. `delivery-manager`
   6. `external-mcp`

2. **External extensions** discovered from:
   - `~/.hogagent/extensions/<name>/index.js` (system)
   - `<workspace>/extensions/<name>/index.js` (workspace)

3. **Filtered** by `hogagent.json.extensions`: content compression is opt-in; other extensions default on; `artifact-manifest` cannot be disabled. Loaded compressor settings and sub-agent limits support their existing runtime update hooks. Loading/unloading other modules requires a process restart.

4. **Initialized** sequentially (built-ins first, then externals)

5. **Shutdown** in reverse initialization order

---

## Cross-References

- [Architecture Overview](./architecture.md) — System design
- [RPC Protocol](./orchestrator-integration.md) — Commands and events
- [Skill System](./skills.md) — Skills vs. extensions

### Manifest 与交付实现边界

artifact-manifest 仍先完成独立运行的核对。delivery-manager 保留名称、启停配置和 deliver_files 工具，具体校验与回执实现在 src/artifacts/file-delivery.ts；工具订阅只消费已持久化的 message_end。Gateway-owned 不运行原生自动交付。详见 [Artifact Manifest](artifact-manifest.md)。

FileDelivery 将配置快照、历史回执和收尾 Promise 绑定到同一 run，异步边界重验身份。扩展只绑定工具/生命周期及原 Session 的错误提示，不维护第二份发现索引。

### Sub-agent usage ownership

The sub-agent completion event preserves the parent Session and the Work/Task tracking identifiers captured when it was spawned. Its aggregate usage is independent of the parent message_end stream and is added once to parent consumption; audit-model calls remain separate. The cross-component usage accounting audit is maintained in the Gateway project.

## Long-term memory migration

The native memory extension and its tools are retired. Use the Gateway-distributed hog-gateway-tools Skill through authenticated General MCP. See [Gateway long-term memory](skills.md#unified-long-term-memory-skill) for ownership, the 1800-token content limit, and capture/migration flows.

`memory_save` and `memory_search` are not registered native tools; there is no native `memory_recall` tool either. The removed extension only forwarded calls to KB MCP 59101 and never implemented a standalone database. `memory.enabled` and `memory.mcpKbUrl` left in existing config files do not enable anything. Built-in extension inventories and model tool definitions reflect the remaining extensions; custom external extensions are preserved.

Standalone HogAgent can use the Skill with an accessible Gateway and an authorized external-client Token, or connect another memory provider through the independent External MCP client. The provider may use its own storage and MCP tool schemas. Gateway period notes and Chat cache injection remain Gateway-owned features, not features of the generic MCP client.

`npm run build` removes only stale `dist/src/extensions/memory/` and the corresponding compiled extension test files before compilation; TypeScript alone would otherwise leave deleted-source artifacts in an incremental checkout. It does not remove user config, external extensions or memory data.

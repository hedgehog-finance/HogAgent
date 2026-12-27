import { randomUUID } from "node:crypto";
import { managedAutomationServers } from "../automation/servers.ts";
import { getAutomationRuntime } from "../automation/runtime.ts";
import type { AutomationInvocation, AutomationObservation } from "../automation/types.ts";
import {
  Client,
  ProtocolError,
  METHOD_NOT_FOUND,
  INVALID_REQUEST,
  INVALID_PARAMS,
  StreamableHTTPClientTransport,
  type ClientCapabilities,
  type Transport,
} from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/client/stdio";
import { createLogger } from "../utils/logger.ts";
import type { AgentToolResult } from "../vendor/agent/types.ts";
import {
  loadEffectiveExternalMcpServers,
  type EffectiveExternalMcpServer,
  type ExternalMcpConfig,
  loadSystemExternalMcpConfig,
  saveSystemExternalMcpConfig,
} from "./config.ts";
import { ExternalMcpCatalogCache, fingerprintExternalMcpServer, fingerprintExternalMcpConnection } from "./catalog-cache.ts";
import { ExternalMcpOperationStore } from "./operation-store.ts";
import {
  ExternalMcpTaskAdapter,
  externalMcpTaskSdkMethod,
  isProjectedExternalMcpTaskResult,
} from "./task-adapter.ts";
import type {
  ExternalMcpCatalog,
  ExternalMcpOperation,
  ExternalMcpProbeResult,
  ExternalMcpPromptCatalogEntry,
  ExternalMcpResourceCatalogEntry,
  ExternalMcpResourceTemplateCatalogEntry,
  ExternalMcpToolCatalogEntry,
} from "./types.ts";

const log = createLogger("external-mcp");
const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CATALOG_TTL_MS = 5 * 60 * 1000;
const DEFAULT_CONNECT_MS = 10_000;
const DEFAULT_CALL_MS = 60_000;
const DEFAULT_TASK_FOREGROUND_MS = 30_000;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_TASK_POLL_MS = 1_000;
const MAX_TASK_POLL_MS = 5_000;

type PassthroughSchema = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "hogagent";
    readonly validate: (value: unknown) => { value: unknown };
  };
};

const PASSTHROUGH_SCHEMA: PassthroughSchema = {
  "~standard": {
    version: 1,
    vendor: "hogagent",
    validate: (value: unknown) => ({ value }),
  },
};

export type ExternalMcpConnectionStatus = "disabled" | "disconnected" | "connecting" | "connected" | "error";

export interface ExternalMcpServerView {
  config: EffectiveExternalMcpServer;
  status: ExternalMcpConnectionStatus;
  error?: string;
  catalog?: ExternalMcpCatalog;
}

export class ExternalMcpClientError extends Error {
  readonly code: "CONFIG" | "CONNECTION" | "PROTOCOL" | "AUTH" | "TIMEOUT" | "FORBIDDEN" | "NOT_FOUND" | "REMOTE";

  constructor(code: ExternalMcpClientError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ExternalMcpClientError";
    this.code = code;
  }
}

interface ClientRuntime {
  config: EffectiveExternalMcpServer;
  client?: Client;
  transport?: Transport;
  connecting?: Promise<Client>;
  status: ExternalMcpConnectionStatus;
  error?: string;
  activeCount: number;
  waiters: Array<() => void>;
  closing: boolean;
  controllerPid?: number;
  connectionId?: string;
}

interface CachedCatalog {
  catalog: ExternalMcpCatalog;
  expiresAt: number;
}

interface InvocationOptions {
  signal?: AbortSignal;
  readOnly?: boolean;
  automationObservation?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** A fresh Cua snapshot invalidates old browser refs. Match an observed semantic
 * target only when it remains unique; coordinates and list positions are not identities. */
export function refreshAutomationReference(previous: unknown, current: unknown, ref: string): string {
  const nodes = (value: unknown): Array<Record<string, unknown>> => {
    const found: Array<Record<string, unknown>> = [];
    const walk = (item: unknown, depth: number) => {
      if (depth > 32) return;
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) { try { walk(JSON.parse(trimmed), depth + 1); } catch { /* plain text */ } }
      } else if (Array.isArray(item)) item.forEach(child => walk(child, depth + 1));
      else if (item && typeof item === "object") {
        const object = item as Record<string, unknown>;
        if (typeof object.ref === "string") found.push(object);
        Object.values(object).forEach(child => walk(child, depth + 1));
      }
    };
    walk(value, 0);
    return found;
  };
  const fresh = nodes(current);
  const old = nodes(previous).find(node => node.ref === ref);
  const identity = (node: Record<string, unknown>) => JSON.stringify(Object.fromEntries(
    ["role", "node", "name", "label", "text", "accessibleName", "ariaLabel", "description", "frame"].filter(key => typeof node[key] === "string" && node[key]).map(key => [key, node[key]])));
  if (!old || identity(old) === "{}") throw new Error("Cua reference cannot be rebound to a fresh observation; snapshot the exact target/tab and select a named element again");
  const matches = fresh.filter(node => identity(node) === identity(old));
  const refs = [...new Set(matches.map(node => String(node.ref)))];
  if (refs.length !== 1) throw new Error("Cua target changed or became ambiguous during observation; select it again");
  return refs[0]!;
}

function uniqueStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value): value is string => typeof value === "string"))];
}

function isAllowed(name: string, allowlist: string[]): boolean {
  return allowlist.includes("*") || allowlist.includes(name);
}

function isResourceAllowed(uri: string, prefixes: string[]): boolean {
  return prefixes.includes("*") || prefixes.some((prefix) => uri.startsWith(prefix));
}

function templateAuthorizationUri(uriTemplate: string): string {
  const brace = uriTemplate.indexOf("{");
  return brace < 0 ? uriTemplate : uriTemplate.slice(0, brace);
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    promise.then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

function normalizeMcpError(error: unknown): ExternalMcpClientError {
  if (error instanceof ExternalMcpClientError) return error;
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes("401") || lower.includes("403") || lower.includes("unauthorized") || lower.includes("forbidden")) {
    return new ExternalMcpClientError("AUTH", "External MCP authentication failed", { cause: error });
  }
  if (lower.includes("timeout") || lower.includes("timed out")) {
    return new ExternalMcpClientError("TIMEOUT", "External MCP request timed out", { cause: error });
  }
  if (lower.includes("protocol") || lower.includes("json-rpc") || lower.includes("schema")) {
    return new ExternalMcpClientError("PROTOCOL", "External MCP protocol error", { cause: error });
  }
  return new ExternalMcpClientError("REMOTE", "External MCP request failed", { cause: error });
}

function isConnectionFailure(error: ExternalMcpClientError): boolean {
  return error.code === "CONNECTION" || error.code === "TIMEOUT";
}

function resolvedTimeouts(server: EffectiveExternalMcpServer) {
  return {
    connectMs: server.timeouts?.connectMs ?? DEFAULT_CONNECT_MS,
    callMs: server.timeouts?.callMs ?? DEFAULT_CALL_MS,
    taskForegroundMs: server.timeouts?.taskForegroundMs ?? DEFAULT_TASK_FOREGROUND_MS,
  };
}

function resolveRequiredEnv(envName: string, purpose: string): string {
  const value = process.env[envName];
  if (value === undefined || value.length === 0) {
    throw new ExternalMcpClientError("CONFIG", `Environment variable ${envName} required for ${purpose} is not set`);
  }
  return value;
}

function projectContentBlock(block: unknown): { content: AgentToolResult<unknown>["content"]; detail: unknown } {
  const record = asRecord(block);
  if (!record) return { content: [{ type: "text", text: "[Unsupported MCP content]" }], detail: block };
  const type = asString(record["type"]);
  if (type === "text") {
    return { content: [{ type: "text", text: asString(record["text"]) ?? "" }], detail: block };
  }
  if (type === "image" && typeof record["data"] === "string" && typeof record["mimeType"] === "string") {
    return {
      content: [{ type: "image", data: record["data"], mimeType: record["mimeType"] }],
      detail: block,
    };
  }
  if (type === "audio") {
    return {
      content: [{ type: "text", text: `[MCP audio content: ${asString(record["mimeType"]) ?? "unknown type"}]` }],
      detail: block,
    };
  }
  if (type === "resource_link") {
    const name = asString(record["name"]) ?? "resource";
    const uri = asString(record["uri"]) ?? "unknown URI";
    return { content: [{ type: "text", text: `[MCP resource: ${name}] ${uri}` }], detail: block };
  }
  if (type === "resource") {
    const resource = asRecord(record["resource"]);
    if (resource && typeof resource["text"] === "string") {
      return { content: [{ type: "text", text: resource["text"] }], detail: block };
    }
    if (
      resource
      && typeof resource["blob"] === "string"
      && typeof resource["mimeType"] === "string"
      && resource["mimeType"].startsWith("image/")
    ) {
      return {
        content: [{ type: "image", data: resource["blob"], mimeType: resource["mimeType"] }],
        detail: block,
      };
    }
    return {
      content: [{ type: "text", text: `[Embedded MCP resource: ${asString(resource?.["uri"]) ?? "unknown URI"}]` }],
      detail: block,
    };
  }
  return { content: [{ type: "text", text: `[Unsupported MCP content type: ${type ?? "unknown"}]` }], detail: block };
}

export function projectExternalMcpResult(value: unknown): AgentToolResult<unknown> {
  const record = asRecord(value);
  if (record?.["isError"] === true) {
    return {
      content: [{ type: "text", text: "External MCP server returned an error" }],
      details: { isError: true },
    };
  }
  const blocks = Array.isArray(record?.["content"])
    ? record["content"] as unknown[]
    : Array.isArray(record?.["contents"])
      ? (record["contents"] as unknown[]).map((resource) => ({ type: "resource", resource }))
      : [];
  const projected = blocks.map(projectContentBlock);
  const content = projected.flatMap((item) => item.content);
  if (content.length === 0 && Array.isArray(record?.["messages"])) {
    for (const message of record["messages"] as unknown[]) {
      const messageRecord = asRecord(message);
      const role = asString(messageRecord?.["role"]) ?? "message";
      const messageContent = projectContentBlock(messageRecord?.["content"]);
      for (const block of messageContent.content) {
        content.push(block.type === "text"
          ? { ...block, text: `[${role}] ${block.text}` }
          : block);
      }
    }
  }
  if (record?.["structuredContent"] !== undefined) {
    content.push({ type: "text", text: `Structured result:\n${JSON.stringify(record["structuredContent"], null, 2)}` });
  }
  if (content.length === 0) {
    content.push({ type: "text", text: "[External MCP result contained no supported content]" });
  }
  return {
    content,
    details: {
      isError: false,
      ...(record?.["structuredContent"] !== undefined
        ? { structuredContent: record["structuredContent"] }
        : {}),
      contentTypes: blocks.map((block) => asString(asRecord(block)?.["type"]) ?? "unknown"),
    },
  };
}

function operationResult(operation: ExternalMcpOperation): AgentToolResult<unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(operation, null, 2) }],
    details: operation,
  };
}

function resultType(value: unknown): string | undefined {
  return asString(asRecord(value)?.["resultType"]);
}

function isTaskResult(value: unknown): boolean {
  const record = asRecord(value);
  return (resultType(value) === "task" || isProjectedExternalMcpTaskResult(value))
    && typeof record?.["taskId"] === "string";
}

function isInputRequired(value: unknown): boolean {
  return resultType(value) === "input_required";
}

function taskStatus(value: unknown): string | undefined {
  return asString(asRecord(value)?.["status"]);
}

function terminalTaskStatus(status: string | undefined): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

export class ExternalMcpClientManager {
  private readonly workspaceDir: string;
  private readonly runtimes = new Map<string, ClientRuntime>();
  private readonly catalogs = new Map<string, CachedCatalog>();
  private readonly catalogCache = new ExternalMcpCatalogCache();
  private readonly operationStore: ExternalMcpOperationStore;
  private configError?: string;
  private catalogChanged?: (serverName: string) => void;
  private readonly getAutomationSessionId: () => string;
  private readonly automationObservations = new Map<string, { raw: unknown; args: Record<string, unknown>; sessionId: string; client?: Client }>();

  constructor(
    workspaceDir: string,
    getSessionId: () => string,
    getSessionTaskDir: () => string,
  ) {
    this.workspaceDir = workspaceDir;
    this.getAutomationSessionId = getSessionId;
    this.operationStore = new ExternalMcpOperationStore(getSessionId, getSessionTaskDir);
  }

  setCatalogChangedHandler(handler: (serverName: string) => void): void {
    this.catalogChanged = handler;
  }

  getManagedProcessIds(): number[] {
    return [...this.runtimes.values()].filter(runtime => runtime.config.managedAutomation && runtime.controllerPid)
      .map(runtime => runtime.controllerPid!);
  }

  async initialize(): Promise<void> {
    await this.reload();
  }

  getSystemConfig(): ExternalMcpConfig {
    return loadSystemExternalMcpConfig();
  }

  async saveSystemConfig(value: unknown): Promise<ExternalMcpConfig> {
    const saved = saveSystemExternalMcpConfig(value);
    await this.reload();
    return saved;
  }

  getConfigError(): string | undefined {
    return this.configError;
  }

  getServer(name: string): EffectiveExternalMcpServer {
    const runtime = this.runtimes.get(name);
    if (!runtime) throw new ExternalMcpClientError("NOT_FOUND", `Unknown external MCP server: ${name}`);
    if (!runtime.config.enabled) throw new ExternalMcpClientError("FORBIDDEN", `External MCP server '${name}' is disabled`);
    return runtime.config;
  }

  getViews(): ExternalMcpServerView[] {
    return [...this.runtimes.values()].map((runtime) => ({
      config: structuredClone(runtime.config),
      status: runtime.config.enabled ? runtime.status : "disabled",
      ...(runtime.error ? { error: runtime.error } : {}),
      ...(this.catalogs.get(runtime.config.name)?.catalog
        ? { catalog: structuredClone(this.catalogs.get(runtime.config.name)!.catalog) }
        : {}),
    }));
  }

  async reload(): Promise<void> {
    let servers: EffectiveExternalMcpServer[];
    try {
      servers = loadEffectiveExternalMcpServers(this.workspaceDir);
      for (const managed of managedAutomationServers(this.getAutomationSessionId())) {
        if (servers.some(server => server.name === managed.name)) throw new Error(`Reserved automation MCP name conflicts with manual configuration: ${managed.name}`);
        servers.push(managed);
      }
      this.configError = undefined;
    } catch (error) {
      this.configError = error instanceof Error ? error.message : String(error);
      getAutomationRuntime()?.updateAvailability?.({
        desktop: { status: "error", reason: this.configError },
        browser: { status: "error", reason: this.configError },
      });
      throw error;
    }
    const nextByName = new Map(servers.map((server) => [server.name, server]));
    const closePromises: Promise<void>[] = [];
    for (const [name, runtime] of this.runtimes) {
      const next = nextByName.get(name);
      if (!next || fingerprintExternalMcpServer(next) !== fingerprintExternalMcpServer(runtime.config)) {
        closePromises.push(this.closeRuntime(runtime));
        this.runtimes.delete(name);
        this.catalogs.delete(name);
      }
    }
    await Promise.allSettled(closePromises);
    for (const server of servers) {
      if (this.runtimes.has(server.name)) continue;
      this.runtimes.set(server.name, {
        config: server,
        status: server.enabled ? "disconnected" : "disabled",
        activeCount: 0,
        waiters: [],
        closing: false,
      });
      const cached = this.catalogCache.get(server);
      if (cached) this.catalogs.set(server.name, { catalog: cached, expiresAt: 0 });
    }
    this.catalogCache.prune(servers);
    this.catalogChanged?.("*");
  }

  getCachedCatalog(serverName: string): ExternalMcpCatalog | undefined {
    const catalog = this.catalogs.get(serverName)?.catalog;
    return catalog ? structuredClone(catalog) : undefined;
  }

  async probe(serverName: string, signal?: AbortSignal): Promise<ExternalMcpProbeResult> {
    const catalog = await this.refreshCatalog(serverName, true, signal);
    return { status: "connected", catalog };
  }

  async refreshCatalog(serverName: string, force = false, signal?: AbortSignal): Promise<ExternalMcpCatalog> {
    const runtime = this.requireRuntime(serverName);
    const cached = this.catalogs.get(serverName);
    if (!force && cached && cached.expiresAt > Date.now()) return structuredClone(cached.catalog);
    const client = await this.connect(runtime, signal);
    const timeout = resolvedTimeouts(runtime.config).callMs;
    try {
      const serverCapabilities = client.getServerCapabilities();
      const supportsTools = serverCapabilities?.tools !== undefined;
      const supportsResources = serverCapabilities?.resources !== undefined;
      const supportsPrompts = serverCapabilities?.prompts !== undefined;
      const requestSignal = combineSignal(signal, timeout);
      const catalogRequest = async <T>(method: string, operation: () => Promise<T>): Promise<T> => {
        try { return await operation(); }
        catch (error) {
          const normalized = normalizeMcpError(error);
          const code = error instanceof ProtocolError ? ` (JSON-RPC ${error.code})` : '';
          // Keep protocol location/code actionable without exposing raw server
          // messages, page content or authentication details to the model.
          throw new ExternalMcpClientError(normalized.code, `External MCP catalog ${serverName}/${method} failed${code}: ${normalized.message}`, { cause: error });
        }
      };
      const [toolResult, resourceResult, templateResult, promptResult] = await this.withPermit(runtime, async () => {
        return Promise.all([
          supportsTools
            ? catalogRequest('tools/list', () => client.listTools(undefined, { cacheMode: force ? "refresh" : "use", timeout, signal: requestSignal }))
            : Promise.resolve({ tools: [] }),
          supportsResources
            ? catalogRequest('resources/list', () => client.listResources(undefined, { cacheMode: force ? "refresh" : "use", timeout, signal: requestSignal }))
            : Promise.resolve({ resources: [] }),
          supportsResources
            ? catalogRequest('resources/templates/list', () => client.listResourceTemplates(undefined, { cacheMode: force ? "refresh" : "use", timeout, signal: requestSignal }).catch(error => {
              // Some resource-capable servers (including Cua 0.38.0) have no template endpoint.
              // Only an explicit unsupported method means an empty optional catalog.
              if (error instanceof ProtocolError && error.code === METHOD_NOT_FOUND) return { resourceTemplates: [] };
              throw error;
            }))
            : Promise.resolve({ resourceTemplates: [] }),
          supportsPrompts
            ? catalogRequest('prompts/list', () => client.listPrompts(undefined, { cacheMode: force ? "refresh" : "use", timeout, signal: requestSignal }))
            : Promise.resolve({ prompts: [] }),
        ]);
      }, requestSignal);
      const discover = asRecord(client.getDiscoverResult());
      const capabilities = asRecord(discover?.["capabilities"]);
      const extensions = Object.keys(asRecord(capabilities?.["extensions"]) ?? {});
      const serverInfoValue = client.getServerVersion();
      const catalog: ExternalMcpCatalog = {
        serverName,
        ...(serverInfoValue ? { serverInfo: { name: serverInfoValue.name, version: serverInfoValue.version } } : {}),
        ...(client.getNegotiatedProtocolVersion() ? { protocolVersion: client.getNegotiatedProtocolVersion() } : {}),
        ...(client.getProtocolEra() ? { protocolEra: client.getProtocolEra() } : {}),
        extensions,
        tools: (toolResult.tools as unknown[]).map((value) => this.mapTool(value)).filter(Boolean) as ExternalMcpToolCatalogEntry[],
        resources: (resourceResult.resources as unknown[]).map((value) => this.mapResource(value)).filter(Boolean) as ExternalMcpResourceCatalogEntry[],
        resourceTemplates: (templateResult.resourceTemplates as unknown[]).map((value) => this.mapResourceTemplate(value)).filter(Boolean) as ExternalMcpResourceTemplateCatalogEntry[],
        prompts: (promptResult.prompts as unknown[]).map((value) => this.mapPrompt(value)).filter(Boolean) as ExternalMcpPromptCatalogEntry[],
        refreshedAt: new Date().toISOString(),
      };
      this.catalogs.set(serverName, { catalog, expiresAt: Date.now() + CATALOG_TTL_MS });
      this.catalogCache.put(runtime.config, catalog);
      this.catalogChanged?.(serverName);
      return structuredClone(catalog);
    } catch (error) {
      throw normalizeMcpError(error);
    }
  }

  async searchCapabilities(params: {
    query?: string;
    server?: string;
    kind?: "tool" | "resource" | "resource_template" | "prompt";
    limit?: number;
  }, signal?: AbortSignal): Promise<unknown[]> {
    const runtimes = params.server ? [this.requireRuntime(params.server)] : [...this.runtimes.values()];
    const query = params.query?.trim().toLowerCase() ?? "";
    const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const results: unknown[] = [];
    for (const runtime of runtimes) {
      if (!runtime.config.enabled) continue;
      const catalog = await this.refreshCatalog(runtime.config.name, false, signal);
      const exposure = runtime.config.exposure;
      const add = (kind: string, name: string, value: unknown) => {
        if (params.kind && params.kind !== kind) return;
        const haystack = JSON.stringify(value).toLowerCase();
        if (query && !haystack.includes(query)) return;
        results.push({ server: runtime.config.name, kind, name, capability: value });
      };
      for (const tool of catalog.tools) if (isAllowed(tool.name, exposure.allowedTools)) add("tool", tool.name, tool);
      for (const resource of catalog.resources) if (isResourceAllowed(resource.uri, exposure.resourceUriPrefixes)) add("resource", resource.uri, resource);
      for (const template of catalog.resourceTemplates) {
        if (isResourceAllowed(templateAuthorizationUri(template.uriTemplate), exposure.resourceUriPrefixes)) {
          add("resource_template", template.uriTemplate, template);
        }
      }
      for (const prompt of catalog.prompts) if (isAllowed(prompt.name, exposure.allowedPrompts)) add("prompt", prompt.name, prompt);
      if (results.length >= limit) break;
    }
    return results.slice(0, limit);
  }

  async getCapability(serverName: string, kind: string, name: string, signal?: AbortSignal): Promise<unknown> {
    const runtime = this.requireRuntime(serverName);
    const catalog = await this.refreshCatalog(serverName, false, signal);
    if (kind === "tool") {
      this.assertToolAllowed(runtime.config, name);
      return catalog.tools.find((entry) => entry.name === name)
        ?? this.notFound(kind, serverName, name);
    }
    if (kind === "prompt") {
      this.assertPromptAllowed(runtime.config, name);
      return catalog.prompts.find((entry) => entry.name === name)
        ?? this.notFound(kind, serverName, name);
    }
    if (kind === "resource") {
      this.assertResourceAllowed(runtime.config, name);
      return catalog.resources.find((entry) => entry.uri === name)
        ?? this.notFound(kind, serverName, name);
    }
    if (kind === "resource_template") {
      this.assertResourceAllowed(runtime.config, templateAuthorizationUri(name));
      return catalog.resourceTemplates.find((entry) => entry.uriTemplate === name)
        ?? this.notFound(kind, serverName, name);
    }
    throw new ExternalMcpClientError("CONFIG", `Unknown MCP capability kind: ${kind}`);
  }

  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>> {
    const runtime = this.requireRuntime(serverName);
    this.assertToolAllowed(runtime.config, toolName);
    const result = await this.request(runtime, "tools/call", { name: toolName, arguments: args }, { signal });
    return this.handleInvocationResult(runtime, "tools/call", { name: toolName, arguments: args }, result, signal);
  }

  async listResources(serverName?: string, signal?: AbortSignal): Promise<unknown[]> {
    const runtimes = serverName ? [this.requireRuntime(serverName)] : [...this.runtimes.values()];
    const resources: unknown[] = [];
    for (const runtime of runtimes) {
      if (!runtime.config.enabled) continue;
      const catalog = await this.refreshCatalog(runtime.config.name, false, signal);
      for (const resource of catalog.resources) {
        if (isResourceAllowed(resource.uri, runtime.config.exposure.resourceUriPrefixes)) {
          resources.push({ server: runtime.config.name, ...resource });
        }
      }
      for (const template of catalog.resourceTemplates) {
        if (isResourceAllowed(templateAuthorizationUri(template.uriTemplate), runtime.config.exposure.resourceUriPrefixes)) {
          resources.push({ server: runtime.config.name, ...template });
        }
      }
    }
    return resources;
  }

  async readResource(serverName: string, uri: string, signal?: AbortSignal): Promise<AgentToolResult<unknown>> {
    const runtime = this.requireRuntime(serverName);
    this.assertResourceAllowed(runtime.config, uri);
    const params = { uri };
    const result = await this.request(runtime, "resources/read", params, { signal, readOnly: true });
    return this.handleInvocationResult(runtime, "resources/read", params, result, signal);
  }

  async listPrompts(serverName?: string, signal?: AbortSignal): Promise<unknown[]> {
    const runtimes = serverName ? [this.requireRuntime(serverName)] : [...this.runtimes.values()];
    const prompts: unknown[] = [];
    for (const runtime of runtimes) {
      if (!runtime.config.enabled) continue;
      const catalog = await this.refreshCatalog(runtime.config.name, false, signal);
      for (const prompt of catalog.prompts) {
        if (isAllowed(prompt.name, runtime.config.exposure.allowedPrompts)) {
          prompts.push({ server: runtime.config.name, ...prompt });
        }
      }
    }
    return prompts;
  }

  async getPrompt(
    serverName: string,
    promptName: string,
    args: Record<string, string> | undefined,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>> {
    const runtime = this.requireRuntime(serverName);
    this.assertPromptAllowed(runtime.config, promptName);
    const params = { name: promptName, ...(args ? { arguments: args } : {}) };
    const result = await this.request(runtime, "prompts/get", params, { signal, readOnly: true });
    return this.handleInvocationResult(runtime, "prompts/get", params, result, signal);
  }

  async getOperation(operationId: string, signal?: AbortSignal): Promise<AgentToolResult<unknown>> {
    const operation = this.requireOperation(operationId);
    if (operation.kind !== "task" || operation.status !== "working") return operationResult(operation);
    const runtime = this.requireOperationRuntime(operation);
    const updated = await this.pollTaskOnce(runtime, operation, signal);
    return updated.status === "completed" && updated.result !== undefined
      ? projectExternalMcpResult(updated.result)
      : operationResult(updated);
  }

  async respondOperation(
    operationId: string,
    responses: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>> {
    const operation = this.requireOperation(operationId);
    if (operation.status !== "input_required") {
      throw new ExternalMcpClientError("FORBIDDEN", `MCP operation '${operationId}' is not waiting for input`);
    }
    const runtime = this.requireOperationRuntime(operation);
    if (runtime.config.managedAutomation) {
      throw new ExternalMcpClientError("FORBIDDEN", "Managed computer actions cannot resume opaque asynchronous tasks or input requests; inspect the current state and use observable single steps");
    }
    // A suspended operation can outlive a settings change. Recheck its original
    // capability before replaying the call or supplying new Task input.
    if (operation.method === "tools/call") {
      this.assertToolAllowed(runtime.config, asString(operation.params["name"]) ?? "");
    } else if (operation.method === "prompts/get") {
      this.assertPromptAllowed(runtime.config, asString(operation.params["name"]) ?? "");
    } else if (operation.method === "resources/read") {
      this.assertResourceAllowed(runtime.config, asString(operation.params["uri"]) ?? "");
    }
    if (operation.kind === "task") {
      await this.request(runtime, "tasks/update", {
        taskId: operation.remoteTaskId,
        inputResponses: responses,
      }, { signal });
      const working = this.operationStore.update(operationId, {
        status: "working",
        inputRequests: undefined,
      });
      return this.waitForTask(runtime, working, signal);
    }
    const params = {
      ...operation.params,
      inputResponses: responses,
      ...(operation.requestState ? { requestState: operation.requestState } : {}),
    };
    const result = await this.request(runtime, operation.method, params, {
      signal,
      readOnly: operation.method !== "tools/call",
    });
    const handled = await this.handleInvocationResult(runtime, operation.method, operation.params, result, signal, operationId);
    return handled;
  }

  async cancelOperation(operationId: string, signal?: AbortSignal): Promise<AgentToolResult<unknown>> {
    const operation = this.requireOperation(operationId);
    if (terminalTaskStatus(operation.status)) return operationResult(operation);
    const runtime = this.requireOperationRuntime(operation);
    // Publish local cancellation before contacting the remote server so two
    // concurrent abort paths cannot send duplicate Task cancellation calls.
    const cancelled = this.operationStore.update(operationId, { status: "cancelled" });
    if (operation.kind === "task" && operation.remoteTaskId) {
      try {
        await this.request(runtime, "tasks/cancel", { taskId: operation.remoteTaskId }, { signal });
      } catch (error) {
        log.warn("External MCP task cancellation was not acknowledged", {
          server: operation.serverName,
          operationId,
          error: normalizeMcpError(error).message,
        });
      }
    }
    return operationResult(cancelled);
  }

  async cancelActiveOperations(): Promise<void> {
    await Promise.allSettled(this.operationStore.listActive().map((operation) =>
      this.cancelOperation(operation.operationId)));
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.runtimes.values()].map((runtime) => this.closeRuntime(runtime)));
  }

  private requireRuntime(name: string): ClientRuntime {
    if (this.configError) throw new ExternalMcpClientError("CONFIG", this.configError);
    const runtime = this.runtimes.get(name);
    if (!runtime) throw new ExternalMcpClientError("NOT_FOUND", `Unknown external MCP server: ${name}`);
    if (!runtime.config.enabled) throw new ExternalMcpClientError("FORBIDDEN", `External MCP server '${name}' is disabled`);
    return runtime;
  }

  private requireOperationRuntime(operation: ExternalMcpOperation): ClientRuntime {
    const runtime = this.requireRuntime(operation.serverName);
    if (operation.connectionFingerprint !== fingerprintExternalMcpConnection(runtime.config)) {
      throw new ExternalMcpClientError("FORBIDDEN",
        "MCP operation connection configuration changed or is unverified; start a new operation");
    }
    return runtime;
  }

  private requireOperation(operationId: string): ExternalMcpOperation {
    const operation = this.operationStore.get(operationId);
    if (!operation) throw new ExternalMcpClientError("NOT_FOUND", `Unknown MCP operation: ${operationId}`);
    return operation;
  }

  private async connect(runtime: ClientRuntime, signal?: AbortSignal): Promise<Client> {
    signal?.throwIfAborted();
    if (runtime.client && runtime.status === "connected") return runtime.client;
    if (!runtime.connecting) {
      runtime.status = "connecting";
      runtime.error = undefined;
      runtime.connecting = this.openConnection(runtime).finally(() => {
        runtime.connecting = undefined;
      });
    }
    // One caller aborting must not tear down a shared connection attempt used
    // by other concurrent calls. It only stops that caller's wait.
    return awaitWithSignal(runtime.connecting, signal);
  }

  private async openConnection(runtime: ClientRuntime): Promise<Client> {
    const server = runtime.config;
    const timeout = resolvedTimeouts(server).connectMs;
    let transport: Transport | undefined;
    const clientCapabilities: ClientCapabilities = {
      elicitation: { form: {}, url: {} },
      extensions: { [TASKS_EXTENSION]: {} },
    };
    const client = new Client(
      { name: "hogagent-external-mcp-client", version: "1.0.0" },
      {
        capabilities: clientCapabilities,
        versionNegotiation: { mode: "auto", probe: { timeoutMs: timeout, maxRetries: 0 } },
        inputRequired: { autoFulfill: false, maxRounds: 10 },
        defaultCacheTtlMs: CATALOG_TTL_MS,
        listChanged: {
          tools: { onChanged: () => void this.refreshCatalog(server.name, true).catch(() => undefined) },
          resources: { onChanged: () => void this.refreshCatalog(server.name, true).catch(() => undefined) },
          prompts: { onChanged: () => void this.refreshCatalog(server.name, true).catch(() => undefined) },
        },
      },
    );
    client.setRequestHandler("elicitation/create", async () => ({ action: "decline" }));
    try {
      if (server.transport.type === "http") {
        const headers: Record<string, string> = {};
        for (const [header, envName] of Object.entries(server.transport.headersFromEnv ?? {})) {
          headers[header] = resolveRequiredEnv(envName, `${server.name} header ${header}`);
        }
        const bearerTokenEnv = server.transport.bearerTokenEnv;
        transport = new StreamableHTTPClientTransport(new URL(server.transport.url), {
          ...(bearerTokenEnv ? {
            authProvider: { token: async () => resolveRequiredEnv(bearerTokenEnv, `${server.name} bearer token`) },
          } : {}),
          ...(Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
          onInsufficientScope: "throw",
        });
      } else {
        const env = getDefaultEnvironment();
        if (server.managedAutomation) Object.assign(env, server.managedEnvironment);
        for (const [targetName, hostName] of Object.entries(server.transport.envFromHost ?? {})) {
          env[targetName] = resolveRequiredEnv(hostName, `${server.name} stdio environment`);
        }
        const stdioTransport = new StdioClientTransport({
          command: server.transport.command,
          args: server.transport.args,
          cwd: server.transport.cwd,
          env,
          stderr: "pipe",
        });
        // Always drain child stderr but never copy arbitrary server output into
        // HogAgent logs, where arguments or credentials could be exposed.
        stdioTransport.stderr?.on("data", () => undefined);
        transport = stdioTransport;
        // PID becomes available after the transport starts, below.
      }
      const adaptedTransport = new ExternalMcpTaskAdapter(transport);
      runtime.transport = adaptedTransport;
      await client.connect(adaptedTransport, { timeout, signal: AbortSignal.timeout(timeout) });
      if (server.managedAutomation && transport instanceof StdioClientTransport && transport.pid) runtime.controllerPid = transport.pid;
      runtime.client = client;
      runtime.connectionId = randomUUID();
      runtime.status = "connected";
      // Observe Client lifecycle without replacing the SDK's transport handlers;
      // they settle in-flight requests and clear their timers on disconnect.
      client.onclose = () => {
        if (runtime.closing) return;
        this.automationObservations.delete(server.name);
        runtime.client = undefined;
        runtime.transport = undefined;
        runtime.status = "disconnected";
        runtime.controllerPid = undefined;
      };
      client.onerror = (error) => {
        runtime.error = normalizeMcpError(error).message;
      };
      return client;
    } catch (error) {
      try { await transport?.close(); } catch { /* best effort */ }
      runtime.client = undefined;
      runtime.transport = undefined;
      runtime.status = "error";
      const normalized = normalizeMcpError(error);
      runtime.error = normalized.message;
      throw normalized.code === "REMOTE"
        ? new ExternalMcpClientError("CONNECTION", normalized.message, { cause: error })
        : normalized;
    }
  }

  private async closeRuntime(runtime: ClientRuntime): Promise<void> {
    runtime.closing = true;
    while (runtime.waiters.length > 0) runtime.waiters.shift()?.();
    const drainDeadline = Date.now() + Math.min(resolvedTimeouts(runtime.config).callMs, 30_000);
    while (runtime.activeCount > 0 && Date.now() < drainDeadline) await wait(25);
    try {
      if (runtime.client) await runtime.client.close();
      else await runtime.transport?.close();
    } finally {
      this.automationObservations.delete(runtime.config.name);
      runtime.client = undefined;
      runtime.transport = undefined;
      runtime.status = runtime.config.enabled ? "disconnected" : "disabled";
      runtime.controllerPid = undefined;
      runtime.closing = false;
    }
  }

  private async waitForPermit(runtime: ClientRuntime, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const index = runtime.waiters.indexOf(wake);
        if (index >= 0) runtime.waiters.splice(index, 1);
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      runtime.waiters.push(wake);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async withPermit<T>(
    runtime: ClientRuntime,
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const limit = runtime.config.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
    while (runtime.activeCount >= limit) {
      await this.waitForPermit(runtime, signal);
      if (runtime.closing) {
        throw new ExternalMcpClientError("CONNECTION", `External MCP server '${runtime.config.name}' is reloading`);
      }
    }
    if (runtime.closing) throw new ExternalMcpClientError("CONNECTION", `External MCP server '${runtime.config.name}' is reloading`);
    runtime.activeCount++;
    try {
      return await operation();
    } finally {
      runtime.activeCount--;
      runtime.waiters.shift()?.();
    }
  }

  private async request(
    runtime: ClientRuntime,
    method: string,
    params: Record<string, unknown>,
    options: InvocationOptions,
  ): Promise<unknown> {
    const sessionId = this.getAutomationSessionId();
    const automation = runtime.config.managedAutomation ? getAutomationRuntime() : undefined;
    if (runtime.config.managedAutomation && !automation && method === "tools/call" && !options.automationObservation) throw new ExternalMcpClientError("FORBIDDEN", "Automation runtime is not ready");
    if (runtime.config.managedAutomation && method === "tasks/update") throw new ExternalMcpClientError("FORBIDDEN", "Managed computer actions cannot resume opaque asynchronous tasks; use observable single steps");
    const ticket = automation && method === "tools/call" && !options.automationObservation
      ? await automation.beforeInvocation({ serverName: runtime.config.name, toolName: String(params.name ?? ""), args: asRecord(params.arguments) ?? {}, signal: options.signal }) : undefined;
    let nativeSettled = false;
    const invocationSignal = ticket?.signal
      ? options.signal ? AbortSignal.any([options.signal, ticket.signal]) : ticket.signal
      : options.signal;
    const invoke = async () => {
      invocationSignal?.throwIfAborted();
      const client = await this.connect(runtime, invocationSignal);
      if (runtime.config.managedAutomation && method === "tools/call" && !options.automationObservation) {
        // Unknown/retired tool names must fail before dispatch can retain a desktop lease.
        await this.getCapability(runtime.config.name, "tool", String(params.name ?? ""), invocationSignal);
      }
      const timeout = resolvedTimeouts(runtime.config).callMs;
      const requestSignal = combineSignal(invocationSignal, timeout);
      const request = client.request.bind(client) as unknown as (
        request: { method: string; params: Record<string, unknown> },
        schema: PassthroughSchema,
        requestOptions: Record<string, unknown>,
      ) => Promise<unknown>;
      return this.withPermit(runtime, () => {
        requestSignal.throwIfAborted();
        if (ticket?.connectionId && ticket.connectionId !== runtime.connectionId) throw new ExternalMcpClientError("FORBIDDEN", "Automation connection changed after observation; observe again before acting");
        const send = () => request(
          { method: externalMcpTaskSdkMethod(method), params },
          PASSTHROUGH_SCHEMA,
          {
            timeout,
            maxTotalTimeout: timeout,
            signal: requestSignal,
            allowInputRequired: true,
          },
        ).catch(error => {
          // Explicit request rejection proves this call cannot still execute.
          // Timeouts, disconnects and other server errors do not; neither error
          // text nor the enclosing Run finishing is evidence of settlement.
          if (error instanceof ProtocolError && [METHOD_NOT_FOUND, INVALID_REQUEST, INVALID_PARAMS].includes(error.code)) nativeSettled = true;
          throw error;
        });
        return ticket ? automation!.dispatchInvocation(ticket, send, requestSignal) : send();
      }, requestSignal);
    };
    try {
      const result = await invoke();
      nativeSettled = !isTaskResult(result) && !isInputRequired(result);
      if (runtime.config.managedAutomation && method === "tools/call" && ["get_browser_state", "get_window_state", "get_desktop_state", "browser_snapshot"].includes(String(params.name))) {
        this.automationObservations.set(runtime.config.name, { raw: result, args: { ...asRecord(params.arguments) }, sessionId, client: runtime.client });
      }
      if (ticket) {
        if (isTaskResult(result) || isInputRequired(result) || !ticket.readOnly && asRecord(result)?.isError === true) {
          const remoteTaskId = asString(asRecord(result)?.taskId);
          if (remoteTaskId) await this.request(runtime, "tasks/cancel", { taskId: remoteTaskId }, {}).catch(() => undefined);
          throw new ExternalMcpClientError("FORBIDDEN", "Computer action did not return a verifiable synchronous result; inspect the current state before continuing");
        }
        try {
          await automation!.afterInvocation(ticket, result);
        } catch (error) {
          if (ticket.readOnly) throw error;
          throw new ExternalMcpClientError("FORBIDDEN", `原生调用已返回，但后续观察或结果记录失败；动作 ${ticket.actionId} 结果待核验，不能重放。请只读核验原窗口或标签页后根据实际结果决定下一步；Cua 窗口关闭时可用原 pid/window_id/session 查询 get_window_state，结合完整窗口枚举核验`);
        }
        if (ticket.readOnly && asRecord(result)?.isError === true) {
          // Preserve the existing remote-error redaction boundary while making
          // it clear this is a failed read, not evidence a prior write failed.
          throw new ExternalMcpClientError("FORBIDDEN", "本次只读查询失败，目标可能已关闭或不可访问；这不代表此前动作未执行。如有待核验动作，请只读核验原窗口或标签页后根据实际结果决定下一步；Cua 窗口关闭时可辅助枚举原 PID 的所有窗口，不能重放动作");
        }
      }
      return result;
    } catch (error) {
      if (ticket) await automation!.failInvocation(ticket, error, { settled: nativeSettled });
      const normalized = normalizeMcpError(error);
      if (!options.readOnly || !isConnectionFailure(normalized)) throw normalized;
      await this.closeRuntime(runtime);
      return invoke();
    }
  }

  /** Guard-owned fresh observation. The caller cannot use this as an arbitrary MCP bypass. */
  async observeAutomation(invocation: AutomationInvocation, signal: AbortSignal): Promise<AutomationObservation> {
    const runtime = this.requireRuntime(invocation.serverName);
    if (!runtime.config.managedAutomation) throw new Error("Only managed automation can observe through this path");
    const args = invocation.args;
    const previous = this.automationObservations.get(runtime.config.name);
    let name: string;
    let parameters: Record<string, unknown>;
    if (runtime.config.name === "hogagent-playwright") { name = "browser_snapshot"; parameters = {}; }
    else if (args.target_id && args.tab_id) { name = "get_browser_state"; parameters = { target_id: args.target_id, tab_id: args.tab_id, session: args.session, snapshot_format: previous?.args.snapshot_format === "semantic_v2" ? "semantic_v2" : "dom_refs_v1" }; }
    else if (args.pid && args.window_id) { name = "get_window_state"; parameters = { pid: args.pid, window_id: args.window_id, include_screenshot: true, session: args.session }; }
    else { name = "get_desktop_state"; parameters = { session: args.session }; }
    const targetIdentity = () => JSON.stringify({ server: runtime.config.name, session: this.getAutomationSessionId(), driverSession: args.session, pid: args.pid, window: args.window_id, target: args.target_id, tab: args.tab_id });
    const observedTarget = targetIdentity();
    const raw = await this.request(runtime, "tools/call", { name, arguments: parameters }, { signal, readOnly: true, automationObservation: true });
    if (targetIdentity() !== observedTarget) throw new ExternalMcpClientError('FORBIDDEN', 'Automation observation target or session changed while waiting; observe again');
    if (isTaskResult(raw) || isInputRequired(raw)) throw new ExternalMcpClientError("FORBIDDEN", "Automation observation must return a synchronous result; asynchronous or input-required responses cannot authorize actions");
    if (asRecord(raw)?.isError === true || asRecord(asRecord(raw)?.structuredContent)?.status === "refused") {
      // A close/quit can succeed and remove the very window we must observe.
      // Only a host recovery request may use absence as evidence; it must
      // never become a successful preflight or proof of a payment outcome.
      if (invocation.allowMissingTarget && runtime.config.name === 'hogagent-cua' && name === 'get_window_state') {
        const listing = await this.request(runtime, 'tools/call', { name: 'list_windows', arguments: { pid: args.pid, session: args.session, on_screen_only: false } }, { signal, readOnly: true, automationObservation: true });
        if (targetIdentity() !== observedTarget) throw new ExternalMcpClientError('FORBIDDEN', 'Automation observation target or session changed while waiting; observe again');
        const state = asRecord(asRecord(listing)?.structuredContent);
        const windows = state?.windows;
        if (!isTaskResult(listing) && !isInputRequired(listing) && asRecord(listing)?.isError !== true && state?.status !== 'refused'
          && Array.isArray(windows) && windows.every(item => Number.isInteger(asRecord(item)?.pid) && item.pid === args.pid && Number.isInteger(asRecord(item)?.window_id))
          && !windows.some(item => item.pid === args.pid && item.window_id === args.window_id)) {
          const projected = projectExternalMcpResult(listing);
          return { connectionId: runtime.connectionId, target: observedTarget, targetMissing: true,
            text: `原目标窗口已不在同一 PID 的完整窗口枚举中；这仅是目标缺失证据，不能单独证明动作或交易成功。\n${projected.content.filter(block => block.type === 'text').map(block => block.text).join('\n')}` };
        }
      }
      throw new ExternalMcpClientError("FORBIDDEN", "Driver refused the current observation; restore permissions or target access before continuing");
    }
    const content = asRecord(raw)?.content;
    const hasContent = Array.isArray(content) && content.some(block => {
      const item = asRecord(block);
      return item?.type === 'text' && typeof item.text === 'string' && item.text.trim().length > 0
        || item?.type === 'image' && typeof item.data === 'string' && item.data.length > 0;
    });
    if (!hasContent && !Object.keys(asRecord(asRecord(raw)?.structuredContent) ?? {}).length) {
      throw new ExternalMcpClientError("FORBIDDEN", "Automation observation contained no usable text, image or structured state");
    }
    if (invocation.refreshReferences !== false && runtime.config.name === "hogagent-cua" && typeof args.ref === "string") {
      if (!previous || !runtime.client || previous.client !== runtime.client || previous.sessionId !== this.getAutomationSessionId()
        || previous.args.session !== args.session || previous.args.target_id !== args.target_id || previous.args.tab_id !== args.tab_id || !args.target_id || !args.tab_id) {
        throw new Error("Snapshot this exact Cua browser target/tab in the same connection and session before acting; references cannot cross targets");
      }
      args.ref = refreshAutomationReference(previous.raw, raw, args.ref);
    }
    const projected = projectExternalMcpResult(raw);
    // A host/business session is not a window or tab identity. The pinned
    // Playwright snapshot exposes indices/URLs, not a stable tab identifier;
    // global Cua snapshots likewise cannot bind a payment to one target.
    const explicitTarget = runtime.config.name === 'hogagent-cua'
      && (name === 'get_browser_state' || name === 'get_window_state');
    return {
      connectionId: runtime.connectionId,
      text: projected.content.filter(block => block.type === "text").map(block => block.text).join("\n"),
      images: projected.content.filter(block => block.type === "image"),
      target: explicitTarget ? observedTarget : undefined,
    };
  }

  private async handleInvocationResult(
    runtime: ClientRuntime,
    method: ExternalMcpOperation["method"],
    params: Record<string, unknown>,
    result: unknown,
    signal?: AbortSignal,
    existingOperationId?: string,
  ): Promise<AgentToolResult<unknown>> {
    if (isTaskResult(result)) {
      const record = asRecord(result)!;
      if (!this.serverSupportsTasksExtension(runtime)) {
        const remoteTaskId = asString(record["taskId"]);
        if (remoteTaskId) {
          await this.request(runtime, "tasks/cancel", { taskId: remoteTaskId }, { signal }).catch(() => undefined);
        }
        throw new ExternalMcpClientError(
          "PROTOCOL",
          `External MCP server '${runtime.config.name}' returned a Task without declaring ${TASKS_EXTENSION}`,
        );
      }
      const operation = existingOperationId
        ? this.operationStore.update(existingOperationId, {
            kind: "task",
            status: "working",
            remoteTaskId: asString(record["taskId"]),
            pollIntervalMs: Number(record["pollIntervalMs"]) || DEFAULT_TASK_POLL_MS,
            inputRequests: undefined,
            requestState: undefined,
          })
        : this.operationStore.create({
            operationId: randomUUID(),
            serverName: runtime.config.name,
            connectionFingerprint: fingerprintExternalMcpConnection(runtime.config),
            kind: "task",
            status: "working",
            method,
            params,
            remoteTaskId: asString(record["taskId"]),
            pollIntervalMs: Number(record["pollIntervalMs"]) || DEFAULT_TASK_POLL_MS,
          });
      return this.waitForTask(runtime, operation, signal);
    }
    if (isInputRequired(result)) {
      const record = asRecord(result)!;
      const patch = {
        kind: "input_required" as const,
        status: "input_required" as const,
        requestState: asString(record["requestState"]),
        inputRequests: asRecord(record["inputRequests"]) ?? {},
        result: undefined,
      };
      const operation = existingOperationId
        ? this.operationStore.update(existingOperationId, patch)
        : this.operationStore.create({
            operationId: randomUUID(),
            serverName: runtime.config.name,
            connectionFingerprint: fingerprintExternalMcpConnection(runtime.config),
            method,
            params,
            ...patch,
          });
      return operationResult(operation);
    }
    if (existingOperationId) {
      const completed = this.operationStore.update(existingOperationId, {
        status: "completed",
        result,
        inputRequests: undefined,
      });
      if (completed.status !== "completed") return operationResult(completed);
    }
    return projectExternalMcpResult(result);
  }

  private async waitForTask(
    runtime: ClientRuntime,
    operation: ExternalMcpOperation,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>> {
    const foregroundMs = resolvedTimeouts(runtime.config).taskForegroundMs;
    const deadline = Date.now() + foregroundMs;
    let current = operation;
    try {
      while (foregroundMs > 0 && Date.now() < deadline && current.status === "working") {
        const interval = Math.min(
          Math.max(current.pollIntervalMs ?? DEFAULT_TASK_POLL_MS, 250),
          MAX_TASK_POLL_MS,
          Math.max(deadline - Date.now(), 0),
        );
        if (interval > 0) await wait(interval, signal);
        current = await this.pollTaskOnce(runtime, current, signal);
      }
    } catch (error) {
      if (signal?.aborted) {
        await this.cancelOperation(current.operationId).catch(() => undefined);
      }
      throw error;
    }
    return current.status === "completed" && current.result !== undefined
      ? projectExternalMcpResult(current.result)
      : operationResult(current);
  }

  private async pollTaskOnce(
    runtime: ClientRuntime,
    operation: ExternalMcpOperation,
    signal?: AbortSignal,
  ): Promise<ExternalMcpOperation> {
    if (!operation.remoteTaskId) {
      return this.operationStore.update(operation.operationId, {
        status: "failed",
        error: "Remote task id is missing",
      });
    }
    const result = await this.request(runtime, "tasks/get", { taskId: operation.remoteTaskId }, { signal, readOnly: true });
    const record = asRecord(result) ?? {};
    const status = taskStatus(result);
    if (status === "input_required") {
      return this.operationStore.update(operation.operationId, {
        status: "input_required",
        inputRequests: asRecord(record["inputRequests"]) ?? {},
        error: undefined,
      });
    }
    if (status === "completed") {
      return this.operationStore.update(operation.operationId, {
        status: "completed",
        result: record["result"] ?? result,
        inputRequests: undefined,
      });
    }
    if (status === "cancelled") {
      return this.operationStore.update(operation.operationId, { status: "cancelled", result });
    }
    if (status === "failed") {
      return this.operationStore.update(operation.operationId, {
        status: "failed",
        error: "External MCP task failed",
        result: undefined,
      });
    }
    if (status !== "working") {
      return this.operationStore.update(operation.operationId, {
        status: "failed",
        error: "External MCP task returned an invalid status",
        result: undefined,
      });
    }
    return this.operationStore.update(operation.operationId, {
      status: "working",
      pollIntervalMs: Number(record["pollIntervalMs"]) || operation.pollIntervalMs,
    });
  }

  private mapTool(value: unknown): ExternalMcpToolCatalogEntry | undefined {
    const record = asRecord(value);
    const name = asString(record?.["name"]);
    const inputSchema = asRecord(record?.["inputSchema"]);
    if (!name || !inputSchema) return undefined;
    return {
      name,
      ...(asString(record?.["title"]) ? { title: asString(record?.["title"]) } : {}),
      ...(asString(record?.["description"]) ? { description: asString(record?.["description"]) } : {}),
      inputSchema,
      ...(asRecord(record?.["outputSchema"]) ? { outputSchema: asRecord(record?.["outputSchema"]) } : {}),
      ...(asRecord(record?.["annotations"]) ? { annotations: asRecord(record?.["annotations"]) } : {}),
      ...(asRecord(record?.["execution"]) ? { execution: asRecord(record?.["execution"]) } : {}),
    };
  }

  private mapResource(value: unknown): ExternalMcpResourceCatalogEntry | undefined {
    const record = asRecord(value);
    const uri = asString(record?.["uri"]);
    const name = asString(record?.["name"]);
    if (!uri || !name) return undefined;
    return {
      uri,
      name,
      ...(asString(record?.["title"]) ? { title: asString(record?.["title"]) } : {}),
      ...(asString(record?.["description"]) ? { description: asString(record?.["description"]) } : {}),
      ...(asString(record?.["mimeType"]) ? { mimeType: asString(record?.["mimeType"]) } : {}),
    };
  }

  private mapResourceTemplate(value: unknown): ExternalMcpResourceTemplateCatalogEntry | undefined {
    const record = asRecord(value);
    const uriTemplate = asString(record?.["uriTemplate"]);
    const name = asString(record?.["name"]);
    if (!uriTemplate || !name) return undefined;
    return {
      uriTemplate,
      name,
      ...(asString(record?.["title"]) ? { title: asString(record?.["title"]) } : {}),
      ...(asString(record?.["description"]) ? { description: asString(record?.["description"]) } : {}),
      ...(asString(record?.["mimeType"]) ? { mimeType: asString(record?.["mimeType"]) } : {}),
    };
  }

  private mapPrompt(value: unknown): ExternalMcpPromptCatalogEntry | undefined {
    const record = asRecord(value);
    const name = asString(record?.["name"]);
    if (!name) return undefined;
    const args = Array.isArray(record?.["arguments"])
      ? (record!["arguments"] as unknown[]).flatMap((argument) => {
          const item = asRecord(argument);
          const argumentName = asString(item?.["name"]);
          return argumentName ? [{
            name: argumentName,
            ...(asString(item?.["description"]) ? { description: asString(item?.["description"]) } : {}),
            ...(typeof item?.["required"] === "boolean" ? { required: item["required"] } : {}),
          }] : [];
        })
      : undefined;
    return {
      name,
      ...(asString(record?.["title"]) ? { title: asString(record?.["title"]) } : {}),
      ...(asString(record?.["description"]) ? { description: asString(record?.["description"]) } : {}),
      ...(args ? { arguments: args } : {}),
    };
  }

  private assertToolAllowed(server: EffectiveExternalMcpServer, name: string): void {
    if (!isAllowed(name, server.exposure.allowedTools)) {
      throw new ExternalMcpClientError("FORBIDDEN", `Tool '${name}' is not allowed for external MCP server '${server.name}'`);
    }
  }

  private serverSupportsTasksExtension(runtime: ClientRuntime): boolean {
    const cached = this.catalogs.get(runtime.config.name)?.catalog;
    if (cached?.extensions.includes(TASKS_EXTENSION)) return true;
    const discover = asRecord(runtime.client?.getDiscoverResult());
    const capabilities = asRecord(discover?.["capabilities"]);
    return Object.hasOwn(asRecord(capabilities?.["extensions"]) ?? {}, TASKS_EXTENSION);
  }

  private assertPromptAllowed(server: EffectiveExternalMcpServer, name: string): void {
    if (!isAllowed(name, server.exposure.allowedPrompts)) {
      throw new ExternalMcpClientError("FORBIDDEN", `Prompt '${name}' is not allowed for external MCP server '${server.name}'`);
    }
  }

  private assertResourceAllowed(server: EffectiveExternalMcpServer, uri: string): void {
    if (!isResourceAllowed(uri, server.exposure.resourceUriPrefixes)) {
      throw new ExternalMcpClientError("FORBIDDEN", `Resource URI is not allowed for external MCP server '${server.name}'`);
    }
  }

  private notFound(kind: string, server: string, name: string): never {
    throw new ExternalMcpClientError("NOT_FOUND", `${kind} '${name}' was not found on external MCP server '${server}'`);
  }
}

export function allowedDirectToolNames(server: EffectiveExternalMcpServer): string[] {
  return uniqueStrings(server.exposure.directTools)
    .filter((name) => isAllowed(name, server.exposure.allowedTools));
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExternalMcpClientManager } from "../../src/mcp/client-manager.ts";
import { saveSystemExternalMcpConfig } from "../../src/mcp/config.ts";

const guard = vi.hoisted(() => ({ beforeInvocation: vi.fn(), dispatchInvocation: vi.fn(), afterInvocation: vi.fn(), failInvocation: vi.fn() }));
vi.mock("../../src/automation/runtime.ts", () => ({ getAutomationRuntime: () => guard }));
vi.mock("../../src/automation/servers.ts", () => ({ managedAutomationServers: () => [{
  name: "hogagent-cua", source: "system", enabled: true, managedAutomation: true,
  transport: { type: "stdio", command: process.execPath, args: [join(process.cwd(), "test/fixtures/mcp-modern-stdio-server.mjs")] },
  exposure: { allowedTools: ["interactive", "long_task", "get_browser_state", "get_window_state", "list_windows", "disconnect", "screenshot", "reject_action", "hang_action"], directTools: [], resourceUriPrefixes: [], allowedPrompts: [] },
  timeouts: { connectMs: 3000, callMs: 3000, taskForegroundMs: 0 }, maxConcurrency: 1,
}, {
  name: 'hogagent-playwright', source: 'system', enabled: true, managedAutomation: true,
  transport: { type: 'stdio', command: process.execPath, args: [join(process.cwd(), 'test/fixtures/mcp-modern-stdio-server.mjs')] },
  exposure: { allowedTools: ['browser_snapshot'], directTools: [], resourceUriPrefixes: [], allowedPrompts: [] },
  timeouts: { connectMs: 3000, callMs: 3000, taskForegroundMs: 0 }, maxConcurrency: 1,
}] }));

describe("managed MCP payment guard invocation boundary", () => {
  let root: string;
  let manager: ExternalMcpClientManager;
  let sessionId: string;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "hog-automation-mcp-"));
    vi.stubEnv("HOGAGENT_USER_DIR", join(root, "user"));
    mkdirSync(join(root, "task"), { recursive: true });
    vi.resetAllMocks();
    guard.dispatchInvocation.mockImplementation((_ticket, send) => send());
    sessionId = "test-session";
    manager = new ExternalMcpClientManager(root, () => sessionId, () => join(root, "task"));
    await manager.initialize();
  });
  afterEach(async () => { await manager.close(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
  it('rebinds Cua references only within the same connection and business/Driver session', async () => {
    const args = { target_id: 'browser', tab_id: 'tab', session: 'driver-a' };
    await manager.callTool('hogagent-cua', 'get_browser_state', args);
    const click = { serverName: 'hogagent-cua', toolName: 'click', args: { ...args, ref: 'p1:1' } };
    await manager.observeAutomation(click, AbortSignal.timeout(1000));
    expect(click.args.ref).toBe('p2:1');
    await expect(manager.observeAutomation({ ...click, args: { ...click.args, session: 'driver-b' } }, AbortSignal.timeout(1000))).rejects.toThrow(/same.*session|exact.*target/);
    await manager.callTool('hogagent-cua', 'get_browser_state', args);
    sessionId = 'other-business';
    await expect(manager.observeAutomation({ ...click, args: { ...args, ref: 'p4:1' } }, AbortSignal.timeout(1000))).rejects.toThrow(/same.*session|exact.*target/);
  });
  it('discards Cua references when the native connection is closed or replaced', async () => {
    const args = { target_id: 'browser', tab_id: 'tab' };
    await manager.callTool('hogagent-cua', 'get_browser_state', args);
    await expect(manager.callTool('hogagent-cua', 'disconnect', {})).rejects.toThrow();
    await expect(manager.observeAutomation({ serverName: 'hogagent-cua', toolName: 'click', args: { ...args, ref: 'p1:1' } }, AbortSignal.timeout(3000))).rejects.toThrow(/same.*session|exact.*target/);
  });
  it('binds recovery and payment observations to the Driver session as well as the business session', async () => {
    const observe = (session: string) => manager.observeAutomation({ serverName: 'hogagent-cua', toolName: 'click', args: { target_id: 'browser', tab_id: 'tab', session } }, AbortSignal.timeout(1000));
    const first = await observe('driver-a');
    expect((await observe('driver-a')).target).toBe(first.target);
    expect((await observe('driver-b')).target).not.toBe(first.target);
  });
  it.each(['fixture-task', 'fixture-input', 'fixture-empty'])('rejects %s as a fresh pre-action observation', async session => {
    await expect(manager.observeAutomation({ serverName: 'hogagent-cua', toolName: 'click', args: { target_id: 'browser', tab_id: 'tab', session } }, AbortSignal.timeout(1000))).rejects.toThrow(/observation/);
  });
  it.each(['hogagent-cua', 'hogagent-playwright'])('does not fabricate a payment target from the business session for %s', async serverName => {
    const observed = await manager.observeAutomation({ serverName, toolName: 'click', args: {} }, AbortSignal.timeout(1000));
    expect(observed.text).toBeTruthy();
    expect(observed.target).toBeUndefined();
  });
  it('refuses target arguments changed while their observation is in flight', async () => {
    const invocation = { serverName: 'hogagent-cua', toolName: 'click', args: { target_id: 'browser', tab_id: 'original-tab' } };
    const pending = manager.observeAutomation(invocation, AbortSignal.timeout(1000));
    invocation.args.tab_id = 'different-tab';
    await expect(pending).rejects.toThrow(/target.*changed/i);
  });
  it.each(['fixture-missing', 'fixture-other'])('uses same-PID unfiltered window absence only for recovery (%s)', async session => {
    const invocation = { serverName: 'hogagent-cua', toolName: 'invoke_menu', args: { pid: 12, window_id: 42, session } };
    await expect(manager.observeAutomation(invocation, AbortSignal.timeout(1000))).rejects.toThrow('observation');
    const observed = await manager.observeAutomation({ ...invocation, allowMissingTarget: true }, AbortSignal.timeout(1000));
    expect(observed.targetMissing).toBe(true);
    expect(JSON.parse(observed.target!)).toMatchObject({ pid: 12, window: 42, driverSession: session });
    expect(observed.text).toContain('"on_screen_only": false');
    expect(observed.text).toContain('"pid": 12');
  });
  it.each(['fixture-present', 'fixture-wrong-pid', 'fixture-malformed', 'fixture-error', 'fixture-refused', 'fixture-empty', 'fixture-task', 'fixture-input'])('refuses to infer target absence from %s', async session => {
    await expect(manager.observeAutomation({ serverName: 'hogagent-cua', toolName: 'invoke_menu', allowMissingTarget: true, args: { pid: 12, window_id: 42, session } }, AbortSignal.timeout(1000))).rejects.toThrow();
  });
  it('identifies a synchronous read-only error without exposing remote diagnostics', async () => {
    const ticket = { actionId: 'readonly', readOnly: true };
    guard.beforeInvocation.mockResolvedValue(ticket);
    await expect(manager.callTool('hogagent-cua', 'get_window_state', { pid: 12, window_id: 42 })).rejects.toThrow(/本次只读查询失败.*不代表此前动作未执行/);
    expect(guard.afterInvocation).toHaveBeenCalledWith(ticket, expect.objectContaining({ isError: true }));
  });
  it('distinguishes a returned native call from failed post-action observation', async () => {
    guard.beforeInvocation.mockResolvedValue({ actionId: 'close-window', readOnly: false });
    guard.afterInvocation.mockRejectedValue(new Error('Internal follow-up observation failed'));
    await expect(manager.callTool('hogagent-cua', 'get_browser_state', {})).rejects.toThrow(/原生调用已返回.*close-window.*不能重放/);
    expect(guard.failInvocation).toHaveBeenCalledWith(expect.any(Object), expect.any(Error), { settled: true });
  });
  it('does not send a prepared action on a replacement native connection', async () => {
    guard.beforeInvocation.mockImplementationOnce(async () => {
      const observation = await manager.observeAutomation({ serverName: 'hogagent-cua', toolName: 'get_browser_state', args: { target_id: 'browser', tab_id: 'tab' } }, AbortSignal.timeout(3000));
      await expect(manager.callTool('hogagent-cua', 'disconnect', {})).rejects.toThrow();
      return { actionId: 'prepared-on-old-connection', connectionId: observation.connectionId };
    });
    await expect(manager.callTool('hogagent-cua', 'interactive', {})).rejects.toThrow('connection changed');
    expect(guard.dispatchInvocation).not.toHaveBeenCalled();
    expect(guard.failInvocation).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'prepared-on-old-connection' }), expect.any(Error), { settled: false });
  });
  it("denies a direct invocation before connecting or sending its effects", async () => {
    guard.beforeInvocation.mockRejectedValue(new Error("payment confirmation required"));
    await expect(manager.callTool("hogagent-cua", "interactive", {})).rejects.toThrow(/confirmation/);
    expect(manager.getViews()[0]?.status).toBe("disconnected");
    expect(guard.afterInvocation).not.toHaveBeenCalled();
  });
  it("refuses opaque input responses even when the original arguments would pass the guard", async () => {
    // A request persisted before payment protection was enabled cannot resume
    // directly into the native server's inputResponses branch.
    guard.beforeInvocation.mockResolvedValue(undefined);
    const pending = await manager.callTool("hogagent-cua", "interactive", {});
    const id = (pending.details as { operationId: string }).operationId;
    await expect(manager.respondOperation(id, { confirmation: { action: "accept", content: { approved: true } } })).rejects.toThrow(/opaque asynchronous/);
    expect(guard.beforeInvocation).toHaveBeenCalledTimes(1);
    expect(guard.dispatchInvocation).not.toHaveBeenCalled();
  });
  it("refuses opaque task updates that could bypass the payment guard", async () => {
    guard.beforeInvocation.mockResolvedValue(undefined);
    const pending = await manager.callTool("hogagent-cua", "long_task", {});
    const id = (pending.details as { operationId: string }).operationId;
    await manager.getOperation(id);
    await expect(manager.respondOperation(id, { checkpoint: { action: "accept" } })).rejects.toThrow(/opaque asynchronous/);
  });
  it("marks a newly suspended managed effect unknown instead of treating it as observed", async () => {
    const ticket = { actionId: "action-1" };
    guard.beforeInvocation.mockResolvedValue(ticket);
    await expect(manager.callTool("hogagent-cua", "interactive", {})).rejects.toThrow(/verifiable synchronous/);
    expect(guard.failInvocation).toHaveBeenCalledWith(ticket, expect.any(Error), { settled: false });
    expect(guard.afterInvocation).not.toHaveBeenCalled();
  });
  it("cancels an admitted action if the run was disabled before its native request", async () => {
    const controller = new AbortController();
    controller.abort(new Error("automation disabled"));
    const ticket = { actionId: "cancel-before-send", signal: controller.signal };
    guard.beforeInvocation.mockResolvedValue(ticket);
    await expect(manager.callTool("hogagent-cua", "interactive", {})).rejects.toThrow();
    expect(manager.getViews()[0]?.status).toBe("disconnected");
    expect(guard.dispatchInvocation).not.toHaveBeenCalled();
    expect(guard.failInvocation).toHaveBeenCalledWith(ticket, expect.any(Error), { settled: false });
    expect(guard.afterInvocation).not.toHaveBeenCalled();
  });
  it("rejects user configuration that shadows a managed server", async () => {
    saveSystemExternalMcpConfig({ schemaVersion: 1, servers: [{ name: "hogagent-cua", enabled: true,
      transport: { type: "stdio", command: process.execPath },
      exposure: { allowedTools: ["*"], directTools: [], resourceUriPrefixes: [], allowedPrompts: [] } }] });
    await expect(manager.reload()).rejects.toThrow(/conflicts/);
  });
  it('rejects a retired managed tool before native dispatch even when the allowlist permits it', async () => {
    const ticket = { actionId: 'retired-screenshot' };
    guard.beforeInvocation.mockResolvedValue(ticket);
    await expect(manager.callTool('hogagent-cua', 'screenshot', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(guard.dispatchInvocation).not.toHaveBeenCalled();
    expect(guard.afterInvocation).not.toHaveBeenCalled();
    expect(guard.failInvocation).toHaveBeenCalledWith(ticket, expect.any(Error), { settled: false });
  });
  it.each([
    ['method not found', 'reject_action', { code: -32601 }, false],
    ['invalid params', 'reject_action', { code: -32602 }, false],
    ['invalid request', 'reject_action', { code: -32600 }, false],
    ['unclassified server error', 'reject_action', { code: -32603 }, true],
    ['disconnect', 'disconnect', {}, true],
    ['timeout', 'hang_action', {}, true],
    ['input required', 'interactive', {}, true],
    ['async task', 'long_task', {}, true],
  ] as const)('settles only explicit native rejection, retaining uncertain locks for %s', async (_label, tool, args, uncertain) => {
    const { AutomationRuntime } = await vi.importActual<typeof import('../../src/automation/runtime.ts')>('../../src/automation/runtime.ts');
    const lockDirectory = join(root, 'desktop.lock');
    const runtime = new AutomationRuntime({
      getOwner: () => ({ sessionId, runId: 'run', sessionTaskDir: join(root, 'task'), gatewayManaged: false }),
      getModel: () => ({ id: 'model', input: ['text', 'image'] }) as any,

      emitEvent: () => {}, lockDirectory,
    });
    runtime.updateAvailability({ enabled: true, desktop: { status: 'available' } });
    runtime.setObserver(async () => ({ text: 'Current fixture target', target: 'fixture' }));
    for (const name of ['beforeInvocation', 'dispatchInvocation', 'afterInvocation', 'failInvocation'] as const) {
      guard[name].mockImplementation(runtime[name].bind(runtime) as any);
    }
    try {
      await expect(manager.callTool('hogagent-cua', tool, args)).rejects.toThrow();
      expect(guard.dispatchInvocation).toHaveBeenCalledOnce();
      expect(guard.failInvocation).toHaveBeenCalledWith(expect.any(Object), expect.any(Error), { settled: !uncertain });
      expect(existsSync(lockDirectory)).toBe(uncertain);
      expect(runtime.snapshot().recovery).toBeDefined();
      if (uncertain) {
        expect(JSON.parse(readFileSync(join(lockDirectory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: true, uncertain: true });
      } else {
        // Releasing desktop ownership does not authorize replay of the failed action.
        await expect(runtime.beforeInvocation({ serverName: 'hogagent-cua', toolName: tool, args })).rejects.toThrow('只读');
      }
    } finally { await runtime.shutdown(); }
  });
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutomationRuntime, setAutomationRuntime } from '../../src/automation/runtime.ts';
import { AutomationJournal } from '../../src/automation/journal.ts';
import { acquireDesktopLease } from '../../src/automation/desktop-lock.ts';
import { registerAutomationToolGuard } from '../../src/automation/tool-guard.ts';
import { createAutomationHandlers } from '../../src/handlers/automation-handlers.ts';
import { AgentHarness } from '../../src/vendor/agent/harness/agent-harness.ts';
import { NodeExecutionEnv } from '../../src/vendor/agent/harness/env/nodejs.ts';
import { Session } from '../../src/vendor/agent/harness/session/session.ts';
import { InMemorySessionStorage } from '../../src/vendor/agent/harness/session/memory-storage.ts';
import { registerApiProvider, unregisterApiProviders } from '../../src/vendor/ai/api-registry.ts';
import { AssistantMessageEventStream } from '../../src/vendor/ai/utils/event-stream.ts';
import { Type } from '@sinclair/typebox';
import type { AgentTool } from '../../src/vendor/agent/types.ts';
import type { AutomationOwner, AutomationRuntimeDependencies, AutomationInteraction } from '../../src/automation/types.ts';

let root: string;
let owner: AutomationOwner;
let events: any[];
let runtime: AutomationRuntime;
let deps: AutomationRuntimeDependencies;
const action = { serverName: 'hogagent-playwright', toolName: 'browser_click', args: { ref: 'e1' } };
async function prepareAndDispatch(invocation: Parameters<AutomationRuntime['beforeInvocation']>[0]) {
  const ticket = await runtime.beforeInvocation(invocation);
  if (ticket) await runtime.dispatchInvocation(ticket, async () => ({}));
  return ticket;
}
const payment = { decision: 'payment', reason: 'Pay button commits charge', transaction: { recipient: 'Example', amount: '12.00', currency: 'USD', description: 'Purchase', orderId: 'order-1' } };
const reply = (interaction: AutomationInteraction) => ({ requestId: interaction.requestId, revision: interaction.revision, sessionId: interaction.sessionId, runId: interaction.runId, decision: 'approve' as const });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hog-automation-'));
  owner = { sessionId: 'session', runId: 'run', sessionTaskDir: join(root, 'tasks', 'session'), workId: 'work', taskId: 'task', managed: true, gatewayManaged: true };
  events = [];
  deps = { getOwner: () => ({ ...owner }), getModel: () => ({ id: 'model', input: ['text', 'image'] }) as any,

    emitEvent: event => events.push(event), lockDirectory: join(root, 'desktop.lock'),
    onHandoff: vi.fn(), onPrepared: vi.fn(),
  };
  runtime = new AutomationRuntime(deps);
  runtime.updateAvailability({ enabled: true, desktop: { status: 'available' }, browser: { status: 'available' } });
  runtime.setObserver(vi.fn(async () => ({ text: 'Pay Example USD 12.00', target: 'browser:context:tab-1' })));
});
afterEach(async () => { await runtime.shutdown(); setAutomationRuntime(undefined); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

describe('managed automation ownership and conversational recovery', () => {
  it('offers setup while disabled without admitting work or changing consent, and clears the request for a new run', async () => {
    runtime.updateAvailability({ enabled: false, desktop: { status: 'disabled' }, browser: { status: 'disabled' } });
    runtime.guardToolCall('mcp_call_tool', { server: 'hogagent-cua' });
    runtime.guardToolCall('mcp_call_tool', { server: 'hogagent-cua' });
    expect(runtime.snapshot()).toMatchObject({ enabled: false, setupRequest: { sessionId: owner.sessionId, runId: owner.runId, target: 'desktop' } });
    expect(events.at(-1)).toMatchObject({ type: 'automation_status', session_id: owner.sessionId });
    expect(deps.onPrepared).not.toHaveBeenCalled(); expect(deps.onHandoff).not.toHaveBeenCalled();
    owner.runId = 'next-run'; runtime.startRun('next'); expect(runtime.snapshot().setupRequest).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: 'automation_status', run_id: 'next-run' });
    expect(events.at(-1).automation).not.toHaveProperty('setupRequest');
  });
  it('requests host setup and refuses a native call when the OS permission is missing', async () => {
    runtime.updateAvailability({ desktop: { status: 'permission_required', reason: 'Grant permissions on the execution Mac' } });
    await expect(runtime.beforeInvocation({ serverName: 'hogagent-cua', toolName: 'get_desktop_state', args: {} })).rejects.toThrow('execution Mac');
    expect(runtime.snapshot().setupRequest?.target).toBe('desktop');
    expect(deps.onPrepared).not.toHaveBeenCalled();
  });
  it('consumes an observation rejection when cancellation happens as the observer starts', async () => {
    const controller = new AbortController();
    runtime.setObserver(async () => {
      controller.abort(new Error('Cancelled while starting observation'));
      throw new Error('Observer rejected after abort');
    });
    await expect(runtime.beforeInvocation({ ...action, signal: controller.signal })).rejects.toThrow('Cancelled while starting observation');
    await new Promise(resolve => setImmediate(resolve));
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('blocks a queued write when the preceding action becomes unknown while it waits for ownership', async () => {
    const first = (await runtime.beforeInvocation(action))!;
    const read = vi.spyOn(AutomationJournal.prototype, 'read');
    const pending = runtime.beforeInvocation(action);
    const blocked = expect(pending).rejects.toThrow('未知动作');
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await runtime.dispatchInvocation(first, async () => ({}));
    await runtime.failInvocation(first, new Error('driver error'), { settled: true });
    await blocked;
    expect(new AutomationJournal(owner).read().actions).toHaveLength(1);
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('unknown');
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('keeps unsent connection failures cancellable without poisoning the desktop lease', async () => {
    const ticket = (await runtime.beforeInvocation(action))!;
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('prepared');
    expect(JSON.parse(readFileSync(join(deps.lockDirectory, 'owner.json'), 'utf8')).activeCall).toBe(false);
    await runtime.failInvocation(ticket, new Error('connection failed'));
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('cancelled');
    expect(runtime.snapshot().recovery).toBeUndefined();
    expect(existsSync(deps.lockDirectory)).toBe(false);
    const next = (await prepareAndDispatch(action))!;
    await runtime.afterInvocation(next, {});
  });
  it('rejects unserializable arguments before acquiring a lease without a cleanup ticket', async () => {
    const args: Record<string, unknown> = {};
    args.self = args;
    await expect(runtime.beforeInvocation({ ...action, args })).rejects.toThrow(/circular/i);
    expect(existsSync(deps.lockDirectory)).toBe(false);
    const ticket = (await prepareAndDispatch(action))!;
    await runtime.afterInvocation(ticket, {});
  });
  it('never sends an action cancelled while acquiring the native dispatch boundary', async () => {
    const ticket = (await runtime.beforeInvocation(action))!;
    const controller = new AbortController();
    controller.abort(new Error('permit expired'));
    const send = vi.fn(async () => ({}));
    await expect(runtime.dispatchInvocation(ticket, send, controller.signal)).rejects.toThrow('permit expired');
    await runtime.failInvocation(ticket, new Error('permit expired'));
    expect(send).not.toHaveBeenCalled();
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('cancelled');
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('owns each dispatch once even when the same ticket is submitted concurrently', async () => {
    const ticket = (await runtime.beforeInvocation(action))!;
    const send = vi.fn(async () => ({}));
    const first = runtime.dispatchInvocation(ticket, send);
    await expect(runtime.dispatchInvocation(ticket, send)).rejects.toThrow('重复执行');
    await first;
    expect(send).toHaveBeenCalledOnce();
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('dispatched');
    await runtime.afterInvocation(ticket, {});
  });
  it('does not change ordinary Run permissions when disabled automation is initialized or reloaded', async () => {
    await runtime.shutdown();
    runtime = new AutomationRuntime(deps);
    runtime.updateAvailability({ enabled: false });
    expect(runtime.guardToolCall('bash', {})).toBeUndefined();
    runtime.updateAvailability({ enabled: false });
    expect(runtime.guardToolCall('write', {})).toBeUndefined();
    owner.runId = 'another-ordinary-run';
    runtime.updateAvailability({ enabled: false });
    expect(runtime.guardToolCall('bash', {})).toBeUndefined();
  });
  it('rechecks the host switch in tool guards and immediately before native dispatch', async () => {
    let enabled = true;
    deps.isEnabled = () => enabled;
    runtime.updateAvailability({ enabled: true });
    const ticket = (await runtime.beforeInvocation(action))!;
    enabled = false;
    expect(() => runtime.assertInvocationAllowed(ticket)).toThrow('停用');
    expect(ticket.signal.aborted).toBe(true);
    expect(runtime.guardToolCall('mcp_call_tool', { server: 'hogagent-cua' })?.block).toBe(true);
    await runtime.failInvocation(ticket, new Error('host disabled before send'));
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('cancelled');
    expect(existsSync(deps.lockDirectory)).toBe(false);
    await expect(prepareAndDispatch(action)).rejects.toThrow('停用');
    owner.runId = 'next-ordinary-run';
    expect(runtime.guardToolCall('bash', {})).toBeUndefined();
  });
  it('stops the host monitor on shutdown', async () => {
    vi.useFakeTimers();
    try {
      deps.isEnabled = vi.fn(() => true);
      runtime.updateAvailability({ enabled: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(deps.isEnabled).toHaveBeenCalledTimes(2);
      await runtime.shutdown();
      await vi.advanceTimersByTimeAsync(1000);
      expect(deps.isEnabled).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('keeps snapshots read-only and leaves manual MCP servers untouched', async () => {
    expect(runtime.snapshot().pending).toEqual([]);
    expect(existsSync(owner.sessionTaskDir)).toBe(false);
    expect(await prepareAndDispatch({ ...action, serverName: 'manual-browser' })).toBeUndefined();
  });
  it.each(['get_session', 'list_sessions', 'get_screen_size', 'get_cursor_position', 'get_agent_cursor_state', 'check_permissions', 'health_report', 'verify_state', 'zoom', 'clipboard_read'])('keeps Cua %s available for observation without taking desktop ownership', async toolName => {
    owner = { ...owner, workId: undefined, taskId: undefined };
    const lease = await acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(1000));
    const observer = vi.fn(async () => ({ text: 'Unneeded screenshot' }));
    runtime.setObserver(observer);
    try {
      const ticket = (await prepareAndDispatch({ serverName: 'hogagent-cua', toolName, args: toolName === 'check_permissions' ? { prompt: false } : {} }))!;
      await runtime.afterInvocation(ticket, { content: [{ type: 'text', text: 'Status only' }] });
      expect(observer).not.toHaveBeenCalled();
      expect(new AutomationJournal(owner).read().actions).toEqual([]);
      expect(events.some(event => event.type === 'automation_task_required')).toBe(false);
      await lease.assertOwned();
    } finally { await lease.release(); }
  });
  it.each([{}, { prompt: true }, { prompt: 'false' }])('requires explicit read-only permission checks outside host setup (%j)', async args => {
    await expect(runtime.beforeInvocation({ serverName: 'hogagent-cua', toolName: 'check_permissions', args })).rejects.toThrow('主机设置');
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('journals before dispatch and requires a fresh post-action observation', async () => {
    const observer = vi.fn(async () => ({ text: 'updated page', target: 'tab' })); runtime.setObserver(observer);
    const ticket = (await prepareAndDispatch(action))!;
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('dispatched');
    expect(deps.onPrepared).toHaveBeenCalledOnce();
    expect(events).toContainEqual(expect.objectContaining({ type: 'automation_action', phase: 'prepared' }));
    await runtime.afterInvocation(ticket, { content: [{ type: 'text', text: 'ok' }] });
    expect(observer).toHaveBeenCalledTimes(2);
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('observed');
    expect(events.some(event => event.phase === 'computer_payment_guard')).toBe(false);
  });
  it('records the revalidated reference sent to the native tool', async () => {
    runtime.setObserver(async invocation => { invocation.args.ref = 'fresh-ref'; return { text: 'button', target: 'tab' }; });
    const invocation = { ...action, args: { ref: 'old-ref' } };
    const ticket = (await prepareAndDispatch(invocation))!;
    expect(new AutomationJournal(owner).read().actions[0]?.argumentsHash).toBe(createHash('sha256').update(JSON.stringify({ ref: 'fresh-ref' })).digest('hex'));
    await runtime.afterInvocation(ticket, {});
  });
  it('allows standalone WebUI writes without Gateway work routing', async () => {
    owner = { ...owner, gatewayManaged: false, managed: false, workId: undefined, taskId: undefined };
    const ticket = (await prepareAndDispatch(action))!; await runtime.afterInvocation(ticket, {});
    expect(events.some(event => event.type === 'automation_task_required')).toBe(false);
  });
  it('hands off Chat before the first write without creating an action journal', async () => {
    owner = { ...owner, workId: undefined, taskId: undefined };
    runtime.startRun('Find the requested report');
    await expect(prepareAndDispatch(action)).rejects.toThrow('AUTOMATION_HANDOFF');
    expect(events[0]).toMatchObject({ type: 'automation_task_required', session_id: 'session', run_id: 'run', goal: 'Find the requested report' });
    expect(deps.onHandoff).toHaveBeenCalledOnce();
    expect(runtime.consumeHandoff()).toBe(true); expect(runtime.consumeHandoff()).toBe(false);
    expect(new AutomationJournal(owner).read().actions).toEqual([]);
  });
  it('waits for a trusted durable admission ACK for an existing Work', async () => {
    owner.managed = false;
    const pending = prepareAndDispatch(action);
    await vi.waitFor(() => expect(events.some(event => event.type === 'automation_task_required')).toBe(true));
    const event = events.find(event => event.type === 'automation_task_required');
    const ack = { requestId: event.request_id, sessionId: owner.sessionId, runId: owner.runId, taskId: owner.taskId! };
    expect(() => runtime.admit(ack, false)).toThrow('宿主');
    expect(new AutomationJournal(owner).read().actions).toEqual([]);
    runtime.admit(ack, true);
    const ticket = (await pending)!; await runtime.afterInvocation(ticket, {});
  });
  it('cancels admission waits when the session is reset', async () => {
    owner.managed = false;
    const pending = prepareAndDispatch(action);
    const cancelled = expect(pending).rejects.toThrow('reset');
    await vi.waitFor(() => expect(events.some(event => event.type === 'automation_task_required')).toBe(true));
    runtime.resetSession(); await cancelled;
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('keeps text-model DOM available but refuses screenshots', async () => {
    deps.getModel = () => ({ input: ['text'] }) as any;
    expect(runtime.snapshot().desktop.status).toBe('unavailable');
    await expect(prepareAndDispatch({ ...action, toolName: 'browser_take_screenshot' })).rejects.toThrow('截图');
    const ticket = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot' }))!; await runtime.afterInvocation(ticket, {});
  });
  it('marks driver errors unknown and forbids writes until a new explicit read', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    await expect(runtime.afterInvocation(ticket, { isError: true })).rejects.toThrow('unknown');
    const actionId = runtime.snapshot().recovery!.actionId;
    owner.runId = 'restored-run';
    await expect(prepareAndDispatch(action)).rejects.toThrow('只读');
    const read = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot', args: {} }))!;
    await runtime.afterInvocation(read, {});
    expect(new AutomationJournal(owner).read().actions.find(item => item.actionId === actionId)?.status).toBe('unknown');
    expect(runtime.snapshot().recovery?.status).toBe('outcome_unverified');
    expect(existsSync(deps.lockDirectory)).toBe(false);
    const next = (await prepareAndDispatch(action))!; await runtime.afterInvocation(next, {});
  });
  it('releases a settled call even when its post-action observation fails', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    runtime.setObserver(async () => { throw new Error('observation failed'); });
    await expect(runtime.afterInvocation(ticket, {})).rejects.toThrow('observation failed');
    expect(existsSync(deps.lockDirectory)).toBe(false);
    expect(runtime.snapshot().recovery).toBeDefined();
  });
  it('keeps a disappeared target unknown but allows continuation using fresh absence evidence', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    runtime.setObserver(async invocation => {
      expect(invocation.allowMissingTarget).toBe(true);
      return { text: 'Original window no longer listed', target: 'browser:context:tab-1', targetMissing: true };
    });
    await expect(runtime.afterInvocation(ticket, {})).rejects.toThrow('目标已不存在');
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('unknown');
    expect(existsSync(deps.lockDirectory)).toBe(false);
    const read = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot', args: {} }))!;
    await runtime.afterInvocation(read, {});
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('unknown');
    expect(runtime.snapshot().recovery?.status).toBe('outcome_unverified');
  });
  it('does not authorize a new write using a missing target', async () => {
    runtime.setObserver(async () => ({ text: 'Window missing', target: 'window', targetMissing: true }));
    await expect(runtime.beforeInvocation(action)).rejects.toThrow('目标已不存在');
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('preserves read-only error results when supplementary recovery observation fails', async () => {
    const write = (await prepareAndDispatch(action))!;
    await runtime.failInvocation(write, new Error('Failed'), { settled: true });
    runtime.setObserver(async () => { throw new Error('Window no longer exists'); });
    const read = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot' }))!;
    await expect(runtime.afterInvocation(read, { isError: true, content: [{ type: 'text', text: 'Window missing' }] })).resolves.toBeUndefined();
    expect(runtime.snapshot().recovery).toBeDefined();
    expect(runtime.snapshot().recovery?.status).toBe('observation_required');
  });
  it('recovers a missing original target in a later run through a read-only error response', async () => {
    const write = (await prepareAndDispatch(action))!;
    await runtime.failInvocation(write, new Error('Post-action observation failed'), { settled: true });
    owner.runId = 'recovery-run';
    runtime.setObserver(async invocation => {
      expect(invocation.allowMissingTarget).toBe(true);
      return { text: 'Original window absent', target: 'browser:context:tab-1', targetMissing: true };
    });
    const read = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot' }))!;
    await runtime.afterInvocation(read, { isError: true });
    expect(runtime.snapshot().recovery?.actionId).toBe(write.actionId);
    expect(runtime.snapshot().recovery?.status).toBe('outcome_unverified');
    expect(runtime.snapshot().recovery?.status).toBe('outcome_unverified');
  });
  it('keeps the original action unknown when post-action observation switches targets', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    runtime.setObserver(async () => ({ text: 'Unrelated result', target: 'another-tab' }));
    await expect(runtime.afterInvocation(ticket, {})).rejects.toThrow('目标');
    expect(new AutomationJournal(owner).read().actions[0]).toMatchObject({ status: 'unknown', target: 'browser:context:tab-1' });
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('does not reconcile a targetless legacy action using another automation server', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    await runtime.failInvocation(ticket, new Error('Failed'), { settled: true });
    new AutomationJournal(owner).update(state => { delete state.actions[0]!.target; });
    await expect(runtime.beforeInvocation({ serverName: 'hogagent-cua', toolName: 'click', args: {} })).rejects.toThrow('只读');
    expect(runtime.snapshot().recovery?.status).toBe('observation_required');
  });
  it('persists native settlement before post-action observation and keeps ownership until observation ends', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    runtime.setObserver(async () => {
      expect(JSON.parse(readFileSync(join(deps.lockDirectory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: false, uncertain: false });
      await expect(acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(30))).rejects.toThrow();
      return { text: 'Saved result', target: 'browser:context:tab-1' };
    });
    await runtime.afterInvocation(ticket, {});
    expect(existsSync(deps.lockDirectory)).toBe(false);
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('observed');
  });
  it('retains the desktop lock when a timed-out native call may still be running', async () => {
    runtime.setControllerPidsResolver(() => [process.pid]);
    const ticket = (await prepareAndDispatch(action))!;
    await runtime.failInvocation(ticket, new Error('network timeout'), { settled: false });
    expect(JSON.parse(readFileSync(join(deps.lockDirectory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: true, uncertain: true, controllerPids: [process.pid] });
    const readTicket = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot', args: {} }))!;
    await runtime.afterInvocation(readTicket, {});
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('unknown');
    expect(runtime.snapshot().recovery?.reason).toContain('不能仅删除锁');
    await expect(prepareAndDispatch(action)).rejects.toThrow('旧桌面调用');
  });
  it('returns correlated RPC errors and rejects model-supplied approval without the host marker', async () => {
    setAutomationRuntime(runtime);
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createAutomationHandlers().onRespondInteraction({ type: 'respond_interaction', request_id: 'rpc-correlation', requestId: 'none', sessionId: 'session', runId: 'run', revision: 1, decision: 'approve' });
    expect(JSON.parse(String(output.mock.calls[0]![0]))).toMatchObject({ type: 'error', command_type: 'respond_interaction', request_id: 'rpc-correlation' });
  });
});

describe('conversation policy migration', () => {
  it('ignores legacy payment state and never restores old approval cards', async () => {
    new AutomationJournal(owner).update(state => {
      state.payment = { state: 'active', sessionId: owner.sessionId, runId: 'old', description: 'old checkout' };
      state.interactions.push({ kind: 'payment', requestId: 'old', revision: 1, sessionId: owner.sessionId, runId: 'old', status: 'pending', title: 'old', transaction: payment.transaction!, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 100000).toISOString() });
    });
    expect(runtime.snapshot()).toMatchObject({ paymentPolicy: 'conversation', pending: [] });
    expect(runtime.snapshot().payment).toBeUndefined();
    expect(runtime.guardToolCall('bash', {})).toBeUndefined();
    const ticket = (await prepareAndDispatch(action))!; await runtime.afterInvocation(ticket, {});
    expect(() => runtime.respond({ requestId: 'old', revision: 1, sessionId: owner.sessionId, runId: 'old', decision: 'approve' }, true)).toThrow('确认已失效');
    expect(events.some(event => event.type === 'interaction_required')).toBe(false);
  });
  it('rejects mutated arguments and cancels a pending ordinary invocation on reset', async () => {
    const invocation = { ...action, args: { ref: 'original' } };
    const ticket = (await runtime.beforeInvocation(invocation))!;
    invocation.args.ref = 'changed';
    const send = vi.fn();
    await expect(runtime.dispatchInvocation(ticket, send)).rejects.toThrow('参数');
    await runtime.failInvocation(ticket, new Error('changed'));
    expect(send).not.toHaveBeenCalled();
    const next = (await runtime.beforeInvocation(action))!;
    runtime.resetSession();
    await expect(runtime.dispatchInvocation(next, send)).rejects.toThrow();
    await runtime.failInvocation(next, new Error('reset'));
    expect(send).not.toHaveBeenCalled();
  });
  it('requires another explicit recovery observation in a new Run without changing the old outcome', async () => {
    const ticket = (await prepareAndDispatch(action))!;
    await runtime.failInvocation(ticket, new Error('business uncertain'), { settled: true });
    const read = (await prepareAndDispatch({ ...action, toolName: 'browser_snapshot' }))!;
    await runtime.afterInvocation(read, {});
    expect(runtime.snapshot().recovery?.status).toBe('outcome_unverified');
    owner.runId = 'new'; runtime.startRun('continue');
    await expect(runtime.beforeInvocation(action)).rejects.toThrow('只读');
    expect(new AutomationJournal(owner).read().actions[0]?.status).toBe('unknown');
  });
});

describe('desktop lock', () => {
  it('serializes two owners and never takes over an expired lease from a live process', async () => {
    const lease = await acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(1000));
    writeFileSync(join(deps.lockDirectory, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live-owner', expiresAt: Date.now() - 10000 }));
    await expect(acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(50))).rejects.toThrow();
    await lease.release();
  });
  it('refuses dead-owner takeover when an in-flight call was not proved stopped', async () => {
    mkdirSync(deps.lockDirectory);
    writeFileSync(join(deps.lockDirectory, 'owner.json'), JSON.stringify({ pid: 12345, token: 'dead-owner', expiresAt: Date.now() - 10000, activeCall: true }));
    vi.spyOn(process, 'kill').mockImplementation(() => { const error = new Error('dead') as NodeJS.ErrnoException; error.code = 'ESRCH'; throw error; });
    await expect(acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(1000))).rejects.toThrow('旧桌面调用');
    expect(existsSync(deps.lockDirectory)).toBe(true);
  });
  it('reclaims an expired dead-owner lease only when the previous call was idle', async () => {
    mkdirSync(deps.lockDirectory);
    writeFileSync(join(deps.lockDirectory, 'owner.json'), JSON.stringify({ pid: 12345, token: 'dead-owner', expiresAt: Date.now() - 10000, activeCall: false }));
    vi.spyOn(process, 'kill').mockImplementation(() => { const error = new Error('dead') as NodeJS.ErrnoException; error.code = 'ESRCH'; throw error; });
    const lease = await acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(1000));
    await lease.assertOwned(); await lease.release();
    expect(existsSync(deps.lockDirectory)).toBe(false);
  });
  it('does not take over an idle lease while an orphaned MCP controller is still alive', async () => {
    mkdirSync(deps.lockDirectory);
    writeFileSync(join(deps.lockDirectory, 'owner.json'), JSON.stringify({ pid: 12345, token: 'dead-owner', expiresAt: Date.now() - 10000, activeCall: false, controllerPids: [67890] }));
    vi.spyOn(process, 'kill').mockImplementation(pid => { if (pid === 67890) return true; const error = new Error('dead') as NodeJS.ErrnoException; error.code = 'ESRCH'; throw error; });
    await expect(acquireDesktopLease(deps.lockDirectory, AbortSignal.timeout(1000))).rejects.toThrow('控制进程尚未停止');
  });
});

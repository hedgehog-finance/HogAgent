import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { acquireDesktopLease, desktopLeaseRecoveryReason, type DesktopLease } from './desktop-lock.ts';
import { AutomationJournal } from './journal.ts';
import { MANAGED_AUTOMATION_SERVERS, type AutomationAction, type AutomationInvocation, type AutomationInvocationTicket, type AutomationObserver, type AutomationOwner, type AutomationReply, type AutomationRuntimeDependencies, type AutomationSnapshot, type AutomationObservation } from './types.ts';

let activeRuntime: AutomationRuntime | undefined;
export const getAutomationRuntime = () => activeRuntime;
export function setAutomationRuntime(runtime: AutomationRuntime | undefined): void { activeRuntime = runtime; }
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const READ_TOOLS = new Set(['get_window_state', 'get_browser_state', 'get_desktop_state', 'list_apps', 'list_windows', 'get_screenshot', 'browser_snapshot', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests']);
const CUA_STATUS_TOOLS = new Set(['get_session', 'list_sessions', 'get_screen_size', 'get_cursor_position', 'get_agent_cursor_state', 'health_report', 'verify_state', 'zoom', 'clipboard_read']);
export function isAutomationRead(invocation: AutomationInvocation): boolean {
  return READ_TOOLS.has(invocation.toolName) || (invocation.toolName === 'browser_tabs' && invocation.args.action === 'list')
    || invocation.serverName === 'hogagent-cua' && (CUA_STATUS_TOOLS.has(invocation.toolName)
      || invocation.toolName === 'check_permissions' && invocation.args.prompt === false);
}
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason ?? new Error('Automation cancelled')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    // The operation has already started: always consume its completion even
    // when cancellation won before this wrapper attached its abort listener.
    operation.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener('abort', abort, { once: true });
  });
}
interface ActiveInvocation {
  owner: AutomationOwner; invocation: AutomationInvocation; journal: AutomationJournal;
  action: AutomationAction; lease: DesktopLease; controller: AbortController; signal: AbortSignal; readOnly: boolean;
  phase: 'prepared' | 'dispatching' | 'dispatched';
}

export class AutomationRuntime {
  private availability: Omit<AutomationSnapshot, 'pending' | 'payment' | 'recovery'> = {
    enabled: false, preferred: 'cua', paymentPolicy: 'conversation',
    desktop: { status: 'disabled' }, browser: { status: 'disabled' }, installation: { status: 'disabled' },
  };
  private observer?: AutomationObserver;
  private controllerPids: () => number[] = () => [];
  private readonly active = new Map<string, ActiveInvocation>();
  private readonly recoveryObservations = new Map<string, { runId: string; hash: string }>();
  private readonly admittedRuns = new Set<string>();
  private readonly admissions = new Map<string, { owner: AutomationOwner; resolve: () => void }>();
  private readonly handoffs = new Set<string>();
  private readonly cancelledRuns = new Set<string>();
  private sessionController = new AbortController();
  private hostMonitor?: ReturnType<typeof setInterval>;
  private goal = '';
  private readonly deps: AutomationRuntimeDependencies;
  constructor(deps: AutomationRuntimeDependencies) {
    this.deps = deps;
    mkdirSync(dirname(deps.lockDirectory), { recursive: true, mode: 0o700 });
  }
  setObserver(observer: AutomationObserver): void { this.observer = observer; }
  setControllerPidsResolver(resolver: () => number[]): void { this.controllerPids = resolver; }
  updateAvailability(value: Partial<AutomationSnapshot>): void {
    const wasEnabled = this.availability.enabled;
    const { pending: _pending, payment: _payment, recovery: _recovery, ...availability } = value;
    this.availability = { ...this.availability, ...availability };
    if (!this.availability.enabled) {
      if (this.hostMonitor) clearInterval(this.hostMonitor);
      this.hostMonitor = undefined;
      const owner = this.deps.getOwner();
      const cancelRun = wasEnabled || [...this.active.values()].some(call => call.owner.runId === owner.runId && call.owner.sessionId === owner.sessionId);
      if (cancelRun && owner.runId) this.cancelledRuns.add(owner.runId);
      this.resetSession();
    } else if (this.deps.isEnabled && !this.hostMonitor) {
      this.hostMonitor = setInterval(() => this.syncHostEnabled(), 500);
      this.hostMonitor.unref();
    }
  }
  private syncHostEnabled(): boolean {
    if (!this.deps.isEnabled) return this.availability.enabled;
    let hostEnabled = false;
    try { hostEnabled = this.deps.isEnabled(); } catch { /* Unreadable host configuration fails closed. */ }
    if (!hostEnabled && this.availability.enabled) {
      const owner = this.deps.getOwner();
      this.updateAvailability({ enabled: false, desktop: { status: 'disabled', reason: '主机已停用电脑自动操作' }, browser: { status: 'disabled', reason: '主机已停用电脑自动操作' } });
      this.notifyStatus(owner);
    }
    return this.availability.enabled;
  }
  startRun(goal: string): void {
    this.goal = goal;
    this.recoveryObservations.clear();
    const hadRequest = Boolean(this.availability.setupRequest);
    delete this.availability.setupRequest;
    // Adapter/UI snapshots otherwise retain the previous Run's continuation card.
    if (hadRequest) this.notifyStatus(this.deps.getOwner());
  }
  requestSetup(target: 'desktop' | 'browser'): AutomationSnapshot {
    this.syncHostEnabled();
    const owner = this.deps.getOwner();
    const previous = this.availability.setupRequest;
    if (!owner.sessionId || !owner.runId || previous?.sessionId === owner.sessionId && previous.runId === owner.runId && previous.target === target) return this.snapshot();
    this.availability.setupRequest = { requestId: randomUUID(), sessionId: owner.sessionId, runId: owner.runId, target };
    const automation = this.snapshot();
    this.deps.emitEvent({ type: 'automation_status', session_id: owner.sessionId, run_id: owner.runId, automation });
    return automation;
  }
  guardToolCall(toolName: string, input: Record<string, unknown>): { block: true; reason: string } | undefined {
    const enabled = this.syncHostEnabled();
    const managedTool = toolName.startsWith('mcp__hogagent_cua__') || toolName.startsWith('mcp__hogagent_playwright__') || toolName === 'mcp_call_tool' && (MANAGED_AUTOMATION_SERVERS as readonly unknown[]).includes(input.server);
    if (!enabled && managedTool) {
      this.requestSetup(toolName.startsWith('mcp__hogagent_cua__') || input.server === 'hogagent-cua' ? 'desktop' : 'browser');
      return { block: true, reason: '主机已停用电脑自动操作，请通过已有设置入口启用后继续原任务' };
    }
    return undefined;
  }

  private notifyStatus(owner: AutomationOwner): void {
    const current = this.deps.getOwner();
    if (owner.sessionId === current.sessionId && owner.runId === current.runId) this.deps.emitEvent({ type: 'automation_status', session_id: owner.sessionId, run_id: owner.runId, automation: this.snapshot() });
  }
  hasHandoff(): boolean { return this.handoffs.has(this.deps.getOwner().runId); }
  consumeHandoff(): boolean { return this.handoffs.delete(this.deps.getOwner().runId); }
  snapshot(): AutomationSnapshot {
    this.syncHostEnabled();
    const result: AutomationSnapshot = { ...structuredClone(this.availability), pending: [] };
    if (result.desktop.status === 'available' && !this.deps.getModel().input.includes('image')) result.desktop = { status: 'unavailable', reason: '当前模型不支持视觉输入' };
    try {
      const state = new AutomationJournal(this.deps.getOwner()).read();
      const unresolved = [...state.actions].reverse().filter(action => action.status === 'dispatched' || action.status === 'unknown');
      const unknown = unresolved.find(action => this.needsRecoveryObservation(action)) ?? unresolved[0];
      if (unknown) {
        const observed = this.recoveryObservations.get(unknown.actionId)?.runId === this.deps.getOwner().runId;
        result.recovery = { status: observed ? 'outcome_unverified' : 'observation_required', actionId: unknown.actionId,
          reason: observed ? '已取得新观察，业务结果仍须根据现场核实；不能因超时推断失败或重放' : '上次动作结果未知，先只读观察原目标再决定下一步，不能直接重放' };
      }
    } catch { result.recovery = { status: 'observation_required', actionId: '', reason: '自动化恢复日志不可读取' }; }
    const controllerRecovery = desktopLeaseRecoveryReason(this.deps.lockDirectory);
    if (controllerRecovery) result.recovery = { status: 'observation_required', actionId: result.recovery?.actionId ?? '', reason: controllerRecovery };
    return result;
  }
  respond(_reply: AutomationReply, _trustedHuman: boolean): void {
    throw new Error('确认已失效，请在原对话继续；历史卡片不能授权新的操作');
  }
  admit(reply: { requestId: string; sessionId: string; runId: string; taskId: string }, trustedHost: boolean): void {
    if (!this.syncHostEnabled()) throw new Error('主机已停用电脑自动操作');
    if (!trustedHost) throw new Error('自动化任务准入只能由宿主确认');
    const waiting = this.admissions.get(reply.requestId);
    if (!waiting || waiting.owner.sessionId !== reply.sessionId || waiting.owner.runId !== reply.runId || waiting.owner.taskId !== reply.taskId) throw new Error('自动化准入已过期或不属于本次任务');
    this.admittedRuns.add(reply.runId);
    this.admissions.delete(reply.requestId);
    waiting.resolve();
  }
  private assertOwner(owner: AutomationOwner): void {
    const current = this.deps.getOwner();
    if (!owner.runId || owner.sessionId !== current.sessionId || owner.runId !== current.runId) throw new Error('Automation Session or Run changed');
    if (this.cancelledRuns.has(owner.runId)) throw new Error('本次自动化运行已取消，不能继续操作');
  }
  private async ensureTask(owner: AutomationOwner, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.assertOwner(owner);
    if (!owner.gatewayManaged) return;
    if (owner.workId && owner.taskId && (owner.managed || this.admittedRuns.has(owner.runId))) return;
    const requestId = randomUUID();
    const event = { type: 'automation_task_required', request_id: requestId, session_id: owner.sessionId, run_id: owner.runId, goal: this.goal || '继续电脑自动化任务', mode: owner.mode === 'long_task' ? 'long_task' : 'standard', ...(owner.workId ? { work_id: owner.workId } : {}), ...(owner.taskId ? { task_id: owner.taskId } : {}) };
    if (!owner.workId || !owner.taskId) {
      if (!this.handoffs.has(owner.runId)) { this.handoffs.add(owner.runId); this.deps.emitEvent(event); this.deps.onHandoff?.(); }
      throw new Error('AUTOMATION_HANDOFF: 电脑操作已交接为可恢复任务');
    }
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    try {
      await abortable(new Promise<void>(resolve => {
        this.admissions.set(requestId, { owner, resolve });
        this.deps.emitEvent(event);
      }), timeout);
    } finally { this.admissions.delete(requestId); }
    this.assertOwner(owner);
  }
  private async observe(invocation: AutomationInvocation, signal: AbortSignal): Promise<AutomationObservation> {
    if (!this.observer) throw new Error('自动化观察通道尚未连接');
    const observationSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    const observation = await abortable(this.observer(invocation, observationSignal), observationSignal);
    if (!observation.text && !observation.images?.length) throw new Error('无法取得当前观察，动作未发送');
    if (observation.targetMissing && !invocation.allowMissingTarget) throw new Error('目标已不存在，动作未发送');
    return observation;
  }
  async beforeInvocation(invocation: AutomationInvocation): Promise<AutomationInvocationTicket | undefined> {
    if (!(MANAGED_AUTOMATION_SERVERS as readonly string[]).includes(invocation.serverName)) return undefined;
    const availability = this.snapshot();
    const capability = invocation.serverName === 'hogagent-cua' ? availability.desktop : availability.browser;
    if (!availability.enabled || capability.status !== 'available') {
      this.requestSetup(invocation.serverName === 'hogagent-cua' ? 'desktop' : 'browser');
      throw new Error(capability.reason ?? '当前自动化能力不可用，已向终端提供启用与授权引导，请保留任务等待用户完成');
    }
    if (invocation.toolName === 'browser_take_screenshot' && !this.deps.getModel().input.includes('image')) throw new Error('当前模型不支持截图识别，请使用 DOM 观察或切换视觉模型');
    if (invocation.serverName === 'hogagent-cua' && invocation.toolName === 'check_permissions' && invocation.args.prompt !== false) throw new Error('权限状态查询请显式传 prompt:false；权限弹窗只能通过主机设置发起');
    const owner = { ...this.deps.getOwner() };
    this.assertOwner(owner);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.sessionController.signal, ...(invocation.signal ? [invocation.signal] : [])]);
    const readOnly = isAutomationRead(invocation);
    if (!readOnly) await this.ensureTask(owner, signal);
    const journal = new AutomationJournal(owner);
    if (!readOnly && journal.read().actions.some(item => this.needsRecoveryObservation(item))) {
      throw new Error('上次动作结果未知；请先通过只读工具观察原窗口或标签页，根据实际结果决定下一步，不能重放未知动作');
    }
    // Validate/hash the input before taking ownership: serialization can throw
    // and no ticket exists yet to release a lease on that path.
    const now = new Date().toISOString();
    const action: AutomationAction = { actionId: randomUUID(), sessionId: owner.sessionId, runId: owner.runId, serverName: invocation.serverName, toolName: invocation.toolName, argumentsHash: hash(invocation.args), status: 'prepared', createdAt: now, updatedAt: now };
    const lease: DesktopLease = readOnly
      ? { assertOwned: async () => {}, markDispatched: async () => {}, markSettled: async () => {}, markUncertain: async () => {}, release: async () => {} }
      : await acquireDesktopLease(this.deps.lockDirectory, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
    const ticket: AutomationInvocationTicket = { actionId: action.actionId, owner, signal, readOnly, release: async () => { this.active.delete(action.actionId); await lease.release(); } };
    const active: ActiveInvocation = { owner, invocation, journal, action, lease, controller, signal, readOnly, phase: 'prepared' };
    this.active.set(action.actionId, active);
    try {
      if (!readOnly) {
        const previous = journal.read();
        // Another call can finish with an unknown outcome while we wait for
        // desktop ownership. The pre-lease read alone cannot authorize a write.
        if (previous.actions.some(item => this.needsRecoveryObservation(item))) throw new Error('存在未知动作，先观察并核验结果，不能继续发送');
        const initialObservation = await this.observe(invocation, signal);
        ticket.connectionId = initialObservation.connectionId;
        action.target = initialObservation.target;
        action.observationHash = hash(initialObservation);
        journal.record(action);
        await this.deps.onPrepared?.(owner, action);
        this.deps.emitEvent({ type: 'automation_action', phase: 'prepared', session_id: owner.sessionId, run_id: owner.runId, actionId: action.actionId });
        this.deps.emitEvent({ type: 'automation_status', session_id: owner.sessionId, run_id: owner.runId, automation: this.snapshot() });

      }
      this.assertInvocationAllowed(ticket);
      // Reference refresh is complete. Bind the checked action while the MCP
      // connection/permit is acquired; later mutations require a new check.
      action.argumentsHash = hash(invocation.args);
      await lease.assertOwned();
      return ticket;
    } catch (error) {
      await this.failInvocation(ticket, error);
      throw error;
    }
  }
  /** Called inside the MCP permit, after connecting. No await may separate the
   * final cancellation check from starting the native request. */
  async dispatchInvocation<T>(ticket: AutomationInvocationTicket, send: () => Promise<T>, signal = ticket.signal): Promise<T> {
    this.assertInvocationAllowed(ticket);
    const active = this.active.get(ticket.actionId)!;
    if (active.phase !== 'prepared') throw new Error('自动化调用已经发送，不能重复执行');
    active.phase = 'dispatching';
    await active.lease.markDispatched(this.controllerPids());
    if (active.action.argumentsHash !== hash(active.invocation.args)) throw new Error('动作参数在检查后发生变化，请重新观察并检查');
    active.action.status = 'dispatched'; active.action.updatedAt = new Date().toISOString();
    if (!active.readOnly) active.journal.record(active.action);
    signal.throwIfAborted();
    this.assertInvocationAllowed(ticket);
    active.phase = 'dispatched';
    return send();
  }
  /** Rechecked by dispatchInvocation inside the native request permit. */
  assertInvocationAllowed(ticket: AutomationInvocationTicket): void {
    if (!this.syncHostEnabled()) throw new Error('主机已停用电脑自动操作');
    if (!this.active.has(ticket.actionId)) throw new Error('自动化调用已结束或失效');
    ticket.signal.throwIfAborted();
    this.assertOwner(ticket.owner);
  }
  async afterInvocation(ticket: AutomationInvocationTicket, result: unknown): Promise<void> {
    const active = this.active.get(ticket.actionId);
    if (!active) return;
    try {
      // Native completion is already known. Persist it before any follow-up
      // observation or journal work that can fail, stall, or be interrupted.
      // Keep ownership until those steps finish so their target stays stable.
      await active.lease.markSettled();
      if (!active.readOnly && result && typeof result === 'object' && (result as { isError?: boolean }).isError) throw new Error('Driver reported an error; action outcome is unknown');
      active.signal.throwIfAborted();
      await active.lease.assertOwned();
      const observation = active.readOnly ? undefined : await this.observe({ ...active.invocation, refreshReferences: false, allowMissingTarget: true }, active.signal);
      this.assertOwner(active.owner);
      if (observation) {
        if (active.action.target && observation.target !== active.action.target) throw new Error('动作后的观察目标已变化，请回到原目标核验结果');
        active.action.observationHash = hash(observation);
        active.action.target = observation.target;
        if (observation.targetMissing) {
          throw new Error('原生调用已返回，原目标已不存在；请只读核验关闭结果后决定下一步，不能重放动作');
        }
      }
      active.action.status = 'observed'; active.action.updatedAt = new Date().toISOString();
      if (!active.readOnly) active.journal.record(active.action);
      else {
        const unknowns = active.journal.read().actions.filter(item => this.needsRecoveryObservation(item) && item.serverName === active.invocation.serverName);
        if (unknowns.length) {
          // A failed native read is not proof, except independently verified absence of its original target.
          const fresh = await this.observe({ ...active.invocation, allowMissingTarget: true, refreshReferences: false }, active.signal).catch(() => undefined);
          active.signal.throwIfAborted();
          this.assertOwner(active.owner);
          const failedRead = result && typeof result === 'object' && (result as { isError?: boolean }).isError === true;
          if (fresh && (!failedRead || fresh.targetMissing)) {
            for (const unknown of unknowns) {
              if (!unknown.target || unknown.target === fresh.target) this.recoveryObservations.set(unknown.actionId, { runId: active.owner.runId, hash: hash(fresh) });
            }
            this.notifyStatus(active.owner);
          }
        }
      }
      if (!active.readOnly) this.notifyStatus(active.owner);
    } catch (error) { await this.failInvocation(ticket, error, { settled: true }); throw error; }
    finally { await ticket.release(); }
  }
  async failInvocation(ticket: AutomationInvocationTicket, _error: unknown, options: { settled: boolean } = { settled: false }): Promise<void> {
    const active = this.active.get(ticket.actionId);
    if (!active) return;
    try {
      if (!active.readOnly) {
        // Connection/permit/preparation failures never reached the native call.
        // Only a dispatched call without a final response retains ownership.
        if (active.phase !== 'dispatched' || options.settled) await active.lease.markSettled();
        else await active.lease.markUncertain();
        active.action.status = active.phase === 'dispatched' ? 'unknown' : 'cancelled';
        active.action.updatedAt = new Date().toISOString();
        if (active.journal.read().actions.some(item => item.actionId === active.action.actionId)) active.journal.record(active.action);
        this.notifyStatus(active.owner);
      }
    } finally { await ticket.release(); }
  }
  private needsRecoveryObservation(action: AutomationAction): boolean {
    return ['unknown', 'dispatched'].includes(action.status)
      && this.recoveryObservations.get(action.actionId)?.runId !== this.deps.getOwner().runId;
  }
  resetSession(): void {
    delete this.availability.setupRequest;
    this.sessionController.abort(new Error('Automation runtime reset'));
    this.sessionController = new AbortController();
    for (const invocation of this.active.values()) invocation.controller.abort(new Error('Automation runtime reset'));
    this.recoveryObservations.clear();
    this.admittedRuns.clear();
  }
  async shutdown(): Promise<void> {
    if (this.hostMonitor) clearInterval(this.hostMonitor);
    this.hostMonitor = undefined;
    this.resetSession();
  }
}

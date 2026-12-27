import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { win32 } from 'node:path';
const mocks = vi.hoisted(() => ({ exec: vi.fn(), realpath: vi.fn(), stat: vi.fn() }));
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: mocks.exec }) };
});
vi.mock('node:fs/promises', () => ({ realpath: mocks.realpath, stat: mocks.stat }));
import { ensureWindowsDriverAutostart, WINDOWS_CUA_PIPE, WINDOWS_CUA_TASK_NAME } from '../../src/automation/windows-driver.ts';

const command = String.raw`C:\用户 空格\$(whoami)&data\cua-driver.exe`;
const sid = 'S-1-5-21-1-2-3-1001';
const args = `serve --permission-mode standard --grant existing-profile --socket "${WINDOWS_CUA_PIPE}"`;
function task(path = command) {
  return { author: 'HogAgent', description: `HogAgent managed Cua Driver v1; user=${sid}`, userId: sid,
    logonType: 3, runLevel: 0, actionCount: 1, actionType: 0, command: path, arguments: args, directory: win32.dirname(path),
    triggerCount: 1, triggerType: 9, triggerUser: sid, enabled: true, state: 3, fingerprint: 'a'.repeat(64) };
}
function host(patch: object = {}) { return { sid, activeSessions: [2], task: null, pipeExists: false, drivers: [], ...patch }; }
function inspect(value: object) { mocks.exec.mockResolvedValueOnce({ stdout: JSON.stringify(value), stderr: '' }); }
function script(index: number) { return Buffer.from(mocks.exec.mock.calls[index]![1][4], 'base64').toString('utf16le'); }

describe('Windows managed interactive Cua startup (no native execution)', () => {
  const nativeProcess = process;
  beforeEach(() => {
    vi.stubGlobal('process', Object.defineProperty(Object.create(nativeProcess), 'platform', { value: 'win32' }));
    vi.stubEnv('SystemRoot', String.raw`C:\Windows`);
    mocks.realpath.mockReset().mockImplementation(async (path: string) => path);
    mocks.stat.mockReset().mockResolvedValue({ isFile: () => true });
    mocks.exec.mockReset().mockResolvedValue({ stdout: JSON.stringify({ status: 'configured' }), stderr: '' });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('registers an InteractiveToken, least-privilege executable action with paths only in environment values', async () => {
    inspect(host());
    expect(await ensureWindowsDriverAutostart(command)).toEqual({ status: 'configured' });
    expect(mocks.exec).toHaveBeenCalledTimes(2);
    const apply = script(1);
    expect(apply).toContain("$taskName = '" + WINDOWS_CUA_TASK_NAME + "'");
    expect(apply).toContain('$definition.Principal.LogonType = 3');
    expect(apply).toContain('$definition.Principal.RunLevel = 0');
    expect(apply).toContain('$trigger.UserId = $sid');
    expect(apply).toContain('$action.Path = $command');
    expect(apply).toContain('--grant existing-profile');
    expect(apply).not.toContain(command);
    expect(apply).not.toMatch(/Stop-Process|Stop-ScheduledTask|schtasks.*\/End|ExecutionPolicy Bypass|RegisterTaskDefinition.*6,/);
    expect(mocks.exec.mock.calls[1]![2]).toMatchObject({ windowsHide: true, timeout: 30_000, env: {
      HOGAGENT_CUA_TASK_COMMAND: command, HOGAGENT_CUA_TASK_SID: sid, HOGAGENT_CUA_TASK_FINGERPRINT: '',
    } });
    expect(mocks.exec.mock.calls[1]![2].shell).toBeUndefined();
  });

  it('allows a same-account service/SSH caller when WTS verifies one active interactive desktop', async () => {
    inspect(host({ callerSessionId: 0 }));
    expect((await ensureWindowsDriverAutostart(command)).status).toBe('configured');
    expect(script(0)).toContain('[HogAgentInteractiveSessions]::ForUser($sid)');
    expect(script(0)).not.toContain('[Diagnostics.Process]::GetCurrentProcess().SessionId');
  });
  it('accepts a Windows Entra user SID instead of assuming only local/domain SIDs', async () => {
    inspect(host({ sid: 'S-1-12-1-10-20-30-40' }));
    expect((await ensureWindowsDriverAutostart(command)).status).toBe('configured');
  });
  it.each([{ activeSessions: [] }, { activeSessions: [2, 3] }, { activeSessions: [0] }, { sid: 'S-1-5-18' }])('refuses unavailable or ambiguous interactive ownership %o', async patch => {
    inspect(host(patch)); expect((await ensureWindowsDriverAutostart(command)).status).toBe('unavailable'); expect(mocks.exec).toHaveBeenCalledOnce();
  });
  it.each([{ author: 'Cua Driver' }, { description: 'User task' }, { userId: 'S-1-5-18' }, { runLevel: 1 }, { logonType: 1 }, { arguments: 'serve' }, { actionCount: 2 }, { triggerUser: 'other' }, { triggerType: 8 }])('never overwrites a foreign or modified task %o', async patch => {
    inspect(host({ task: { ...task(), ...patch } }));
    expect((await ensureWindowsDriverAutostart(command)).reason).toContain('not be overwritten'); expect(mocks.exec).toHaveBeenCalledOnce();
  });
  it('updates only an idle verified HogAgent task when installation moves and rechecks the original task fingerprint', async () => {
    inspect(host({ task: task(String.raw`C:\old installed\cua-driver.exe`) }));
    expect((await ensureWindowsDriverAutostart(command)).status).toBe('configured');
    expect(mocks.exec.mock.calls[1]![2].env.HOGAGENT_CUA_TASK_FINGERPRINT).toBe('a'.repeat(64));
    expect(script(1)).toContain('(TaskFingerprint $task) -ne $expected');
    expect(script(1)).toContain('$flags = if ($expected) { 4 } else { 2 }');
  });
  it.each([
    { pipeExists: true },
    { drivers: [{ path: command, sessionId: 2 }] },
    { task: { ...task(String.raw`C:\old installed\cua-driver.exe`), state: 4 }, pipeExists: true },
    { task: { ...task(), state: 2 } },
  ])('does not stop or replace an existing driver %o', async patch => {
    inspect(host(patch)); expect((await ensureWindowsDriverAutostart(command)).status).toBe('unavailable'); expect(mocks.exec).toHaveBeenCalledOnce();
  });
  it('leaves the matching HogAgent task already running on the verified desktop untouched', async () => {
    inspect(host({ task: { ...task(), state: 4 }, pipeExists: true, drivers: [{ path: command, sessionId: 2 }] }));
    expect(await ensureWindowsDriverAutostart(command)).toEqual({ status: 'configured' }); expect(mocks.exec).toHaveBeenCalledOnce();
  });
  it('surfaces Scheduler ownership/permission errors without treating them as a missing task', async () => {
    inspect({ error: 'Access denied querying task' });
    expect(await ensureWindowsDriverAutostart(command)).toEqual({ status: 'unavailable', reason: 'Access denied querying task' }); expect(mocks.exec).toHaveBeenCalledOnce();
  });
  it('reports a registration race rather than overwriting the newly appeared task', async () => {
    inspect(host()); inspect({ error: 'The existing startup task changed; it will not be overwritten' });
    expect((await ensureWindowsDriverAutostart(command)).reason).toContain('not be overwritten');
  });
  it('passes cancellation to native execution and propagates cancellation rather than reporting configured', async () => {
    const controller = new AbortController();
    mocks.exec.mockImplementationOnce(async () => { controller.abort(new Error('installation disabled')); throw new Error('aborted process'); });
    await expect(ensureWindowsDriverAutostart(command, controller.signal)).rejects.toThrow('installation disabled');
    expect(mocks.exec.mock.calls[0]![2].signal).toBe(controller.signal);
  });
  it.each(['relative\\cua-driver.exe', String.raw`C:\driver.cmd`])('rejects non-executable or relative input %s', async path => {
    expect((await ensureWindowsDriverAutostart(path)).status).toBe('unavailable'); expect(mocks.exec).not.toHaveBeenCalled();
  });
});

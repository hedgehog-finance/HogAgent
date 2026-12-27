import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

interface LeaseRecord { pid: number; token: string; expiresAt: number; activeCall?: boolean; uncertain?: boolean; controllerPids?: number[] }
export interface DesktopLease { assertOwned(): Promise<void>; markDispatched(pids?: number[]): Promise<void>; markSettled(): Promise<void>; markUncertain(): Promise<void>; release(): Promise<void> }
const LEASE_MS = 30_000;
const wait = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 100);
  signal.addEventListener('abort', abort, { once: true });
});
function processIsDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
function controllersStopped(record: LeaseRecord): boolean {
  return (record.controllerPids ?? []).every(pid => processIsDead(pid));
}
function parseRecord(text: string): LeaseRecord {
  const record = JSON.parse(text) as LeaseRecord;
  if (!record || !Number.isSafeInteger(record.pid) || record.pid < 1 || typeof record.token !== 'string' || !record.token
    || !Number.isFinite(record.expiresAt) || typeof record.expiresAt !== 'number'
    || record.activeCall !== undefined && typeof record.activeCall !== 'boolean'
    || record.uncertain !== undefined && typeof record.uncertain !== 'boolean'
    || record.controllerPids !== undefined && (!Array.isArray(record.controllerPids) || !record.controllerPids.every(pid => Number.isSafeInteger(pid) && pid > 0))) {
    throw new Error('Invalid desktop lease owner');
  }
  return record;
}
export function desktopLeaseRecoveryReason(directory: string): string | undefined {
  try {
    const record = parseRecord(readFileSync(join(directory, 'owner.json'), 'utf8'));
    if (record.uncertain || record.activeCall && processIsDead(record.pid)) return '旧原生调用未确认停止。先停止旧 Hog/MCP 控制进程并重启 Driver，人工核实现场后按恢复文档处理；不能仅删除锁或重新安装后继续';
    if (processIsDead(record.pid) && !controllersStopped(record)) return '旧 Hog 进程已退出，但 MCP 控制进程仍未确认停止；停止旧控制进程后再恢复';
  } catch {
    try { lstatSync(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; }
    return '无法核实桌面锁持有方；保留锁并按恢复文档检查旧控制进程与锁记录，不能直接接管';
  }
  return undefined;
}

/** Expiration alone never authorizes takeover from a live or unverifiable owner. */
export async function acquireDesktopLease(directory: string, signal: AbortSignal): Promise<DesktopLease> {
  const ownerPath = join(directory, 'owner.json');
  const token = randomUUID();
  const read = async (): Promise<LeaseRecord | undefined> => {
    try { return parseRecord(await readFile(ownerPath, 'utf8')); } catch { return undefined; }
  };
  for (;;) {
    signal.throwIfAborted();
    try { await mkdir(directory, { mode: 0o700 }); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const previous = await read();
      if (previous?.uncertain || previous?.activeCall && processIsDead(previous.pid)) throw new Error('旧桌面调用可能仍在执行；只允许观察，确认旧 controller/Driver 调用停止后才能修复锁');
      if (previous && processIsDead(previous.pid) && !controllersStopped(previous)) throw new Error('旧 MCP 控制进程尚未停止，不能接管桌面');
      if (previous && previous.expiresAt < Date.now() && processIsDead(previous.pid) && controllersStopped(previous)) {
        // Claim recovery inside this particular directory before re-reading.
        // Concurrent reapers must not rename a newly acquired owner's lease.
        const claim = join(directory, 'reclaim');
        let claimed = false;
        let moved = false;
        try {
          await mkdir(claim); claimed = true;
          const current = await read();
          if (current?.token === previous.token && !current.activeCall && !current.uncertain && current.expiresAt < Date.now() && processIsDead(current.pid) && controllersStopped(current)) {
            const retired = `${directory}.retired-${token}`;
            await rename(directory, retired); moved = true;
            await rm(retired, { recursive: true, force: true });
          }
        } catch (error) {
          if (!['ENOENT', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        } finally { if (claimed && !moved) await rm(claim, { recursive: true, force: true }); }
        if (moved) continue;
      }
      await wait(signal);
    }
  }
  let released = false;
  let releasing: Promise<void> | undefined;
  let failure: unknown;
  let activeCall = false;
  let uncertain = false;
  let controllerPids: number[] = [];
  const record = (): LeaseRecord => ({ pid: process.pid, token, expiresAt: Date.now() + LEASE_MS, activeCall, uncertain, controllerPids });
  try {
    await writeFile(ownerPath, JSON.stringify(record()), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    // mkdir was exclusive and no native call has been sent. A failed/partial
    // initial write must not strand an ownerless directory forever.
    let current: { token?: unknown } | undefined;
    try { current = JSON.parse(await readFile(ownerPath, 'utf8')); } catch { /* Own partial initial write. */ }
    if (!current || current.token === token) await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const assertOwned = async () => {
    if (released || failure) throw new Error('Desktop ownership was lost; observe again before continuing');
    const current = await read();
    if (current?.token !== token || current.expiresAt < Date.now()) throw new Error('Desktop lease expired or changed');
  };
  let writes = Promise.resolve();
  const persist = async () => {
    const temporary = `${ownerPath}.${token}.tmp`;
    await writeFile(temporary, JSON.stringify(record()), { mode: 0o600 });
    await rename(temporary, ownerPath);
  };
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const next = writes.then(operation);
    writes = next.catch(error => { failure = error; });
    return next;
  };
  const timer = setInterval(() => {
    void enqueue(async () => {
      if (released) return;
      await assertOwned();
      await persist();
    }).catch(() => {});
  }, 5_000);
  timer.unref();
  return {
    assertOwned,
    markDispatched(pids = []) { return enqueue(async () => { await assertOwned(); activeCall = true; controllerPids = pids.filter(pid => Number.isSafeInteger(pid) && pid > 0); await persist(); }); },
    markSettled() { return enqueue(async () => {
      // A confirmed native response can settle an expired lease that still
      // belongs to us; expiration must never prevent releasing an idle owner.
      if (released || (await read())?.token !== token) throw new Error('Desktop ownership changed');
      activeCall = false; uncertain = false; await persist();
    }); },
    markUncertain() { return enqueue(async () => { if (released) return; uncertain = true; activeCall = true; if ((await read())?.token === token) await persist(); }); },
    release() {
      // Share one queued cleanup across overlapping failure/finally paths.
      // Two independent removals could otherwise delete a successor's lock.
      if (!releasing) {
        clearInterval(timer);
        releasing = enqueue(async () => {
          released = true;
          if (!activeCall && !uncertain && (await read())?.token === token) {
            // Detach settled ownership atomically. A partial recursive cleanup
            // must not leave an ownerless/live-owner lock blocking later runs.
            const retired = `${directory}.retired-${token}`;
            await rename(directory, retired);
            await rm(retired, { recursive: true, force: true });
          }
        });
      }
      return releasing;
    },
  };
}

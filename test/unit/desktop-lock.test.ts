import { mkdtempSync, existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { acquireDesktopLease, desktopLeaseRecoveryReason, type DesktopLease } from '../../src/automation/desktop-lock.ts';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile), rm: vi.fn(actual.rm) };
});

let root: string;
let directory: string;
const leases: DesktopLease[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hog-desktop-lease-'));
  directory = join(root, 'desktop.lock');
  vi.clearAllMocks();
});
afterEach(async () => {
  for (const lease of leases.splice(0)) await lease.release();
  rmSync(root, { recursive: true, force: true });
});
async function acquire() {
  const lease = await acquireDesktopLease(directory, AbortSignal.timeout(1000));
  leases.push(lease);
  return lease;
}

describe('desktop lease failure cleanup', () => {
  it.each(['{', 'null', JSON.stringify({ pid: process.pid, token: 'owner', expiresAt: Date.now(), controllerPids: 'invalid' })])('reports unreadable or malformed ownership without permitting takeover: %s', async record => {
    mkdirSync(directory);
    writeFileSync(join(directory, 'owner.json'), record);
    expect(desktopLeaseRecoveryReason(directory)).toMatch(/无法核实/);
    await expect(acquireDesktopLease(directory, AbortSignal.timeout(40))).rejects.toThrow();
    expect(readFileSync(join(directory, 'owner.json'), 'utf8')).toBe(record);
  });
  it('removes a partially initialized lock after writing owner.json fails', async () => {
    vi.mocked(fs.writeFile).mockImplementationOnce(async (path, _data, options) => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      await actual.writeFile(path, '{', options);
      throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    });
    await expect(acquire()).rejects.toThrow('Disk full');
    expect(existsSync(directory)).toBe(false);
    await (await acquire()).assertOwned();
  });

  it('does not clean up initialization failure if a different owner has appeared', async () => {
    vi.mocked(fs.writeFile).mockImplementationOnce(async (path, _data, options) => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      await actual.writeFile(path, JSON.stringify({ token: 'different-owner' }), options);
      throw Object.assign(new Error('Already exists'), { code: 'EEXIST' });
    });
    await expect(acquire()).rejects.toThrow('Already exists');
    expect(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')).token).toBe('different-owner');
    expect(fs.rm).not.toHaveBeenCalled();
  });

  it('runs overlapping releases once so a second cleanup cannot remove the next owner', async () => {
    const lease = await acquire();
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let removalStarted!: () => void;
    const started = new Promise<void>(resolve => { removalStarted = resolve; });
    let finishRemoval!: () => void;
    const finishing = new Promise<void>(resolve => { finishRemoval = resolve; });
    vi.mocked(fs.rm).mockImplementationOnce(async (path, options) => {
      await actual.rm(path, options);
      removalStarted();
      await finishing;
    });
    const first = lease.release();
    const second = lease.release();
    try {
      await started;
      await (await acquire()).assertOwned();
    } finally { finishRemoval(); }
    await Promise.all([first, second]);
    expect(vi.mocked(fs.rm)).toHaveBeenCalledTimes(1);
    await leases.at(-1)!.assertOwned();
  });

  it('clears uncertainty only after confirmed settlement on the same lease', async () => {
    const lease = await acquire();
    await lease.markDispatched([process.pid]);
    await lease.markUncertain();
    await lease.markSettled();
    expect(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: false, uncertain: false });
    await lease.release();
    expect(existsSync(directory)).toBe(false);
  });

  it('does not strand desktop ownership when retired-file cleanup fails', async () => {
    const lease = await acquire();
    vi.mocked(fs.rm).mockRejectedValueOnce(Object.assign(new Error('Cleanup denied'), { code: 'EACCES' }));
    await expect(lease.release()).rejects.toThrow('Cleanup denied');
    leases.splice(leases.indexOf(lease), 1);
    // The completed owner must already be detached before recursive cleanup.
    expect(existsSync(directory)).toBe(false);
    await (await acquire()).assertOwned();
  });

  it('does not revive a released uncertain lease or alter a successor owner', async () => {
    const lease = await acquire();
    await lease.markDispatched([process.pid]);
    await lease.markUncertain();
    await lease.release();
    await expect(lease.markSettled()).rejects.toThrow('ownership changed');
    expect(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: true, uncertain: true });
    // Simulate explicit operator recovery; stale callbacks must not alter it.
    rmSync(directory, { recursive: true });
    const next = await acquire();
    await lease.markUncertain();
    await lease.release();
    await expect(lease.markSettled()).rejects.toThrow('ownership changed');
    await next.assertOwned();
    expect(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8'))).toMatchObject({ activeCall: false, uncertain: false });
  });
});

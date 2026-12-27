import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebAutomationSessionStore, type RecoverableWebSession } from '../../src/automation/web-sessions.ts';
import * as privateJson from '../../src/mcp/config.ts';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hog-web-recovery-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });
const entry = (connectionId: string, sessionId = 'business-session'): RecoverableWebSession => ({ connectionId, sessionId, user: 'default', workspace: join(root, 'workspace'), mode: 'standard', updatedAt: new Date().toISOString() });

it('isolates corrupt or mismatched recovery entries without discarding evidence', () => {
  const store = new WebAutomationSessionStore(root);
  store.put(entry('valid'));
  const damaged = join(root, `${createHash('sha256').update('damaged').digest('hex')}.json`);
  const mismatch = join(root, `${createHash('sha256').update('other').digest('hex')}.json`);
  writeFileSync(damaged, '{broken');
  const mismatched = JSON.stringify(entry('valid'));
  writeFileSync(mismatch, mismatched);
  expect(store.list()).toMatchObject([{ connectionId: 'valid' }]);
  expect(readFileSync(damaged, 'utf8')).toBe('{broken');
  expect(readFileSync(mismatch, 'utf8')).toBe(mismatched);
});

it('keeps independent child writers in separate connection records', async () => {
  const stores = Array.from({ length: 20 }, () => new WebAutomationSessionStore(root));
  await Promise.all(stores.map(async (store, index) => { await Promise.resolve(); store.put(entry(`connection-${index}`)); }));
  expect(new WebAutomationSessionStore(root).list().map(item => item.connectionId).sort()).toEqual(stores.map((_, index) => `connection-${index}`).sort());
});
it('does not restore a stopped connection on a late write and permits a deliberate new run', () => {
  const parent = new WebAutomationSessionStore(root), child = new WebAutomationSessionStore(root);
  child.put(entry('connection-a')); parent.remove('connection-a'); child.put(entry('connection-a'));
  expect(parent.list()).toEqual([]);
  parent.start('connection-a'); child.put(entry('connection-a', 'new-business'));
  expect(parent.list()).toMatchObject([{ connectionId: 'connection-a', sessionId: 'new-business' }]);
});
it('keeps cancellation when it races between a child admission check and atomic write', () => {
  const parent = new WebAutomationSessionStore(root), child = new WebAutomationSessionStore(root);
  const write = privateJson.writePrivateMcpJson;
  let stopped = false;
  vi.spyOn(privateJson, 'writePrivateMcpJson').mockImplementation((path, data) => {
    if (!stopped && !(data as { stopped?: boolean }).stopped) { stopped = true; parent.remove('connection-a'); }
    return write(path, data);
  });
  child.put(entry('connection-a'));
  expect(stopped).toBe(true);
  expect(parent.list()).toEqual([]);
});

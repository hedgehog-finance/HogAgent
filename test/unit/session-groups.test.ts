import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { editSessionGroup, groupGatewaySession, sessionGroups } from '../../src/session-groups.ts';
import { getSessionsDir } from '../../src/config.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hog groups '));
  vi.stubEnv('HOGAGENT_USER_DIR', home);
  vi.stubEnv('HOGAGENT_GATEWAY_MANAGED', '1');
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it('keeps user groups and native histories separate, including explicit ungrouping on resume', async () => {
  const user = 'one';
  const edit = (input: object) => editSessionGroup(user, 'now', { ...input });
  groupGatewaySession(user, 'history');
  groupGatewaySession(user, 'now');
  await Promise.resolve();
  const snapshot = () => sessionGroups(user, ['history', 'now']);
  const { groups, membership } = snapshot();
  expect(groups.map(g => g.name)).toEqual(['Hedgehog-GW']);
  expect(membership).toEqual({ now: groups[0]!.id, history: groups[0]!.id });
  expect(sessionGroups('two', ['now']).groups).toEqual([]);
  const history = join(getSessionsDir(user), 'history.jsonl');
  writeFileSync(history, 'preserve');
  await edit({ operation: 'create', name: ' 选股 ' });
  await expect(edit({ operation: 'create', name: '选股' })).rejects.toThrow('invalid_name');
  const group_id = snapshot().groups[1]!.id;
  await edit({ operation: 'rename', group_id, name: '研报' });
  await edit({ operation: 'move', group_id, session_id: 'history' });
  expect(snapshot().membership.history).toBe(group_id);
  expect(snapshot().groups[1]!.name).toBe('研报');
  await expect(edit({ operation: 'move', group_id, session_id: '../escape' })).rejects.toThrow();
  await edit({ operation: 'delete', group_id });
  await edit({ operation: 'move', group_id: null, session_id: 'now' });
  groupGatewaySession(user, 'now');
  await Promise.resolve();
  expect(snapshot().membership).toEqual({ now: '', history: '' });
  expect(readFileSync(history, 'utf8')).toBe('preserve');
});

it('does not enroll standalone sessions and degrades without rewriting damaged metadata', async () => {
  vi.stubEnv('HOGAGENT_GATEWAY_MANAGED', '0');
  groupGatewaySession('one', 'local');
  await Promise.resolve();
  expect(sessionGroups('one', ['local']).groups).toEqual([]);
  const dir = getSessionsDir('one');
  mkdirSync(dir, { recursive: true });
  const bad = join(dir, '.session-groups.json');
  writeFileSync(bad, 'broken');
  vi.stubEnv('HOGAGENT_GATEWAY_MANAGED', '1');
  groupGatewaySession('one', 'gateway');
  await Promise.resolve();
  expect(sessionGroups('one', ['gateway'])).toEqual({ groups: [], membership: {} });
  expect(readFileSync(bad, 'utf8')).toBe('broken');
});

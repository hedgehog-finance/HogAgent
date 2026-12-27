import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getSessionsDir } from './config.ts';
import { isSafeSessionId } from './utils/session-id.ts';

interface Group { id: string; name: string }
interface Groups { groups: Group[]; membership: Record<string, string> }
const gatewayName = 'Hedgehog-GW';
const fileName = '.session-groups.json';

function read(dir: string): Groups {
  const path = join(dir, fileName);
  if (!existsSync(path)) return { groups: [], membership: Object.create(null) };
  const data: Groups = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(data.groups) || data.groups.some(g => !g?.id || typeof g.name !== 'string')
    || !data.membership || typeof data.membership !== 'object' || Array.isArray(data.membership)) {
    throw new Error('Invalid session groups');
  }
  data.membership = Object.assign(Object.create(null), data.membership);
  return data;
}

// Native processes share this user's directory. Serialize short read/modify/rename
// commits without waiting on a lock in the conversation or holding it across awaits.
async function update(dir: string, change: (state: Groups) => boolean): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, fileName);
  const lock = path + '.lock';
  for (let attempt = 0; ; attempt++) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 15) throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 60_000) unlinkSync(lock);
      } catch { /* competing writer released it */ }
      await delay(20 + attempt * 4);
    }
  }
  const temp = path + '.' + randomUUID();
  try {
    const state = read(dir);
    if (!change(state)) return;
    writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* already published */ }
    unlinkSync(lock);
  }
}

export function sessionGroups(user: string | undefined, ids: string[]): Groups {
  try {
    const { groups, membership } = read(getSessionsDir(user));
    return { groups, membership: Object.fromEntries(ids.filter(id => Object.hasOwn(membership, id)).map(id => [id, membership[id]!])) };
  } catch { return { groups: [], membership: {} }; }
}

export function groupGatewaySession(user: string | undefined, sessionId: string): void {
  if (process.env.HOGAGENT_GATEWAY_MANAGED !== '1') return;
  void Promise.resolve().then(() => update(getSessionsDir(user), state => {
    // Respect explicit regrouping (including removal) on later resumes.
    if (Object.hasOwn(state.membership, sessionId)) return false;
    let group = state.groups.find(g => g.name === gatewayName);
    if (!group) {
      group = { id: randomUUID(), name: gatewayName };
      state.groups.push(group);
    }
    state.membership[sessionId] = group.id;
    return true;
  })).catch(() => { /* Sidebar metadata is optional. Never interrupt a native session. */ });
}

export async function editSessionGroup(user: string | undefined, current: string, command: Record<string, unknown>): Promise<void> {
  const dir = getSessionsDir(user);
  await update(dir, state => {
    const { operation, name, group_id: id, session_id: session } = command;
    const group = state.groups.find(g => g.id === id);
    if (operation === 'create' || operation === 'rename') {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\u0000-\u001f]/.test(name)
        || state.groups.some(g => g.name === name.trim() && (operation === 'create' || g !== group))) {
        throw new Error('invalid_name');
      }
      if (operation === 'create') state.groups.push({ id: randomUUID(), name: name.trim() });
      else if (group) group.name = name.trim();
      else throw new Error('missing_group');
    } else if (operation === 'delete' && group) {
      state.groups = state.groups.filter(g => g !== group);
      for (const [key, value] of Object.entries(state.membership)) if (value === id) state.membership[key] = '';
    } else if (operation === 'move' && (id === null || group)) {
      if (!isSafeSessionId(session) ||
        (session !== current && !existsSync(join(dir, session + '.jsonl')))) throw new Error('missing_session');
      state.membership[session] = group?.id ?? '';
    } else throw new Error('invalid_operation');
    return true;
  });
}

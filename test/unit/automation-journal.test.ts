import { mkdtempSync, mkdirSync, rmSync, symlinkSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AutomationJournal } from '../../src/automation/journal.ts';

let root: string;
let journal: AutomationJournal;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hog-automation-journal-'));
  journal = new AutomationJournal({ sessionId: 'session', runId: 'run', sessionTaskDir: root });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('does not treat a dangling recovery-journal symlink as a fresh session', () => {
  mkdirSync(join(root, '.hedgehog'));
  symlinkSync(join(root, 'missing-journal.json'), journal.path);
  expect(() => journal.read()).toThrow(/symbolic link/);
  expect(() => journal.update(() => {})).toThrow(/symbolic link/);
  expect(lstatSync(journal.path).isSymbolicLink()).toBe(true);
});

it('still creates a journal for a genuinely new session', () => {
  expect(journal.read().actions).toEqual([]);
  journal.update(() => {});
  expect(journal.read().sessionId).toBe('session');
});

it.each([false, true])('rejects a linked control directory even when its journal is absent (target exists: %s)', exists => {
  const target = join(root, 'linked-control');
  if (exists) mkdirSync(target);
  symlinkSync(target, join(root, '.hedgehog'));
  expect(() => journal.read()).toThrow();
  expect(lstatSync(join(root, '.hedgehog')).isSymbolicLink()).toBe(true);
});

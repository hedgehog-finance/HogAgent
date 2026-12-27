import { afterEach, expect, it } from 'vitest';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it('removes retired build artifacts without touching other extensions, workspace Skills or user configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'hogagent-retired-build-')); roots.push(root);
  const files = [
    'dist/src/extensions/memory/index.js', 'dist/src/extensions/memory/index.d.ts',
    ...['extensions/memory', 'skills/tech-indicators'].flatMap(name =>
      ['js', 'js.map', 'd.ts', 'd.ts.map'].map(suffix => `dist/test/${name}.test.${suffix}`)),
  ];
  const retained = ['dist/src/extensions/external-mcp/index.js', 'src/extensions/custom/index.ts', '.hogagent/hogagent.json', '.hogagent/skills/tech-indicators/SKILL.md'];
  for (const file of [...files, ...retained]) { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), 'fixture'); }
  mkdirSync(join(root, 'scripts')); cpSync('scripts/clean-retired-build.mjs', join(root, 'scripts/clean-retired-build.mjs'));
  for (let i = 0; i < 2; i++) {
    const result = spawnSync(process.execPath, ['scripts/clean-retired-build.mjs'], { cwd: root, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    for (const file of files) expect(existsSync(join(root, file))).toBe(false);
    for (const file of retained) expect(readFileSync(join(root, file), 'utf8')).toBe('fixture');
  }
});

const protocolFiles = ['generated-contracts.ts', 'chat-message.ts'].map(name => join('src', 'protocol', name));

it.each(protocolFiles)('checks and regenerates contracts in a checkout with no sibling projects (%s)', contract => {
  const root = mkdtempSync(join(tmpdir(), 'hogagent-standalone-build-'));
  roots.push(root);
  for (const dir of ['scripts', 'src/protocol', 'src/artifacts', 'src/media']) mkdirSync(join(root, dir), { recursive: true });
  for (const file of ['contracts', 'scripts/generate-contracts.mjs', ...protocolFiles, 'src/artifacts/artifact-file-facts.ts', 'src/media/media-input.ts']) {
    cpSync(file, join(root, file), { recursive: true });
  }
  const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/generate-contracts.mjs', ...args], { cwd: root, encoding: 'utf8' });
  const first = run('--check');
  expect(first.status, first.stderr).toBe(0);
  const generated = join(root, contract);
  const expected = readFileSync(generated, 'utf8');
  writeFileSync(generated, '// stale\n');
  const stale = run('--check');
  expect(stale.status).not.toBe(0);
  expect(stale.stderr).toContain(contract);
  expect(run().status).toBe(0);
  expect(readFileSync(generated, 'utf8')).toBe(expected);
  expect(run('--check').status).toBe(0);
});

it('initializes standalone workspace rules using only HogAgent modules, without any Gateway files', () => {
  const root = mkdtempSync(join(tmpdir(), 'hogagent-standalone-rules-'));
  roots.push(root);
  for (const file of ['workspace-instructions.ts', 'standalone-agents-template.ts']) {
    cpSync(join('src', file), join(root, file));
  }
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', "import { ensureStandaloneAgents } from './workspace-instructions.ts'; ensureStandaloneAgents('./workspace');"], {
    cwd: root, encoding: 'utf8', env: { ...process.env, HOGAGENT_GATEWAY_MANAGED: '' },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, 'workspace', 'AGENTS.md'), 'utf8')).toContain('# HogAgent Workspace Rules');
});

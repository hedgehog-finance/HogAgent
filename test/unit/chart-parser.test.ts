import { afterEach, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createStandaloneParser() {
  const root = mkdtempSync(join(tmpdir(), 'hogagent-chart-parser-'));
  roots.push(root);
  const checkout = join(root, 'hogagent');
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  writeFileSync(join(checkout, 'package.json'), '{"type":"module"}');
  for (const file of ['chart-data.js', 'markdownFence.js']) {
    cpSync(join('scripts', file), join(checkout, 'scripts', file));
  }
  return checkout;
}

it('imports generated browser modules without TypeScript or sibling frontend files', () => {
  const checkout = createStandaloneParser();
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {
      extractBriefingChartDataMap,
      findBriefingChartDataSection,
      readBriefingChartDataFooter,
    } from './scripts/chart-data.js';

    const chart = JSON.stringify({ option: { series: [{ type: 'line', data: [1, 2] }] } });
    const examples = [
      '\x60[图表数据]\x60',
      '\x60\x60\x60md\\n[图表数据]\\n{图9}: ' + chart + '\\n\x60\x60\x60',
    ].join('\\n\\n');
    assert.equal(findBriefingChartDataSection(examples), null);
    assert.deepEqual(extractBriefingChartDataMap(examples), {});

    const later = '后续正文\\n{图2}: ' + chart;
    const source = examples + '\\n\\n正文 {图1}\\n\\n[图表数据]\\n- {图1}: ' + chart + ' 收入变化\\n\\n' + later;
    const footer = readBriefingChartDataFooter(source);
    assert.ok(footer);
    assert.equal(footer.start, source.lastIndexOf('[图表数据]'));
    assert.deepEqual(Object.keys(footer.chartDataMap), ['{图1}']);
    assert.deepEqual(footer.chartDataMap['{图1}'].option.series[0].data, [1, 2]);
    assert.equal(source.slice(footer.end).trim(), later);
    assert.deepEqual(extractBriefingChartDataMap(source), footer.chartDataMap);
  `], { cwd: checkout, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
});

it('requires both committed parser modules in a standalone checkout', () => {
  const checkout = createStandaloneParser();
  cpSync('scripts/sync-chart-parser.mjs', join(checkout, 'scripts/sync-chart-parser.mjs'));
  symlinkSync(resolve('node_modules'), join(checkout, 'node_modules'), 'junction');
  const check = () => spawnSync(process.execPath, ['scripts/sync-chart-parser.mjs', '--check'], {
    cwd: checkout, encoding: 'utf8',
  });
  const complete = check();
  expect(complete.status, complete.stderr).toBe(0);
  rmSync(join(checkout, 'scripts/markdownFence.js'));
  const missing = check();
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain('markdownFence.js');
});

/** Real WebUI assets, simulated API/RPC; no real Agent, Gateway or LLM calls. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile, mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('../../src/web/public/', import.meta.url));
const out = await mkdtemp(join(tmpdir(), 'hogagent-memory-retirement-'));
const browser = await chromium.launch({ executablePath: process.env.HOGAGENT_BROWSER_EXECUTABLE || undefined, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.memoryTestCommands = [];
    window.WebSocket = class {
      static OPEN = 1; readyState = 1;
      constructor() { setTimeout(() => this.onopen?.(), 0); }
      send(message) {
        const { command } = JSON.parse(message); if (!command) return;
        window.memoryTestCommands.push(command);
        if (command.type === 'save_settings') setTimeout(() => handleRpcEvent({ type: 'settings_saved', success: true, systemConfig: command.systemConfig, builtin_tools: ['read'] }), 0);
      }
      close() {}
    };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'hogagent.test') return route.abort();
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: url.pathname === '/api/users'
      ? { users: [{ id: 'default' }], selectedUser: 'default' } : url.pathname === '/api/user-theme' ? { theme: 'fintech' } : {} });
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    try {
      let body = await readFile(root + path);
      if (path === '/index.html') {
        const token = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`;
        body = Buffer.from(body.toString().replace('<head>', `<head><meta name="hogagent-web-token" content="${token}">`));
      }
      await route.fulfill({ body, contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : path.endsWith('.json') ? 'application/json' : 'text/html' });
    } catch { await route.fulfill({ status: 404 }); }
  });
  await page.goto('http://hogagent.test/');
  await page.evaluate(async () => {
    await userInitialization; await changeLanguage('zh-CN'); setConnectionStatus('connected');
    handleRpcEvent({ type: 'ready', _reconnect: true, capabilities: { builtin_tools: ['read'], systemConfig: {
      memoryEnabled: true, memoryMcpKbUrl: 'http://127.0.0.1:59101/mcp', compressorEnabled: true, compressThreshold: 6000,
    } } });
  });
  await page.locator('#settings-btn').click();
  await page.locator('.settings-tab[data-tab="system"]').click();
  for (const language of ['zh-CN', 'en', 'ja', 'zh-TW']) {
    await page.evaluate(language => changeLanguage(language), language);
    assert.equal(await page.locator('[id*="memory"], [data-i18n*="memory"]').count(), 0);
  }
  await page.evaluate(() => changeLanguage('zh-CN'));
  await page.screenshot({ path: join(out, 'system-settings.png') });
  await page.locator('#save-settings').click();
  const command = await page.evaluate(() => window.memoryTestCommands.find(command => command.type === 'save_settings'));
  assert.equal(command.systemConfig.compressorEnabled, true); assert.equal(command.systemConfig.compressThreshold, 6000);
  for (const key of ['memory', 'memoryEnabled', 'memoryMcpKbUrl']) assert.equal(Object.hasOwn(command.systemConfig, key), false);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, languages: 4, legacyControls: false, savePreservesOtherSettings: true, screenshot: join(out, 'system-settings.png') }));
} finally { await browser.close(); }

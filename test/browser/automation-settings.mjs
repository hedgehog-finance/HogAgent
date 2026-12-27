/** Actual 9108 HTML/CSS/JS; all HTTP, commands and OS results are simulated. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFile, mkdtemp } from 'node:fs/promises';

const root = fileURLToPath(new URL('../../src/web/public/', import.meta.url));
const out = await mkdtemp(join(tmpdir(), 'hogagent-automation-settings-'));
const browser = await chromium.launch({ executablePath: process.env.HOGAGENT_BROWSER_EXECUTABLE || undefined, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(() => {
  const snapshot = { enabled: true, headless: false, desktop: { status: 'permission_required' }, browser: { status: 'available' }, installation: { status: 'available' },
    setup: { host: 'MacBook-Pro-1402.local', platform: 'darwin', consentVersion: '2026-11-02', steps: ['在执行电脑开启 CuaDriver 的辅助功能和屏幕录制。'], canRequestPermissions: true } };
  window.automationTest = { snapshot, commands: [], pending: null,
    emit(patch) { this.snapshot = { ...this.snapshot, ...patch }; handleRpcEvent({ type: 'automation_status', automation: this.snapshot }); },
    complete(patch) { this.snapshot = { ...this.snapshot, ...patch }; handleRpcEvent({ type: 'automation_status', request_id: this.pending.request_id, automation: this.snapshot, config: { enabled: this.snapshot.enabled, headless: this.snapshot.headless } }); this.pending = null; },
  };
  window.WebSocket = class {
    static OPEN = 1; readyState = 1;
    constructor() { setTimeout(() => this.onopen?.(), 0); }
    send(message) {
      const { command } = JSON.parse(message); if (!command) return;
      const test = window.automationTest; test.commands.push(command);
      if (command.type === 'get_automation') setTimeout(() => handleRpcEvent({ type: 'automation_status', request_id: command.request_id, automation: test.snapshot, config: { enabled: test.snapshot.enabled, headless: test.snapshot.headless } }), 0);
      else if (['save_automation', 'check_automation', 'repair_automation', 'request_automation_permissions'].includes(command.type)) test.pending = command;
    }
    close() {}
  };
});
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.hostname !== 'hogagent.test') return route.abort();
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: url.pathname === '/api/users' ? { users: [{ id: 'default' }], selectedUser: 'default' } : url.pathname === '/api/user-theme' ? { theme: 'fintech' } : {} });
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    let body = await readFile(root + path);
    if (path === '/index.html') {
      const token = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`;
      body = Buffer.from(body.toString().replace('<head>', `<head><meta name="hogagent-web-token" content="${token}">`));
    }
    await route.fulfill({ body, contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' : path.endsWith('.png') ? 'image/png' : 'text/html' });
  } catch { await route.fulfill({ status: 404 }); }
});
async function reachable(selector) {
  const result = await page.locator(selector).evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { visible: box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth && !!hit && element.contains(hit), box: { top: box.top, bottom: box.bottom }, hit: hit?.id };
  });
  assert.ok(result.visible, `${selector}: ${JSON.stringify(result)}`);
}
const shot = async name => {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.screenshot({ animations: 'disabled', path: join(out, `${name}.png`) });
};
try {
  await page.goto('http://hogagent.test/');
  await page.evaluate(async () => { await userInitialization; await changeLanguage('zh-CN'); setConnectionStatus('connected'); window.automationTest.emit({}); });
  assert.equal(await page.locator('#automation-guide').isVisible(), false);
  assert.equal(await page.locator('#automation-runtime').isVisible(), false);
  assert.equal(await page.locator('#automation-open').isVisible(), false, 'computer settings must not occupy idle chat');
  for (const [width, height] of [[1280,900], [390,640]]) {
    await page.setViewportSize({width, height});
    await page.locator('#composer-more-menu summary').click();
    await reachable('#automation-open'); await shot(`more-menu-${width}`);
    await page.locator('#automation-open').focus(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#automation-open').isVisible(), false);
    assert.equal(await page.locator('#composer-more-menu summary').evaluate(el => el === document.activeElement), true);
  }
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#composer-more-menu summary').click();
  await page.locator('#automation-open').click();
  assert.equal(await page.locator('#composer-more-menu').evaluate(el => el.open), false);
  assert.equal(await page.evaluate(() => window.automationTest.pending.type), 'check_automation');
  assert.equal(await page.locator('#automation-state').textContent(), '检查中');
  await page.evaluate(() => window.automationTest.complete({}));
  await page.waitForFunction(() => document.querySelector('#automation-enable').hidden);
  assert.equal(await page.locator('.automation-consent').evaluate(el => el.open), false);
  assert.equal(await page.locator('.automation-diagnostics').evaluate(el => el.open), false);
  assert.equal(await page.locator('#automation-host').textContent(), 'MacBook-Pro-1402.local · macOS');
  for (const [width, height, theme] of [[1280, 900, 'fintech'], [1000, 640, 'fintech'], [844, 480, 'fintech'], [390, 740, 'fintech'], [390, 640, 'bloomberg']]) {
    await page.setViewportSize({ width, height });
    await page.locator('.settings-tab[data-tab="system"]').click();
    await page.evaluate(() => window.automationTest.complete({}));
    await page.evaluate(theme => { applyTheme(theme); document.querySelector('#settings-modal .modal-body').scrollTop = 0; document.querySelector('.automation-settings-content').scrollTop = 0; }, theme);
    await reachable('#automation-device-check'); await reachable('#automation-check'); await reachable('#save-settings');
    assert.equal(await page.locator('.automation-settings-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await shot(`mac-${width}x${height}-${theme}`);
  }
  await page.locator('#automation-device-check').click();
  assert.equal(await page.evaluate(() => window.automationTest.pending.type), 'check_automation');
  assert.equal(await page.locator('#automation-device-check').textContent(), '正在检查…');
  await page.evaluate(() => window.automationTest.complete({}));
  assert.equal(await page.locator('#automation-device-check').isEnabled(), true);
  assert.match(await page.locator('#automation-check-result').textContent(), /桌面尚未连接/);
  await page.locator('#automation-device-check').click();
  await page.evaluate(() => window.automationTest.complete({ desktop: { status: 'available' } }));
  assert.equal(await page.locator('#automation-device-guide').isVisible(), false);
  assert.equal(await page.locator('#automation-device-check').isVisible(), false);
  assert.match(await page.locator('#automation-check-result').textContent(), /检查通过/);
  assert.equal(await page.locator('#automation-enable').isVisible(), false);
  await page.locator('#automation-headless').check();
  assert.equal(await page.locator('#automation-enable').isVisible(), true);
  await page.locator('#automation-enable').click();
  assert.deepEqual(await page.evaluate(() => window.automationTest.pending.automation), { enabled: true, headless: true, consentVersion: '2026-11-02' });
  await page.evaluate(() => window.automationTest.complete({ headless: true }));
  assert.equal(await page.locator('#automation-enable').isVisible(), false);
  await page.evaluate(() => window.automationTest.emit({ desktop: { status: 'unavailable' }, setup: { host: 'Windows 工作站', platform: 'win32', consentVersion: '2026-11-02', steps: [], canRequestPermissions: false } }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { applyTheme('fintech'); document.querySelector('.automation-settings-content').scrollTop = 0; });
  assert.equal(await page.locator('#automation-device-mac').isVisible(), false);
  assert.equal(await page.locator('#automation-device-windows').isVisible(), true);
  await shot('windows');
  await page.locator('#automation-repair').click();
  assert.equal(await page.locator('#automation-install-feedback').isVisible(), true);
  assert.equal(await page.locator('#automation-install-feedback .spinner').evaluate(el => getComputedStyle(el).animationName), 'spin');
  await reachable('#automation-refresh'); await shot('installing');
  await page.evaluate(() => { handleRpcEvent({ type: 'automation_error', request_id: window.automationTest.pending.request_id, error: '组件下载失败，请检查网络后修复安装。' }); window.automationTest.pending = null; });
  assert.equal(await page.locator('#automation-repair').isEnabled(), true);
  await reachable('#automation-repair'); await shot('install-failed');
  await page.evaluate(() => setConnectionStatus('disconnected'));
  assert.equal(await page.locator('#automation-state').textContent(), '待连接');
  assert.equal(await page.locator('#automation-check').isDisabled(), true);
  assert.equal(await page.evaluate(() => window.automationTest.commands.some(command => command.type === 'prompt')), false);
  assert.deepEqual(errors, []);
  console.log(`PASS: on-demand More menu, idle controls hidden, keyboard return, actual settings modal, five viewport/theme cases, reachable action/save buttons, collapsed details, host illustrations, check/retry/success, dirty settings, install/failure/offline. Screenshots: ${out}`);
} finally { await browser.close(); }

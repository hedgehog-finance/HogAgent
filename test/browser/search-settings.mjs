/** Actual WebUI assets with mock HTTP and native session events; no paid requests. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFile, mkdtemp } from 'node:fs/promises';
const root = fileURLToPath(new URL('../../src/web/public/', import.meta.url));
const out = await mkdtemp(join(tmpdir(), 'hogagent-search-settings-'));
const browser = await chromium.launch({ executablePath: process.env.HOGAGENT_BROWSER_EXECUTABLE || undefined, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
let failRead = true, failSave = false, saves = 0;
let search = { provider: 'brave', configured: false, providers: [{ id: 'brave', apiKeyConfigured: false, fields: {} }, { id: 'google', apiKeyConfigured: false, fields: { cx: '' } }] };
await page.addInitScript(() => {
  window.searchTest = { commands: [] };
  window.WebSocket = class {
    static OPEN = 1; readyState = 1;
    constructor() { setTimeout(() => this.onopen?.(), 0); }
    send(message) { const { command } = JSON.parse(message); if (command) window.searchTest.commands.push(command); }
    close() {}
  };
});
await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.hostname !== 'hogagent.test') return route.abort();
  if (url.pathname === '/api/search-settings') {
    if (route.request().method() === 'POST') {
      saves++;
      if (failSave) return route.fulfill({ status: 503, json: { error: 'offline' } });
      const { provider, fields } = route.request().postDataJSON();
      search = { ...search, provider, configured: Boolean(fields.api_key || search.providers.find(p => p.id === provider)?.apiKeyConfigured), providers: search.providers.map(p => p.id === provider ? { ...p, apiKeyConfigured: true, fields: Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'api_key')) } : p) };
    } else if (failRead) return route.fulfill({ status: 503, json: { error: 'offline' } });
    return route.fulfill({ json: { search } });
  }
  if (url.pathname.startsWith('/api/')) return route.fulfill({ json: url.pathname === '/api/users' ? { users: [{ id: 'default' }], selectedUser: 'default' } : {} });
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    let body = await readFile(root + path);
    if (path === '/index.html') body = Buffer.from(body.toString().replace('<head>', `<head><meta name="hogagent-web-token" content="fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture">`));
    await route.fulfill({ body, contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' : 'text/html' });
  } catch { await route.fulfill({ status: 404 }); }
});
try {
  await page.goto('http://hogagent.test/');
  await page.waitForFunction(() => typeof handleRpcEvent === 'function');
  await page.evaluate(async () => {
    await userInitialization; await changeLanguage('zh-CN'); setConnectionStatus('connected'); state.sessionId = 's';
    handleRpcEvent({ type: 'search_setup_status', session_id: 's', search: { provider: 'brave', configured: false, setupRequest: { requestId: 'request', sessionId: 's', runId: 'r' } } });
  });
  await page.locator('#search-setup-later').click(); assert.equal(await page.locator('#search-setup-toggle').getAttribute('aria-expanded'), 'false');
  await page.locator('#search-setup-toggle').click(); await page.locator('#search-setup-open').click();
  await page.locator('#search-settings-status').filter({ hasText: '读取失败' }).waitFor();
  failRead = false; await page.locator('#search-settings-retry').click(); await page.locator('#search-field-api_key').waitFor();
  await page.locator('#search-field-api_key').fill('fixture-key');
  await page.locator('#search-provider-select').selectOption('google'); assert.equal(await page.locator('#search-field-api_key').inputValue(), '');
  await page.locator('#search-provider-select').selectOption('brave'); assert.equal(await page.locator('#search-field-api_key').inputValue(), 'fixture-key');
  failSave = true; await page.locator('#save-settings').click(); await page.locator('#search-settings-status').filter({ hasText: '保存未确认' }).waitFor();
  assert.equal(await page.locator('#search-field-api_key').inputValue(), 'fixture-key');
  assert.equal((await page.locator('body').innerText()).includes('fixture-key'), false);
  for (const [width, height, theme] of [[1280,900,'fintech'],[844,480,'fintech'],[390,640,'bloomberg']]) {
    await page.setViewportSize({width,height}); await page.evaluate(theme => { applyTheme(theme); },theme);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const button = page.locator('#save-settings');
    assert.ok(await button.evaluate(el => { const r=el.getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); }));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:join(out,`settings-${width}-${theme}.png`)});
  }
  failSave = false; await page.locator('#save-settings').click(); await page.locator('#search-settings-status').filter({ hasText: '配置已保存' }).waitFor();
  assert.equal(await page.locator('#search-field-api_key').inputValue(), ''); assert.equal(saves,2);
  await page.locator('#search-settings-return').click(); assert.equal(await page.locator('#search-setup-continue').isDisabled(),true);
  await page.evaluate(() => handleRpcEvent({type:'search_setup_status',session_id:'s',search:{provider:'brave',configured:true,setupRequest:{requestId:'request',sessionId:'s',runId:'r'}}}));
  await page.locator('#search-setup-continue').click(); await page.locator('#search-setup-guide').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.searchTest.commands.filter(c=>c.type==='prompt').length),1);
  assert.deepEqual(errors,[]);
  console.log('PASS: read/save retry, provider drafts, credential masking, explicit sync/continue, collapse/reopen and 3 viewport button hit tests. Screenshots: '+out);
} finally { await browser.close(); }

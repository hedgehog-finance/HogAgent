import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { configModelToAgentModel } from '../../src/model-utils.ts';
import { getSupportedThinkingLevels } from '../../src/vendor/ai/models.ts';

const publicDir = resolve('src/web/public');
const html = readFileSync(resolve(publicDir, 'index.html'), 'utf8');
const source = readFileSync(resolve(publicDir, 'app.js'), 'utf8');
let dom: JSDOM;
let commands: Record<string, unknown>[];

beforeEach(async () => {
  const token = `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`;
  dom = new JSDOM(html.replace('<head>', `<head><meta name="hogagent-web-token" content="${token}">`), {
    url: 'http://localhost:9108', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  commands = [];
  const { window } = dom;
  Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:fixture'), revokeObjectURL: vi.fn() });
  Object.assign(window, { Headers, Request });
  window.fetch = vi.fn(async (input: string) => {
    const path = new URL(input, window.location.href).pathname;
    const data = path.startsWith('/i18n/')
      ? JSON.parse(readFileSync(resolve(publicDir, path.slice(1)), 'utf8'))
      : path === '/api/users' ? { users: [{ id: 'default' }], selectedUser: 'default' }
      : path === '/api/user-theme' ? { theme: 'fintech' } : {};
    return { ok: true, status: 200, json: async () => data } as Response;
  }) as typeof window.fetch;
  Object.assign(window, {
    WebSocket: class {
      static OPEN = 1;
      readyState = 1;
      send(message: string) { commands.push(JSON.parse(message)); }
      close() {}
    },
  });
  window.eval(source + '\nwindow.__ready = userInitialization; window.__state = state;');
  await window.eval('window.__ready');
  await window.eval('changeLanguage("zh-CN")');
  window.eval('setConnectionStatus("connected")');
  commands.length = 0;
});

it('does not restore or submit retired memory settings from a legacy ready event', () => {
  const { window } = dom;
  window.eval('handleRpcEvent({type:"ready",_reconnect:true,capabilities:{systemConfig:{memoryEnabled:true,memoryMcpKbUrl:"http://127.0.0.1:59101/mcp",compressorEnabled:true,compressThreshold:6000}}})');
  expect(window.document.querySelector('[id*="memory"]')).toBeNull();
  expect(window.document.querySelector('[data-i18n*="memory"]')).toBeNull();
  (window.document.querySelector('.settings-tab[data-tab="system"]') as HTMLButtonElement).click();
  (window.document.getElementById('save-settings') as HTMLButtonElement).click();
  const command = commands.at(-1)?.command as any;
  expect(command).toMatchObject({ type: 'save_settings', systemConfig: { compressorEnabled: true, compressThreshold: 6000 } });
  expect(command.systemConfig).not.toHaveProperty('memoryEnabled');
  expect(command.systemConfig).not.toHaveProperty('memoryMcpKbUrl');
  expect(command.systemConfig).not.toHaveProperty('memory');
});

it('shows search setup only on demand, uses the existing search settings and rejects stale continuation', async () => {
  const { window } = dom;
  const card = window.document.getElementById('search-setup-guide') as HTMLElement;
  expect(card.hidden).toBe(true);
  const request = { requestId: 'search-help', sessionId: 'session-a', runId: 'r' };
  const search = { provider: 'brave', configured: false, setupRequest: request };
  window.eval(`window.__state.sessionId = 'session-a'; handleRpcEvent(${JSON.stringify({ type: 'search_setup_status', session_id: 'session-a', search })});`);
  expect(card.hidden).toBe(false);
  (window.document.getElementById('search-setup-open') as HTMLButtonElement).click();
  expect(window.fetch).toHaveBeenCalledWith(expect.stringContaining('/api/search-settings'), expect.anything());
  await vi.waitFor(() => expect(window.eval('window.__state.searchSettingsBusy')).toBe(''));
  expect((window.document.getElementById('search-setup-continue') as HTMLButtonElement).hidden).toBe(true);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'search_setup_status', session_id: 'session-a', search: { ...search, configured: true } })}); setConnectionStatus('disconnected');`);
  expect((window.document.getElementById('search-setup-continue') as HTMLButtonElement).disabled).toBe(true);
  window.eval(`setConnectionStatus('connected');`);
  expect((window.document.getElementById('search-setup-continue') as HTMLButtonElement).disabled).toBe(true);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'search_setup_status', session_id: 'session-a', search: { provider: 'brave', configured: true } })});`);
  expect(card.hidden).toBe(true);
  expect(commands.filter(item => item.type === 'prompt')).toHaveLength(0);
});

afterEach(() => dom.window.close());

it('shows host-specific illustrations after installation and treats manual completion as a new environment check', () => {
  const { window } = dom;
  const snapshot = { enabled: true, desktop: { status: 'unavailable' }, browser: { status: 'available' }, installation: { status: 'available' },
    setup: { host: 'Windows 工作站', platform: 'win32', consentVersion: '2026-11-02', steps: ['登录桌面'], canRequestPermissions: false } };
  window.eval(`window.__state.automationSettings = ${JSON.stringify(snapshot)}; renderAutomation();`);
  expect((window.document.getElementById('automation-device-guide') as HTMLElement).hidden).toBe(false);
  expect((window.document.getElementById('automation-device-windows') as HTMLElement).hidden).toBe(false);
  expect((window.document.getElementById('automation-device-mac') as HTMLElement).hidden).toBe(true);
  expect(window.document.getElementById('automation-consent')?.closest('details')?.open).toBe(false);
  (window.document.getElementById('automation-device-check') as HTMLButtonElement).click();
  expect(commands.at(-1)).toMatchObject({ command: { type: 'check_automation' } });
  expect(window.eval('window.__state.automationSettings.desktop.status')).toBe('unavailable');
  expect(commands.some(item => (item.command as Record<string, unknown> | undefined)?.type === 'prompt')).toBe(false);
});

it('shows installation activity immediately before the first host progress response', () => {
  const { window } = dom;
  (window.document.getElementById('automation-enable') as HTMLButtonElement).click();
  expect((window.document.getElementById('automation-install-feedback') as HTMLElement).hidden).toBe(false);
  expect(window.document.querySelector('#automation-install-feedback .spinner')).not.toBeNull();
  expect((window.document.getElementById('automation-device-check') as HTMLButtonElement).disabled).toBe(true);
});

it('keeps the settings card concise, identifies the host and only applies changed browser settings explicitly', () => {
  const { window } = dom;
  const snapshot = { enabled: true, headless: false, desktop: { status: 'permission_required' }, browser: { status: 'available' }, installation: { status: 'available' },
    setup: { host: '执行 Mac', platform: 'darwin', consentVersion: '2026-11-02', steps: [], canRequestPermissions: true } };
  window.eval(`window.__state.automationSettings = ${JSON.stringify(snapshot)}; window.__state.automationConfig = {enabled:true,headless:false}; renderAutomation();`);
  expect(window.document.getElementById('automation-host')?.textContent).toBe('执行 Mac · macOS');
  expect(window.document.querySelector<HTMLDetailsElement>('.automation-consent')?.open).toBe(false);
  expect(window.document.querySelector<HTMLDetailsElement>('.automation-diagnostics')?.open).toBe(false);
  const apply = window.document.getElementById('automation-enable') as HTMLButtonElement;
  const checkbox = window.document.getElementById('automation-headless') as HTMLInputElement;
  expect(apply.hidden).toBe(true);
  expect(window.document.getElementById('automation-device-check')?.closest('.automation-settings-footer')).not.toBeNull();
  checkbox.click(); expect(apply.hidden).toBe(false);
  expect(commands).toHaveLength(0);
  apply.click();
  expect(commands.at(-1)).toMatchObject({ command: { type: 'save_automation', automation: { enabled: true, headless: true } } });
  expect(checkbox.disabled).toBe(true);
});

it('shows a completion result only after a real check response, and keeps general Save separate', () => {
  const { window } = dom;
  window.eval(`window.__state.automationSettings = {enabled:true,desktop:{status:'available'},browser:{status:'available'},installation:{status:'available'}}; renderAutomation();`);
  const result = window.document.getElementById('automation-check-result') as HTMLElement;
  expect(result.hidden).toBe(true);
  (window.document.getElementById('automation-check') as HTMLButtonElement).click();
  const request = (commands.at(-1)?.command as any).request_id;
  window.eval(`handleRpcEvent({type:'automation_status',request_id:${JSON.stringify(request)},automation:window.__state.automationSettings});`);
  expect(result.hidden).toBe(false); expect(result.textContent).toContain('检查通过');
  (window.document.querySelector('.settings-tab[data-tab="system"]') as HTMLButtonElement).click();
  (window.document.getElementById('save-settings') as HTMLButtonElement).click();
  expect(commands.at(-1)).toMatchObject({ command: { type: 'save_settings' } });
  expect((commands.at(-1)?.command as any).systemConfig).not.toHaveProperty('automation');
});

it('recovers from a missing check response and ignores its late reply', () => {
  const { window } = dom;
  const check = window.document.getElementById('automation-check') as HTMLButtonElement;
  check.click();
  const request = (commands.at(-1)?.command as any).request_id;
  window.eval('window.__state.automationRequestDeadline = 0; pollAutomationSettings();');
  expect(window.eval('window.__state.automationRequest')).toBeNull();
  expect(check.disabled).toBe(false);
  expect(window.document.getElementById('automation-settings-error')?.textContent).toContain('等待响应超时');
  expect(commands.at(-1)).toMatchObject({ command: { type: 'get_automation' } });
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: request, automation: { enabled: true, desktop: { status: 'available' } } })});`);
  expect(window.eval('window.__state.automationSettings')).toBeNull();
  window.eval('window.__state.automationReadDeadline = 0; pollAutomationSettings();');
  check.click();
  expect(commands.at(-1)).toMatchObject({ command: { type: 'check_automation' } });
});

it('refreshes installation progress without reinstalling and rejects a read arriving after completion', () => {
  const { window } = dom;
  (window.document.getElementById('automation-enable') as HTMLButtonElement).click();
  const install = (commands.at(-1)?.command as any).request_id;
  const refresh = window.document.getElementById('automation-refresh') as HTMLButtonElement;
  expect(refresh.hidden).toBe(false); expect(refresh.disabled).toBe(false);
  refresh.click();
  const read = (commands.at(-1)?.command as any).request_id;
  expect(commands.filter(item => (item.command as any)?.type === 'save_automation')).toHaveLength(1);
  const completed = { enabled: true, desktop: { status: 'permission_required' }, browser: { status: 'available' }, installation: { status: 'available' } };
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: install, automation: completed })});`);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: read, automation: { ...completed, installation: { status: 'installing' } } })});`);
  expect(window.eval('window.__state.automationSettings.installation.status')).toBe('available');
  expect((window.document.getElementById('automation-device-check') as HTMLButtonElement).disabled).toBe(false);
});

it('offers session sync when settings are ready but the resumed session has no verified capability', () => {
  const { window } = dom;
  const automation = { enabled: true, desktop: { status: 'unavailable' }, browser: { status: 'available' }, installation: { status: 'available' },
    setupRequest: { requestId: 'help', sessionId: 'session-a', runId: 'r', target: 'desktop' } };
  window.eval(`window.__state.sessionId = 'session-a'; handleRpcEvent(${JSON.stringify({ type: 'automation_status', session_id: 'session-a', automation })});`);
  const sync = window.document.getElementById('automation-sync') as HTMLButtonElement;
  expect(sync.hidden).toBe(false); sync.click();
  expect(commands.at(-1)).toMatchObject({ command: { type: 'get_state' } });
  expect((window.document.getElementById('automation-continue') as HTMLButtonElement).disabled).toBe(true);
  expect(commands.some(item => (item.command as any)?.type === 'prompt')).toBe(false);
});

function paymentFixture(overrides: Record<string, unknown> = {}) {
  return { kind: 'payment', requestId: 'pay-1', sessionId: 'session-a', runId: 'run-1', revision: 1, title: '支付订单', status: 'pending',
    expiresAt: new Date(Date.now() + 60_000).toISOString(), transaction: { recipient: '<img src=x onerror=alert(1)>', amount: '8.50', currency: 'CNY', description: '订单说明' }, ...overrides };
}

it('does not treat a settings reply as a reconnected payment/session snapshot', () => {
  const { window } = dom;
  const runtime = { enabled: true, pending: [paymentFixture()], payment: { state: 'unknown', description: '核对旧订单' }, recovery: { reason: '先观察' }, desktop: { status: 'unavailable' }, installation: { status: 'available' } };
  window.eval(`window.__state.sessionId = 'session-a'; handleRpcEvent(${JSON.stringify({ type: 'state', session_id: 'session-a', capabilities: { automation: runtime } })}); setConnectionStatus('disconnected'); setConnectionStatus('connected'); readAutomationSettings();`);
  const request = commands.at(-1)?.command as any;
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: request.request_id, automation: { enabled: true, pending: [], desktop: { status: 'available' }, installation: { status: 'available' } } })})`);
  expect(window.eval('window.__state.automationSynced')).toBe(false);
  expect(window.eval('window.__state.automation.payment.state')).toBe('unknown');
  expect(window.document.querySelectorAll('#automation-interactions > *')).toHaveLength(0);
  expect(window.document.getElementById('automation-runtime')?.textContent).toContain('尚未同步');
});

it('ignores a stale settings read/error and preserves a completed probe across later static reads', () => {
  const { window } = dom;
  window.eval('readAutomationSettings()'); const oldRead = (commands.at(-1)?.command as any).request_id;
  (window.document.getElementById('automation-check') as HTMLButtonElement).click();
  const check = (commands.at(-1)?.command as any).request_id;
  const checked = { enabled: true, desktop: { status: 'available' }, browser: { status: 'available' }, installation: { status: 'available' } };
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: check, pending: false, automation: checked })})`);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: oldRead, automation: { ...checked, enabled: false } })}); handleRpcEvent(${JSON.stringify({ type: 'automation_error', request_id: oldRead, error: '旧错误' })}); readAutomationSettings();`);
  const read = (commands.at(-1)?.command as any).request_id;
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: read, automation: { ...checked, desktop: { status: 'unavailable' }, browser: { status: 'unavailable' } } })})`);
  expect(window.document.getElementById('automation-settings-status')?.textContent).toContain('已启用 · 桌面可用');
  expect(window.document.getElementById('automation-settings-error')?.textContent).not.toContain('旧错误');
});

it('restores a setup request for the incoming session and clears it for the next run', () => {
  const { window } = dom;
  const automation = { enabled: true, desktop: { status: 'available' }, browser: { status: 'available' }, installation: { status: 'available' }, pending: [],
    setupRequest: { requestId: 'help', sessionId: 'incoming', runId: 'r', target: 'desktop' } };
  window.eval(`window.__state.sessionId = 'old'; handleRpcEvent(${JSON.stringify({ type: 'state', session_id: 'incoming', capabilities: { automation } })})`);
  const button = window.document.getElementById('automation-continue') as HTMLButtonElement;
  expect(button.hidden).toBe(false);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', session_id: 'incoming', run_id: 'next', automation: { ...automation, setupRequest: undefined } })})`);
  expect(button.hidden).toBe(true);
});

it('consumes a continuation once even if its old setup snapshot is received again', () => {
  const { window } = dom;
  const automation = { enabled: true, desktop: { status: 'available' }, browser: { status: 'available' }, installation: { status: 'available' }, pending: [],
    setupRequest: { requestId: 'help', sessionId: 'session-a', runId: 'r', target: 'desktop' } };
  window.eval(`window.__state.sessionId = 'session-a'; handleRpcEvent(${JSON.stringify({ type: 'automation_status', session_id: 'session-a', automation })})`);
  const button = window.document.getElementById('automation-continue') as HTMLButtonElement;
  button.click(); button.click();
  expect(commands.filter(item => (item.command as any)?.type === 'prompt')).toHaveLength(1);
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'agent_end', session_id: 'session-a' })}); handleRpcEvent(${JSON.stringify({ type: 'automation_status', session_id: 'session-a', automation })})`);
  expect(button.hidden).toBe(true); button.click();
  expect(commands.filter(item => (item.command as any)?.type === 'prompt')).toHaveLength(1);
});

it('opens computer settings from More and restores a deferred task without sending it', () => {
  const { window } = dom;
  const menu = window.document.getElementById('composer-more-menu') as HTMLDetailsElement;
  const open = window.document.getElementById('automation-open') as HTMLButtonElement;
  expect(menu.open).toBe(false);
  expect(open.closest('details')).toBe(menu);
  window.eval(`window.__state.sessionId = 's'; handleRpcEvent({ type:'automation_status', session_id:'s', automation:{ enabled:true, desktop:{status:'available'}, browser:{status:'available'}, installation:{status:'available'}, setupRequest:{requestId:'help',sessionId:'s',runId:'r',target:'desktop'} } });`);
  (window.document.getElementById('automation-later') as HTMLButtonElement).click();
  expect(window.document.getElementById('automation-guide')!.hidden).toBe(true);
  expect(window.document.getElementById('automation-runtime')!.hidden).toBe(true);
  menu.open = true; open.click();
  expect(menu.open).toBe(false);
  expect(window.document.getElementById('settings-modal')!.classList.contains('open')).toBe(true);
  expect(window.document.querySelector('.settings-tab.active')?.getAttribute('data-tab')).toBe('system');
  expect(window.document.getElementById('automation-guide')!.hidden).toBe(false);
  expect(commands.some(item => (item.command as any)?.type === 'prompt')).toBe(false);
  (window.document.getElementById('close-settings') as HTMLButtonElement).click();
  menu.open = true;
  menu.querySelector('summary')!.dispatchEvent(new window.KeyboardEvent('keydown', { key:'Escape', bubbles:true }));
  expect(menu.open).toBe(false);
  expect(window.document.activeElement).toBe(menu.querySelector('summary'));
  menu.open = true; window.document.body.click(); expect(menu.open).toBe(false);
});

it('automatically checks host settings from history and again after reconnect without executing a task', () => {
  const { window } = dom;
  window.eval('window.__state.isReadOnly = true');
  (window.document.getElementById('automation-open') as HTMLButtonElement).click();
  expect(commands.filter(item => (item.command as any)?.type === 'check_automation')).toHaveLength(1);
  expect(window.document.getElementById('automation-state')?.textContent).toBe('检查中');
  expect(window.eval('window.__state.isReadOnly')).toBe(true);
  window.eval(`setConnectionStatus('disconnected'); setConnectionStatus('connected');`);
  expect(commands.filter(item => (item.command as any)?.type === 'check_automation')).toHaveLength(2);
  const request = window.eval('window.__state.automationRequest');
  window.eval(`handleRpcEvent({type:'automation_status',request_id:${JSON.stringify(request)},automation:{enabled:true,desktop:{status:'available'},browser:{status:'available'},installation:{status:'available'}},config:{enabled:true,headless:false}})`);
  expect((window.document.getElementById('automation-check') as HTMLButtonElement).disabled).toBe(false);
  expect(commands.some(item => ['prompt', 'resume_session', 'save_automation', 'request_automation_permissions'].includes((item.command as any)?.type))).toBe(false);
});

it('releases host-check controls immediately when the transport rejects the request', () => {
  const { window } = dom;
  window.eval('window.__state.ws.readyState = 3');
  (window.document.getElementById('automation-open') as HTMLButtonElement).click();
  expect(window.eval('window.__state.automationRequest')).toBeNull();
  expect((window.document.getElementById('automation-check') as HTMLButtonElement).disabled).toBe(false);
  expect(window.document.getElementById('automation-settings-error')?.textContent).toContain('尚未发送');
});

it.each(['automation', 'search'] as const)('retains %s continuation when the socket closes or rejects a send, then sends once on retry', feature => {
  const { window } = dom;
  window.eval(`window.__state.sessionId = 's'; handleRpcEvent({ type:'automation_status', session_id:'s', automation:{ enabled:true, desktop:{status:'available'}, browser:{status:'available'}, installation:{status:'available'}, setupRequest:{requestId:'a',sessionId:'s',runId:'r',target:'desktop'} } }); handleRpcEvent({type:'search_setup_status',session_id:'s',search:{provider:'brave',configured:true,setupRequest:{requestId:'q',sessionId:'s',runId:'r'}}});`);
  const button = window.document.getElementById(feature === 'automation' ? 'automation-continue' : 'search-setup-continue') as HTMLButtonElement;
  const consumed = feature === 'automation' ? 'automationConsumedSetupRequest' : 'searchSetupConsumed';
  const requestId = feature === 'automation' ? 'a' : 'q';
  window.eval('window.__state.ws.readyState = 3'); button.click();
  expect(window.eval(`window.__state.${consumed}`)).not.toBe(requestId);
  expect(window.document.querySelectorAll('.message.user')).toHaveLength(0);
  window.eval('window.__state.ws.readyState = 1; window.__state.searchSetupSynced = true; renderAutomation()');
  const socket = window.eval('window.__state.ws') as { send: (message: string) => void };
  const fail = vi.spyOn(socket, 'send').mockImplementationOnce(() => { throw new Error('socket lost'); });
  button.click();
  expect(window.eval(`window.__state.${consumed}`)).not.toBe(requestId);
  expect(window.eval('window.__state.isBusy')).toBe(false);
  expect(window.document.querySelectorAll('.message.user')).toHaveLength(0);
  fail.mockRestore(); button.click(); button.click();
  expect(window.eval(`window.__state.${consumed}`)).toBe(requestId);
  expect(commands.filter(item => (item.command as any)?.type === 'prompt')).toHaveLength(1);
  expect(window.document.querySelectorAll('.message.user')).toHaveLength(1);
});

it('does not consume a setup request while a new session is being created', () => {
  const { window } = dom;
  window.eval(`window.__state.sessionId = 's'; handleRpcEvent({ type:'automation_status', session_id:'s', automation:{ enabled:true, desktop:{status:'available'}, browser:{status:'available'}, installation:{status:'available'}, setupRequest:{requestId:'a',sessionId:'s',runId:'r',target:'desktop'} } }); window.__state.needsNewSession = true; renderAutomation();`);
  const button = window.document.getElementById('automation-continue') as HTMLButtonElement;
  expect(button.disabled).toBe(true); button.click();
  expect(window.eval('window.__state.automationSetupRequest.requestId')).toBe('a');
  expect(commands).toHaveLength(0);
});

it('keeps ordinary message text and attachments after a failed send', () => {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  input.value = '待发送文件';
  window.eval(`window.__state.uploadedFiles = [{path:'C:\\\\工作区\\\\a.png',name:'a.png',kind:'file'}]; window.__state.ws.readyState = 3;`);
  expect(window.eval('sendPrompt(document.getElementById("message-input").value)')).toBe(false);
  expect(input.value).toBe('待发送文件');
  expect(window.eval('window.__state.uploadedFiles.length')).toBe(1);
  expect(window.document.querySelectorAll('.message.user')).toHaveLength(0);
  window.eval('window.__state.ws.readyState = 1');
  expect(window.eval('sendPrompt(document.getElementById("message-input").value)')).toBe(true);
  expect(input.value).toBe('');
  expect(window.eval('window.__state.uploadedFiles.length')).toBe(0);
  expect(commands.filter(item => (item.command as any)?.type === 'prompt')).toHaveLength(1);
});

it('keeps the host guide hidden until a bound task requests setup', () => {
  const { window } = dom;
  const automation = { enabled: false, desktop: { status: 'disabled' }, browser: { status: 'disabled' }, installation: { status: 'not_installed' },
    setup: { host: '执行 Mac', platform: 'darwin', consentVersion: '2026-11-02', steps: ['请在执行电脑系统设置中开启 CuaDriver'], canRequestPermissions: false } };
  const emit = (snapshot: unknown) => window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', automation: snapshot })})`);
  window.eval("window.__state.sessionId = 'session-a'"); emit(automation);
  const guide = window.document.getElementById('automation-guide')!;
  expect(guide.hidden).toBe(true);
  expect(window.document.getElementById('automation-guide-message')?.textContent).toContain('执行 Mac');
  expect(commands).toHaveLength(0);
  (window.document.getElementById('automation-later') as HTMLButtonElement).click(); emit(automation);
  expect(guide.hidden).toBe(true);
  emit({ ...automation, setupRequest: { requestId: 'foreign', sessionId: 'session-b', runId: 'r', target: 'desktop' } });
  expect(guide.hidden).toBe(true);
  emit({ ...automation, setupRequest: { requestId: 'needed', sessionId: 'session-a', runId: 'r', target: 'desktop' } });
  expect(guide.hidden).toBe(false);
  expect((window.document.getElementById('automation-continue') as HTMLButtonElement).disabled).toBe(true);
  expect(commands).toHaveLength(0);
});

it('requests the Mac permission UI explicitly without treating it as successful authorization', () => {
  const { window } = dom;
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', automation: { enabled: true,
    desktop: { status: 'permission_required' }, browser: { status: 'available' }, installation: { status: 'available' },
    setup: { host: '<img src=x>', platform: 'darwin', consentVersion: '2026-11-02', steps: ['请在执行 Mac 完成辅助功能和屏幕录制授权'], canRequestPermissions: true } } })})`);
  expect(window.document.getElementById('automation-setup-steps')?.querySelector('img')).toBeNull();
  expect(commands).toHaveLength(0);
  (window.document.getElementById('automation-permissions') as HTMLButtonElement).click();
  expect(commands.at(-1)?.command).toMatchObject({ type: 'request_automation_permissions' });
  expect(window.document.getElementById('automation-settings-status')?.textContent).toContain('需要主机授权');
  expect(commands.some(item => (item.command as any)?.type === 'save_automation')).toBe(false);
  const request = commands.at(-1)?.command as any;
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_error', request_id: request.request_id, error: '执行电脑正在使用中' })})`);
  expect(window.document.getElementById('automation-settings-status')?.textContent).toContain('安装：可用');
  expect(window.document.getElementById('automation-settings-error')?.textContent).toBe('执行电脑正在使用中');
});

it('enables automation only through the disclosed action and consumes installation progress', () => {
  const { window } = dom;
  expect(window.document.getElementById('automation-consent')?.textContent).toContain('无法保证所有支付都被拦截');
  (window.document.getElementById('automation-enable') as HTMLButtonElement).click();
  const command = commands.at(-1)?.command as any;
  expect(command).toMatchObject({ type: 'save_automation', automation: { enabled: true, headless: false, consentVersion: '2026-11-02' } });
  expect(command.automation).not.toHaveProperty('acceptedBy');
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_status', request_id: command.request_id, pending: true, config: { enabled: true, headless: false }, automation: { enabled: true, desktop: { status: 'permission_required' }, browser: { status: 'available' }, installation: { status: 'installing', progress: 50 } } })})`);
  expect((window.document.getElementById('automation-enable') as HTMLButtonElement).disabled).toBe(true);
  expect(window.document.getElementById('automation-settings-status')?.textContent).toContain('50%');
  window.eval(`handleRpcEvent(${JSON.stringify({ type: 'automation_error', request_id: command.request_id, error: '安装失败' })})`);
  expect(window.document.getElementById('automation-settings-error')?.textContent).toBe('安装失败');
});

function paymentEvent(event: object) {
  dom.window.eval(`handleRpcEvent(${JSON.stringify(event)})`);
}

// A waiting event from another session must not release the active turn.
function askAboutPayment() {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  const send = window.document.getElementById('send-btn') as HTMLButtonElement;
  const automation = { enabled: true, paymentPolicy: 'conversation', pending: [] };
  paymentEvent({ type: 'state', session_id: 'session-a', mode: 'standard', capabilities: { automation } });
  input.value = '请核对本次订单';
  send.click();
  expect(commands).toEqual([
    { type: 'rpc_command', command: { type: 'prompt', text: '请核对本次订单', mode: 'standard' } },
    { type: 'rpc_command', command: { type: 'list_sessions' } },
  ]);
  commands.length = 0;
  const note = '<img src=order onerror=alert(1)>';
  const question = '[ASK_USER]\n是否向示例商户支付 8.50 CNY？订单备注 ' + note;
  paymentEvent({ type: 'message_start', role: 'assistant' });
  paymentEvent({ type: 'message_update', role: 'assistant', delta: question });
  paymentEvent({ type: 'message_end', role: 'assistant' });
  paymentEvent({ type: 'turn_end', content: question });
  paymentEvent({ type: 'agent_end', session_id: 'session-b', reason: 'waiting_for_user' });
  expect(send.disabled).toBe(true);
  paymentEvent({ type: 'agent_end', session_id: 'session-a', reason: 'waiting_for_user' });
  expect(send.disabled).toBe(false);
  const answer = window.document.querySelector('.message.assistant .message-content');
  expect(answer?.textContent).toContain('是否向示例商户支付 8.50 CNY？订单备注 ' + note);
  expect(answer?.querySelector('img')).toBeNull();
  expect(commands).toEqual([]);
  return { input, send };
}

it('sends the exact explicit payment reply once in the waiting conversation and never authorizes a retired card', () => {
  const { window } = dom;
  const { input, send } = askAboutPayment();
  paymentEvent({ type: 'interaction_required', interaction: paymentFixture() });
  expect(window.document.querySelector('#automation-interactions img')).toBeNull();
  expect(window.document.getElementById('automation-interactions')?.textContent).toBe('');
  expect(window.document.body.textContent).not.toContain('<img src=x onerror=alert(1)>');
  send.click();
  expect(commands).toEqual([]);
  const reply = '确认向示例商户支付本单 8.50 CNY';
  input.value = reply;
  window.eval('window.__state.ws.readyState = 3');
  send.click();
  expect(input.value).toBe(reply);
  expect(commands).toEqual([]);
  window.eval('window.__state.ws.readyState = 1');
  send.click();
  expect(send.disabled).toBe(true);
  input.value = reply;
  send.click();
  expect(window.eval('window.__state.lastMediaSend.sessionId')).toBe('session-a');
  paymentEvent({ type: 'agent_end', session_id: 'session-a', reason: 'cancelled' });
  expect(send.disabled).toBe(false);
  expect(commands).toEqual([{ type: 'rpc_command', command: { type: 'prompt', text: reply, mode: 'standard' } }]);
});

it('does not revive stale, foreign or expired cards or send a reply on reconnect', () => {
  const { window } = dom;
  const { input, send } = askAboutPayment();
  const snapshot = (pending: ReturnType<typeof paymentFixture>[]) =>
    paymentEvent({ type: 'state', session_id: 'session-a', capabilities: { automation: { enabled: true, pending } } });
  snapshot([paymentFixture({ revision: 2 })]);
  paymentEvent({ type: 'interaction_required', interaction: paymentFixture() });
  paymentEvent({ type: 'interaction_required', interaction: paymentFixture({ requestId: 'foreign', sessionId: 'session-b' }) });
  expect(window.document.querySelectorAll('#automation-interactions > *')).toHaveLength(0);
  input.value = '先取消付款';
  window.eval('setConnectionStatus("disconnected")');
  expect(send.disabled).toBe(true);
  send.click();
  expect(commands).toEqual([]);
  window.eval('setConnectionStatus("connected")');
  snapshot([paymentFixture({ revision: 3, expiresAt: '2000-01-01T00:00:00Z' })]);
  expect(window.document.querySelectorAll('#automation-interactions > *')).toHaveLength(0);
  expect(window.eval('window.__state.sessionId')).toBe('session-a');
  expect(input.value).toBe('先取消付款');
  expect(send.disabled).toBe(false);
  expect(commands).toEqual([{ type: 'rpc_command', command: { type: 'list_sessions' } }]);
});

it('keeps replayed payment cards inert and requests only a state refresh on a rejected legacy command', () => {
  const { window } = dom;
  paymentEvent({ type: 'state', session_id: 'session-a', capabilities: { automation: { enabled: true, pending: [paymentFixture()] } } });
  paymentEvent({ type: 'interaction_resolved', interaction: paymentFixture({ status: 'rejected' }) });
  paymentEvent({ type: 'interaction_required', interaction: paymentFixture() });
  paymentEvent({ type: 'error', command_type: 'respond_interaction', error: '确认已失效' });
  expect(window.document.getElementById('automation-settings-error')?.textContent).toBe('确认已失效');
  expect(window.document.querySelectorAll('#automation-interactions > *')).toHaveLength(0);
  expect(commands).toEqual([{ type: 'rpc_command', command: { type: 'get_state' } }]);
});

it('preserves the waiting question and refusal draft through an installation-only settings reply', () => {
  const { window } = dom;
  const { input, send } = askAboutPayment();
  const refusal = '拒绝支付这笔 8.50 CNY 订单';
  input.value = refusal;
  window.eval('readAutomationSettings()');
  const read = commands.at(-1)?.command as { type: string; request_id: string };
  expect(read).toEqual({ type: 'get_automation', request_id: expect.any(String) });
  paymentEvent({ type: 'automation_status', request_id: read.request_id, pending: false,
    automation: { enabled: false, pending: [], installation: { status: 'unavailable' } } });
  expect(window.eval('window.__state.automationSettings.enabled')).toBe(false);
  expect(window.eval('window.__state.automation')).toEqual({ enabled: true, paymentPolicy: 'conversation', pending: [] });
  expect(window.document.querySelector('.message.assistant .message-content')?.textContent).toContain('是否向示例商户支付 8.50 CNY？');
  expect(input.value).toBe(refusal);
  expect(commands).toEqual([{ type: 'rpc_command', command: read }]);
  send.click();
  expect(window.eval('window.__state.lastMediaSend.sessionId')).toBe('session-a');
  expect(commands.slice(1)).toEqual([{ type: 'rpc_command', command: { type: 'prompt', text: refusal, mode: 'standard' } }]);
});

it('reserves an upload batch before I/O and drops its pending files after a new Session clears the draft', async () => {
  const { window } = dom;
  const originalFetch = window.fetch;
  let finishUpload!: (value: Response) => void;
  const uploads = vi.fn(() => new Promise<Response>(resolve => { finishUpload = resolve; }));
  window.fetch = vi.fn((input: string, init?: RequestInit) => String(input).startsWith('/api/upload') ? uploads() : originalFetch(input, init)) as typeof window.fetch;
  Object.assign(window, { __files: [new window.File(['one'], 'one.txt'), new window.File(['two'], 'two.txt')] });
  const batch = window.eval('uploadFiles(window.__files)') as Promise<void>;
  expect(window.eval('window.__state.uploadedFiles.map(file => file.status)')).toEqual(['uploading', 'pending']);
  expect((window.document.getElementById('send-btn') as HTMLButtonElement).disabled).toBe(true);
  window.eval('sendPrompt("should wait")');
  expect(commands.some(item => (item.command as any)?.type === 'prompt')).toBe(false);
  window.eval('window.__state.pendingNewSessionUI = true; handleRpcEvent({type:"ready", session_id:"new-session", capabilities:{}})');
  finishUpload({ ok: true, status: 200, json: async () => ({ path: 'files/one.txt', name: 'one.txt' }) } as Response);
  await batch;
  expect(uploads).toHaveBeenCalledTimes(1);
  expect(window.eval('window.__state.uploadedFiles')).toEqual([]);
});

it('does not restore media from a failed send into a different Session', () => {
  dom.window.eval(`
    window.__state.sessionId = 'original'; window.__state.media = {image:true,video:false};
    window.__state.uploadedFiles = [{kind:'image',path:'files/a.png',name:'a.png',size:1,mimeType:'image/png'}];
    sendPrompt('original prompt');
    handleRpcEvent({type:'session_switched',session_id:'other',messages:[]});
    window.__state.isBusy = true;
    window.__state.lastMediaSend = {sessionId:'other',text:'new prompt',files:[]};
    handleRpcEvent({type:'error',session_id:'original',command_type:'prompt',error:'late failure'});
    handleRpcEvent({type:'agent_end',session_id:'original',reason:'completed'});
  `);
  expect(dom.window.eval('window.__state.uploadedFiles')).toEqual([]);
  expect((dom.window.document.getElementById('message-input') as HTMLTextAreaElement).value).toBe('');
  expect(dom.window.eval('window.__state.isBusy')).toBe(true);
  expect(dom.window.eval('window.__state.lastMediaSend.text')).toBe('new prompt');
});

it('shows a video codec preview failure without changing its media purpose', () => {
  dom.window.eval(`
    window.__state.media = {image:true,video:true};
    window.__state.uploadedFiles = [{kind:'video',path:'files/a.mp4',name:'a.mp4',size:1,mimeType:'video/mp4',preview:'blob:fixture',status:'ready'}];
    renderUploadPreview();
    document.querySelector('#upload-preview video').dispatchEvent(new Event('error'));
  `);
  expect(dom.window.document.querySelector('#upload-preview')?.textContent).toContain('无法预览，可继续发送');
  expect(dom.window.eval('window.__state.uploadedFiles[0].kind')).toBe('video');
  expect((dom.window.document.getElementById('send-btn') as HTMLButtonElement).disabled).toBe(false);
});

it('keeps media intent when restoring a failed prompt in its original Session', () => {
  dom.window.eval(`
    window.__state.sessionId = 'original'; window.__state.media = {image:true,video:false};
    window.__state.uploadedFiles = [{kind:'image',path:'files/a.png',name:'a.png',size:1,mimeType:'image/png'}];
    sendPrompt('original prompt');
    handleRpcEvent({type:'error',session_id:'original',command_type:'prompt',error:'failed'});
  `);
  expect(dom.window.eval('window.__state.uploadedFiles')).toMatchObject([{kind:'image',path:'files/a.png'}]);
  expect((dom.window.document.getElementById('message-input') as HTMLTextAreaElement).value).toBe('original prompt');
});

it('restores saved audit fields after cancelling edits and reopening settings', () => {
  dom.window.eval(`
    handleRpcEvent({type:'ready',capabilities:{llmProvider:{provider:'hedgehog',apiKey:'main-key'},currentModel:'main',auditModel:{configured:true,provider:'custom',apiKey:'audit-key',baseUrl:'http://localhost:11434/v1',modelId:'audit',minPassScore:81,maxIterations:0}}});
    document.getElementById('settings-btn').click();
    document.getElementById('audit-api-key-input').value = 'unsaved-key';
    document.getElementById('audit-base-url-input').value = 'https://unsaved.test';
    document.getElementById('close-settings').click();
    document.getElementById('settings-btn').click();
  `);
  const input = (id: string) => (dom.window.document.getElementById(id) as HTMLInputElement).value;
  expect(input('audit-api-key-input')).toBe('audit-key');
  expect(input('audit-base-url-input')).toBe('http://localhost:11434/v1');
  expect(input('audit-max-iterations')).toBe('0');
});

it('does not cache failed saves and accepts the authoritative saved settings snapshot', () => {
  dom.window.eval(`
    handleRpcEvent({type:'ready',capabilities:{llmProvider:{provider:'hedgehog',apiKey:'saved-key'},currentModel:'saved-model'}});
    document.getElementById('settings-btn').click();
    document.getElementById('api-key-input').value = 'draft-key';
    document.getElementById('save-settings').click();
    handleRpcEvent({type:'error',command_type:'save_settings',error:'EPERM'});
  `);
  expect(dom.window.eval('window.__state.providerApiKeys.hedgehog')).toBe('saved-key');
  dom.window.eval(`
    document.getElementById('save-settings').click();
    handleRpcEvent({type:'settings_saved',success:true,settings:{provider:'hedgehog',apiKey:'confirmed-key',modelId:'confirmed-model',baseUrl:'https://confirmed.test/v1',providerApiKeys:{hedgehog:'confirmed-key'},audit:{provider:'close'}}});
    document.getElementById('settings-btn').click();
  `);
  expect(dom.window.eval('window.__state.currentApiKey')).toBe('confirmed-key');
  expect(dom.window.eval('window.__state.currentModel')).toBe('confirmed-model');
  expect((dom.window.document.getElementById('audit-provider-select') as HTMLSelectElement).value).toBe('');
});

it('keeps the configured audit model available after model discovery fails', () => {
  dom.window.eval(`
    handleRpcEvent({type:'ready',capabilities:{auditModel:{configured:true,provider:'hedgehog',apiKey:'key',modelId:'saved-audit'}}});
    document.getElementById('settings-btn').click();
    refreshAuditModels('hedgehog','','key');
    handleRpcEvent({type:'error',target:'audit',provider:'hedgehog',error:'offline'});
  `);
  const document = dom.window.document;
  expect((document.getElementById('custom-audit-model-input') as HTMLInputElement).value
    || (document.getElementById('audit-model-select') as HTMLSelectElement).value).toBe('saved-audit');
});

it.each(['xai', 'groq', 'openrouter'])('prefills and submits the Gateway-supported %s provider', provider => {
  dom.window.eval(`handleRpcEvent(${JSON.stringify({ type: 'ready', capabilities: { llmProvider: { provider, apiKey: 'provider-key', baseUrl: 'https://fixture.test/v1' }, currentModel: 'manual-model' } })}); document.getElementById('settings-btn').click(); document.getElementById('save-settings').click();`);
  expect(commands.at(-1)?.command).toMatchObject({ type: 'save_settings', provider, apiKey: 'provider-key', modelId: 'manual-model' });
});

it('sends explicit empty main and audit keys when the user clears credential fields', () => {
  dom.window.eval(`
    document.getElementById('provider-select').value = 'hedgehog';
    document.getElementById('custom-model-input').value = 'main-model';
    document.getElementById('api-key-input').value = '';
    document.getElementById('api-key-input').dispatchEvent(new Event('input'));
    document.getElementById('audit-provider-select').value = 'hedgehog';
    document.getElementById('custom-audit-model-input').value = 'audit-model';
    document.getElementById('audit-api-key-input').value = '';
    document.getElementById('audit-api-key-input').dispatchEvent(new Event('input'));
    window.__state.auditUserModified = true;
    document.getElementById('save-settings').click();
  `);
  expect(commands.at(-1)).toMatchObject({ type: 'rpc_command', command: {
    type: 'save_settings', provider: 'hedgehog', apiKey: '', audit: { provider: 'hedgehog', apiKey: '' },
  } });
});

it('preserves omitted environment credentials but clears explicitly empty credentials received on ready', () => {
  dom.window.eval(`
    document.getElementById('provider-select').value = 'hedgehog';
    document.getElementById('custom-model-input').value = 'main-model';
    document.getElementById('save-settings').click();
  `);
  expect(commands.at(-1)?.command).not.toHaveProperty('apiKey');
  dom.window.eval(`handleRpcEvent({ type:'ready', capabilities:{llmProvider:{provider:'hedgehog',apiKey:'old',baseUrl:'https://old.test/v1'}} });`);
  dom.window.eval(`handleRpcEvent({ type:'ready', capabilities:{llmProvider:{provider:'hedgehog',apiKey:'',baseUrl:''}} });`);
  expect(dom.window.eval('window.__state.currentApiKey')).toBe('');
  expect(dom.window.eval('window.__state.currentBaseUrl')).toBe('');
  expect(dom.window.eval('window.__state.providerApiKeys')).not.toHaveProperty('hedgehog');
});

it('keeps the Long Task final answer outside thinking during streaming and history replay', () => {
  const emit = (event: object) => dom.window.eval(`handleRpcEvent(${JSON.stringify(event)})`);
  emit({ type: 'session_switched', session_id: 'long-task', mode: 'long_task', messages: [] });
  emit({ type: 'internal_mode', active: true });
  emit({ type: 'thinking_start', role: 'assistant' });
  emit({ type: 'thinking', role: 'assistant', delta: '执行过程' });
  emit({ type: 'thinking_end', role: 'assistant' });
  emit({ type: 'internal_mode', active: false });
  emit({ type: 'message_start', role: 'assistant' });
  emit({ type: 'thinking', role: 'assistant', delta: '摘要前的推理' });
  emit({ type: 'message_update', role: 'assistant', delta: '最终答复\n{"type":"delivery_decision"}' });
  emit({ type: 'message_end', role: 'assistant' });
  emit({ type: 'turn_end', content: '最终答复', delivery_decision: { mode: 'none' } });
  const assertAnswer = () => {
    const answer = dom.window.document.querySelector('.message.assistant .message-content');
    expect(answer?.textContent?.trim()).toBe('最终答复');
    expect(answer?.closest('.thinking-section')).toBeNull();
    expect(dom.window.document.querySelector('.thinking-section')?.textContent).not.toContain('最终答复');
  };
  assertAnswer();
  emit({ type: 'session_switched', session_id: 'long-task', mode: 'long_task', messages: [
    { role: 'assistant', content: '执行过程', type: 'thinking' },
    { role: 'assistant', content: '最终答复', type: 'message' },
  ] });
  assertAnswer();
});

it('normalizes main/sub-agent/audit tokens and ignores late audit events from another session', () => {
  const { window } = dom;
  window.eval('window.__state.sessionId = "current"; resetUsage(); accumulateUsage({ input: 10.9, output: -5, cacheRead: 2 });');
  const emit = (event: object) => window.eval(`handleRpcEvent(${JSON.stringify(event)})`);
  const sub = { type: 'sub_agent_completed', session_id: 'current', sub_agent_id: 'sub-1', usage: { input: 3, output: 2 } };
  emit(sub); emit(sub);
  emit({ type: 'thinking_end', source: 'audit', session_id: 'old', usage: { totalTokens: 999 } });
  emit({ type: 'thinking_end', source: 'audit', session_id: 'current', usage: { input: 4, output: 1 } });
  expect(window.eval('getCombinedTotals().totalTokens')).toBe(17);
  expect(window.eval('window.__state.subAgentUsage.length')).toBe(1);
  expect(window.eval('window.__state.auditUsage.totalTokens')).toBe(5);
});

it.each(['git', 'zip'])('sends the selected user and scope to the %s Skill install endpoint', async tab => {
  const { window } = dom;
  const { document } = window;
  window.eval('window.__state.user = "analyst"');
  document.querySelector<HTMLInputElement>('input[name="install-scope"][value="system"]')!.click();
  document.querySelector<HTMLButtonElement>(`button[data-install-tab="${tab}"]`)!.click();
  if (tab === 'zip') {
    Object.defineProperty(document.getElementById('install-zip-file')!, 'files', { value: [new window.File(['test'], 'demo.zip')] });
  } else {
    document.querySelector<HTMLInputElement>('#install-git-url')!.value = 'https://example.test/demo.git';
  }
  vi.mocked(window.fetch).mockResolvedValueOnce({ status: 400, json: async () => ({ error: 'fixture' }) } as Response);
  document.getElementById('confirm-install-skill')!.click();
  const [input, init] = vi.mocked(window.fetch).mock.calls.at(-1)!;
  const url = new URL(String(input), window.location.href);
  expect(url.pathname).toBe('/api/skills/install');
  expect(Object.fromEntries(url.searchParams)).toEqual({ user: 'analyst', scope: 'system' });
  expect(init?.method).toBe('POST');
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('#confirm-install-skill')!.disabled).toBe(false));
});

it('replaces the Skill menu on refresh, update and removal', () => {
  const { window } = dom;
  window.eval('window.__state.capabilities = { builtin_tools: ["read"], installed_skills: ["demo"] }');
  window.eval('handleRpcEvent({ type: "skill_installed", name: "demo", installed_skills: ["demo"] })');
  expect(window.eval('window.__state.skillsData')).toEqual(['demo']);
  window.eval('handleRpcEvent({ type: "config_reloaded", installed_skills: [] })');
  expect(window.eval('window.__state.skillsData')).toEqual([]);
  expect(window.eval('window.__state.capabilities.builtin_tools')).toEqual(['read']);
});

it.each(['settings_saved', 'config_reloaded'])('refreshes the actual tool inventory after %s', type => {
  dom.window.eval('window.__state.capabilities = { builtin_tools: ["read", "get_tool_details", "query_tool_result"] }');
  dom.window.eval(`handleRpcEvent(${JSON.stringify({type, success:true, builtin_tools:['read']})})`);
  expect(Array.from(dom.window.eval('window.__state.capabilities.builtin_tools') as string[])).toEqual(['read']);
  expect(dom.window.document.getElementById('capabilities')?.textContent).toContain('1');
});

it('refreshes tool capabilities after reconnect, including a removal received while offline', () => {
  dom.window.eval('window.__state.capabilities = { builtin_tools: ["read", "get_tool_details"], supports_compaction: true }');
  dom.window.eval('handleRpcEvent({type:"ready", _reconnect:true, capabilities:{builtin_tools:["read"]}})');
  expect(Array.from(dom.window.eval('window.__state.capabilities.builtin_tools') as string[])).toEqual(['read']);
  expect(dom.window.eval('window.__state.capabilities.supports_compaction')).toBe(true);
});

it.each(['ready', 'settings_saved', 'config_reloaded'])('restores saved compression controls independently of live tools on %s', type => {
  const systemConfig = { compressorEnabled: true, compressThreshold: 6000, explicitCache: true };
  const event = type === 'ready'
    ? { type, _reconnect: true, capabilities: { builtin_tools: ['read'], systemConfig } }
    : { type, success: true, builtin_tools: ['read'], systemConfig };
  dom.window.eval(`handleRpcEvent(${JSON.stringify(event)})`);
  const input = (id: string) => dom.window.document.getElementById(id) as HTMLInputElement;
  expect(input('compressor-enabled-toggle').checked).toBe(true);
  expect(input('compress-threshold').value).toBe('6000');
  expect(input('explicit-cache-toggle').checked).toBe(true);
  expect(Array.from(dom.window.eval('window.__state.capabilities.builtin_tools') as string[])).toEqual(['read']);
  dom.window.eval('handleRpcEvent({type:"ready", _reconnect:true, capabilities:{systemConfig:{compressorEnabled:false}}})');
  expect(input('compressor-enabled-toggle').checked).toBe(false);
});

it('switches MCP transport fields without reading fields from the next transport too early', () => {
  const { window } = dom;
  (window.document.getElementById('add-mcp-server') as HTMLElement).click();
  const name = window.document.querySelector('[data-mcp-field="name"]') as HTMLInputElement;
  name.value = 'fixture-service';
  for (const type of ['stdio', 'http']) {
    const select = window.document.querySelector('[data-mcp-field="transportType"]') as HTMLSelectElement;
    select.value = type;
    select.dispatchEvent(new window.Event('change'));
    expect(window.document.querySelector(`[data-mcp-field="${type === 'stdio' ? 'command' : 'url'}"]`)).not.toBeNull();
    expect((window.document.querySelector('[data-mcp-field="name"]') as HTMLInputElement).value).toBe('fixture-service');
  }
});

it('blocks new-session actions while disconnected and during a pending switch', () => {
  dom.window.eval('setConnectionStatus("disconnected")');
  commands.length = 0;
  dom.window.eval('sendNewSession()');
  expect(commands).toEqual([]);
  expect((dom.window.document.getElementById('new-session-btn') as HTMLButtonElement).disabled).toBe(true);
  dom.window.eval('setConnectionStatus("connected")');
  commands.length = 0;
  dom.window.eval('sendNewSession(); sendNewSession();');
  expect(commands).toEqual([{ type: 'new_session' }]);
  expect((dom.window.document.getElementById('new-session-btn') as HTMLButtonElement).disabled).toBe(true);
  dom.window.eval('handleServerMessage({type:"connection_status", status:"connected"})');
  dom.window.eval('handleRpcEvent({type:"ready", session_id:"new-session", capabilities:{}})');
  expect((dom.window.document.getElementById('new-session-btn') as HTMLButtonElement).disabled).toBe(false);
});

it('does not reopen stale slash suggestions on Enter after sending a command', () => {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  input.value = '/model';
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new window.Event('input'));
  expect(window.document.getElementById('slash-autocomplete')?.style.display).toBe('block');
  (window.document.getElementById('send-btn') as HTMLElement).click();
  expect(input.value).toBe('');
  expect(window.document.getElementById('slash-autocomplete')?.style.display).toBe('none');
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(input.value).toBe('');
});

it('closes skill menus when switching to quick mode', () => {
  const { window } = dom;
  (window.document.getElementById('skill-btn') as HTMLElement).click();
  const mode = window.document.getElementById('mode-selector') as HTMLSelectElement;
  mode.value = 'quick';
  mode.dispatchEvent(new window.Event('change'));
  expect(window.document.getElementById('skill-menu')?.classList.contains('open')).toBe(false);
});

it('updates the composer model and thinking level from ready and change events', () => {
  dom.window.eval('handleRpcEvent({type:"ready", session_id:"current", capabilities:{currentModel:"test-model", thinkingLevel:"high"}})');
  expect(dom.window.document.getElementById('model-indicator')?.textContent).toBe('test-model · high');
  dom.window.eval('handleRpcEvent({type:"thinking_level_changed", level:"low"})');
  expect(dom.window.document.getElementById('model-indicator')?.textContent).toBe('test-model · low');
});

it('shows audit-only token consumption instead of the empty statistics view', () => {
  dom.window.eval('handleRpcEvent({type:"thinking_end", source:"audit", usage:{input:40, output:10, totalTokens:50}})');
  (dom.window.document.getElementById('token-stats-btn') as HTMLElement).click();
  expect(dom.window.document.querySelector('.token-audit-line')?.textContent).toContain('50');
  expect(dom.window.document.querySelector('.token-stats-empty')).toBeNull();
});

it('only displays saved LLM configuration after acknowledgement, and permits retry after failure', () => {
  const { window } = dom;
  window.eval('handleRpcEvent({type:"state", model:"original", thinking_level:"medium"})');
  (window.document.getElementById('settings-btn') as HTMLElement).click();
  (window.document.getElementById('custom-model-input') as HTMLInputElement).value = 'replacement';
  (window.document.getElementById('thinking-level') as HTMLInputElement).value = '4';
  (window.document.getElementById('save-settings') as HTMLElement).click();
  expect(window.document.getElementById('model-indicator')?.textContent).toBe('original · medium');
  expect((window.document.getElementById('save-settings') as HTMLButtonElement).disabled).toBe(true);
  window.eval('handleRpcEvent({type:"error", error:"Could not save settings"})');
  expect((window.document.getElementById('save-settings') as HTMLButtonElement).disabled).toBe(false);
  expect(window.document.getElementById('model-indicator')?.textContent).toBe('original · medium');
  (window.document.getElementById('save-settings') as HTMLElement).click();
  window.eval('handleRpcEvent({type:"settings_saved", success:true, provider:"hedgehog", modelId:"replacement"})');
  expect(window.document.getElementById('model-indicator')?.textContent).toBe('replacement · high');
});

it('opens inline controls and requests only the active provider, independently from settings drafts', () => {
  const { window } = dom;
  const { document } = window;
  window.eval('handleRpcEvent({type:"ready",session_id:"current",capabilities:{llmProvider:{provider:"custom",apiKey:"active-key",baseUrl:"https://active.test/v1"},currentModel:"qwen3-test"}})');
  commands.length = 0;
  (document.getElementById('provider-select') as HTMLSelectElement).value = 'openai';
  (document.getElementById('base-url-input') as HTMLInputElement).value = 'https://unsaved.test/v1';
  (document.getElementById('model-indicator') as HTMLElement).click();
  expect(document.getElementById('settings-modal')?.classList.contains('open')).toBe(false);
  expect(document.getElementById('composer-model-panel')?.hidden).toBe(false);
  const command = commands.at(-1)?.command as Record<string, unknown>;
  expect(command).toEqual({ type: 'refresh_models', provider: 'custom', apiKey: 'active-key', baseUrl: 'https://active.test/v1', target: expect.stringMatching(/^composer-models-/) });
  window.eval(`handleRpcEvent(${JSON.stringify({type:'models_refreshed', provider:'custom', target:command.target, models:[{id:'qwen3-test'}, {id:'plain-model'}]})})`);
  expect([...(document.getElementById('composer-model-select') as HTMLSelectElement).options].map(option => option.value)).toEqual(['qwen3-test', 'plain-model']);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key:'Escape', bubbles:true }));
  expect(document.getElementById('composer-model-panel')?.hidden).toBe(true);
  expect(document.activeElement?.id).toBe('model-indicator');
});

function receiveComposerModels(models: {id: string; name?: string}[] = [{id:'qwen3-test'}, {id:'plain-model'}]) {
  const command = commands.at(-1)?.command as Record<string, unknown>;
  dom.window.eval(`handleRpcEvent(${JSON.stringify({type:'models_refreshed', provider:command.provider, target:command.target, models})})`);
}

it('uses Hedgehog catalog names in the composer while keeping model IDs as values', () => {
  const { window } = dom;
  window.eval('handleRpcEvent({type:"ready",session_id:"current",capabilities:{llmProvider:{provider:"hedgehog"},currentModel:"qwen3-test"}})');
  (window.document.getElementById('model-indicator') as HTMLElement).click();
  receiveComposerModels([{ id: 'qwen3-test', name: 'Qwen Test' }, { id: 'plain-model', name: ' ' }]);
  const select = window.document.getElementById('composer-model-select') as HTMLSelectElement;
  expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
    ['qwen3-test', 'Qwen Test'], ['plain-model', 'plain-model'],
  ]);
  expect(select.value).toBe('qwen3-test');
});

it('submits inline changes once and updates active values only after successful acknowledgement', () => {
  const { window } = dom;
  window.eval('handleRpcEvent({type:"state",model:"qwen3-old",thinking_level:"low"})');
  (window.document.getElementById('model-indicator') as HTMLElement).click();
  receiveComposerModels();
  const slider = window.document.getElementById('composer-thinking-level') as HTMLInputElement;
  slider.value = '4';
  slider.dispatchEvent(new window.Event('input'));
  const apply = window.document.getElementById('apply-composer-model') as HTMLButtonElement;
  apply.click(); apply.click();
  expect(commands.filter(item => (item.command as Record<string, unknown>)?.type === 'save_settings')).toEqual([
    {type:'rpc_command',command:{type:'save_settings',provider:'hedgehog',modelId:'qwen3-test',thinkingLevel:'high'}},
  ]);
  expect(window.document.getElementById('model-indicator')?.textContent).not.toContain('qwen3-test');
  window.eval('handleRpcEvent({type:"error",error:"Save failed"})');
  expect(window.document.getElementById('composer-model-status')?.textContent).toBe('Save failed');
  expect(apply.disabled).toBe(false);
  apply.click();
  window.eval('handleRpcEvent({type:"settings_saved",success:true,provider:"hedgehog",modelId:"qwen3-test"})');
  expect(window.document.getElementById('model-indicator')?.textContent).toBe('qwen3-test · high');
  expect(window.document.getElementById('composer-model-panel')?.hidden).toBe(true);
});

it('locks unavailable model lists to auto without saving until explicitly applied', () => {
  const { window } = dom;
  (window.document.getElementById('model-indicator') as HTMLElement).click();
  const command = commands.at(-1)?.command as Record<string, unknown>;
  window.eval(`handleRpcEvent(${JSON.stringify({type:'error', provider:command.provider, target:command.target, error:'No models'})})`);
  const select = window.document.getElementById('composer-model-select') as HTMLSelectElement;
  expect(select.value).toBe('auto');
  expect(select.disabled).toBe(true);
  expect(select.options.length).toBe(1);
  expect((window.document.getElementById('composer-thinking-level') as HTMLInputElement).disabled).toBe(true);
  expect(commands.length).toBe(1);
  (window.document.getElementById('apply-composer-model') as HTMLElement).click();
  expect(commands.at(-1)).toEqual({type:'rpc_command',command:{type:'save_settings',provider:'hedgehog',modelId:'auto',thinkingLevel:'off'}});
});

it('ignores stale or other-provider model replies and prevents applying after the provider changes', () => {
  const { window } = dom;
  const toggle = window.document.getElementById('model-indicator') as HTMLElement;
  toggle.click();
  const first = commands.at(-1)?.command as Record<string, unknown>;
  toggle.click(); toggle.click();
  window.eval(`handleRpcEvent(${JSON.stringify({type:'models_refreshed',provider:'hedgehog',target:first.target,models:[{id:'stale'}]})})`);
  expect((window.document.getElementById('composer-model-select') as HTMLSelectElement).value).toBe('auto');
  receiveComposerModels();
  window.eval('handleRpcEvent({type:"state",provider:"openai",model:"o3-test"})');
  const count = commands.length;
  (window.document.getElementById('apply-composer-model') as HTMLElement).click();
  expect(commands.length).toBe(count);
  expect(window.document.getElementById('composer-model-panel')?.hidden).toBe(true);
});

it('matches inline thinking options to the current runtime model conversion and resets unsupported choices', () => {
  for (const provider of ['hedgehog','openai','anthropic','google','deepseek','mistral','custom']) {
    for (const id of ['qwen3.8-flash','qwq-32b','deepseek-reasoner','o3-mini','gpt-4o','claude-sonnet-4','gemini-2.5-pro','auto']) {
      const model = configModelToAgentModel({id,name:id,contextWindow:64000}, provider, 'https://fixture.test/v1');
      expect(dom.window.eval(`composerThinkingLevels(${JSON.stringify(provider)}, ${JSON.stringify(id)})`)).toEqual(getSupportedThinkingLevels(model));
    }
  }
  const { window } = dom;
  window.eval('handleRpcEvent({type:"thinking_level_changed",level:"xhigh"})');
  (window.document.getElementById('model-indicator') as HTMLElement).click();
  receiveComposerModels();
  const slider = window.document.getElementById('composer-thinking-level') as HTMLInputElement;
  expect(slider.max).toBe('4');
  expect(slider.value).toBe('4');
  const select = window.document.getElementById('composer-model-select') as HTMLSelectElement;
  select.value = 'plain-model';
  select.dispatchEvent(new window.Event('change'));
  expect(slider.disabled).toBe(true);
  expect(slider.max).toBe('0');
  expect(window.document.getElementById('composer-thinking-value')?.textContent).toBe('关闭');
});

it('keeps navigation available on mobile management pages and closes the drawer explicitly', () => {
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  window.dispatchEvent(new window.Event('resize'));
  const toggle = window.document.getElementById('sidebar-toggle') as HTMLElement;
  toggle.click();
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(window.document.querySelector('main')?.inert).toBe(true);
  (window.document.querySelector('[data-panel="skills"].nav-item') as HTMLElement).click();
  expect(window.document.getElementById('skills-page')?.style.display).toBe('flex');
  expect(window.document.querySelector<HTMLElement>('.chat-header')?.style.display).not.toBe('none');
  expect(window.document.querySelector('main')?.inert).toBe(false);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  toggle.click();
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
});

it('switches historical sessions by keyboard using the original WS request', () => {
  dom.window.eval(`renderSessionList([{ id: 'history', title: '财报分析', createdAt: 0 }], 'current')`);
  dom.window.document.querySelector('[data-session="history"]')?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(commands).toEqual([{ type: 'rpc_command', command: { type: 'switch_session', session_id: 'history' } }]);
  dom.window.eval('setConnectionStatus("disconnected")');
  expect(dom.window.document.querySelector('.session-item.active .session-status')?.textContent).toBe('未连接');
});

it('returns to chat and restores the welcome view when the new session is ready', () => {
  const { window } = dom;
  window.eval('switchPanel("tools")');
  (window.document.getElementById('new-session-btn') as HTMLElement).click();
  expect(commands).toContainEqual({ type: 'new_session' });
  window.eval('handleServerMessage({type:"connection_status", status:"connected"})');
  window.eval('handleRpcEvent({type:"ready", session_id:"new-session", capabilities:{}})');
  expect(window.document.querySelector<HTMLElement>('.input-area')?.style.display).not.toBe('none');
  expect(window.document.querySelector('#messages-container .welcome-message h1')?.textContent).toBe('今天想一起完成什么？');
});

it('preserves prompt mode and IME/Shift+Enter behavior in the rearranged composer', () => {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  const mode = window.document.getElementById('mode-selector') as HTMLSelectElement;
  expect([...mode.options].map(option => option.value)).toEqual(['quick', 'standard', 'long_task']);
  mode.value = 'quick';
  mode.dispatchEvent(new window.Event('change'));
  input.value = '分析财报';
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  expect(commands).toEqual([]);
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(commands).toContainEqual({ type: 'rpc_command', command: { type: 'prompt', text: '分析财报', mode: 'quick' } });
});

it('freezes a resumed send and dispatches its original text, files and mode exactly once', () => {
  const { window } = dom;
  window.eval(`Object.assign(window.__state, {
    sessionId: "history", isReadOnly: true, conversationMode: "standard",
    uploadedFiles: [{path:"/workspace/original.pdf",name:"original.pdf",size:12}]
  })`);
  window.eval('sendPrompt("original question")');
  expect(commands.filter(item => (item.command as any)?.type === 'resume_session')).toEqual([
    { type: 'rpc_command', command: { type: 'resume_session', session_id: 'history', mode: 'standard' } },
  ]);
  window.eval(`window.__state.conversationMode = "quick";
    window.__state.uploadedFiles = [{path:"/workspace/replaced.txt",name:"replaced.txt",size:1}];
    document.getElementById("message-input").value = "next draft";`);
  window.eval('handleRpcEvent({type:"ready",session_id:"history",_resumed:true,mode:"quick",capabilities:{}})');
  window.eval('handleRpcEvent({type:"ready",session_id:"history",_resumed:true,mode:"quick",capabilities:{}})');
  expect(commands.filter(item => (item.command as any)?.type === 'prompt')).toEqual([
    { type: 'rpc_command', command: {
      type: 'prompt',
      text: '[attached files: /workspace/original.pdf]\noriginal question',
      mode: 'standard',
    } },
  ]);
  expect((window.document.getElementById('message-input') as HTMLTextAreaElement).value).toBe('next draft');
  expect(window.eval('window.__state.uploadedFiles.map(file => file.path)')).toEqual(['/workspace/replaced.txt']);
});

it('restores read-only history and preserves the composer when resume fails', () => {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  input.value = 'keep this draft';
  window.eval(`Object.assign(window.__state, {
    sessionId: "missing", isReadOnly: true, conversationMode: "standard",
    uploadedFiles: [{path:"/workspace/keep.pdf",name:"keep.pdf",size:12}]
  })`);
  window.eval('sendPrompt("keep this draft")');
  window.eval('handleRpcEvent({type:"error",command_type:"resume_session",error:"Session not found"})');
  expect(window.eval('window.__state.isReadOnly')).toBe(true);
  expect(window.eval('window.__state.sessionTransition')).toBeNull();
  expect(window.eval('window.__state.uploadedFiles[0].path')).toBe('/workspace/keep.pdf');
  expect(input.value).toBe('keep this draft');
  expect(commands.some(item => (item.command as any)?.type === 'prompt')).toBe(false);
});

it('keeps ordinary Quick attachments as file references without adding media payload', () => {
  const { window } = dom;
  const input = window.document.getElementById('message-input') as HTMLTextAreaElement;
  input.value = 'read the attachment';
  window.eval(`Object.assign(window.__state, {
    conversationMode: "quick",
    uploadedFiles: [{path:"/workspace/input.pdf",name:"input.pdf",size:12}]
  })`);
  (window.document.getElementById('send-btn') as HTMLElement).click();
  expect(commands.find(item => (item.command as any)?.type === 'prompt')?.command).toEqual({ type: 'prompt', text: '[attached files: /workspace/input.pdf]\nread the attachment', mode: 'quick' });
  expect(input.value).toBe('');
  expect(window.eval('window.__state.uploadedFiles.length')).toBe(0);
  expect(window.eval('window.__state.conversationMode')).toBe('quick');
});

it('consumes window.__state.mode and restores refreshed history only after a reconnected run is idle', () => {
  const { window } = dom;
  window.eval('handleRpcEvent({type:"state",session_id:"business",model:"m",mode:"long_task"})');
  expect(window.eval('window.__state.conversationMode')).toBe('long_task');
  commands.length = 0;
  window.eval(`Object.assign(window.__state, {restoringPageConnection:true,reconnectTarget:"connection",pendingHistoryReplay:false});
    handleRpcEvent({type:"ready",session_id:"business",mode:"long_task",_reconnect:true,_web_connection_id:"connection",_web_busy:true,capabilities:{}})`);
  expect(commands.some(item => (item.command as any)?.type === 'switch_session')).toBe(false);
  window.eval('handleRpcEvent({type:"agent_end",session_id:"business",_web_busy:false})');
  expect(commands.filter(item => (item.command as any)?.type === 'switch_session')).toEqual([
    { type: 'rpc_command', command: { type: 'switch_session', session_id: 'business', read_only: true } },
  ]);
});

it('does not let the reconnect socket temporary child cancel page recovery', () => {
  const { window } = dom;
  commands.length = 0;
  window.eval(`Object.assign(window.__state, {
    webConnectionId: "stable", reconnectTarget: "stable", restoringPageConnection: true,
    pendingHistoryReplay: false, provisionalReconnectReady: null, sessionId: null,
    conversationMode: "standard"
  })`);
  window.eval(`handleRpcEvent({
    type:"ready",session_id:"temporary",mode:"quick",_web_connection_id:"temporary",capabilities:{}
  })`);
  expect(window.eval('window.__state.webConnectionId')).toBe('stable');
  expect(window.eval('window.__state.restoringPageConnection')).toBe(true);
  expect(window.eval('window.__state.sessionId')).toBeNull();
  expect(window.eval('window.__state.conversationMode')).toBe('standard');
  expect(commands).toEqual([]);

  window.eval(`handleRpcEvent({
    type:"ready",session_id:"business",mode:"long_task",_reconnect:true,
    _web_connection_id:"stable",_web_busy:true,capabilities:{}
  })`);
  expect(window.eval('window.__state.sessionId')).toBe('business');
  expect(window.eval('window.__state.restoringPageConnection')).toBe(false);
  expect(window.eval('window.__state.pendingHistoryReplay')).toBe(true);
});

it('accepts the explicitly marked fresh-session fallback after reconnect failure', () => {
  const { window } = dom;
  window.eval(`Object.assign(window.__state, {
    webConnectionId: "stale", reconnectTarget: "stale", restoringPageConnection: true,
    pendingHistoryReplay: false, provisionalReconnectReady: null, sessionId: null
  }); handleRpcEvent({
    type:"ready",session_id:"fresh",mode:null,_web_connection_id:"fresh",
    _web_reconnect_fallback:true,_web_busy:false,capabilities:{}
  })`);
  expect(window.eval('window.__state.webConnectionId')).toBe('fresh');
  expect(window.eval('window.__state.sessionId')).toBe('fresh');
  expect(window.eval('window.__state.restoringPageConnection')).toBe(false);
  expect(window.eval('window.__state.pendingHistoryReplay')).toBe(false);
});


it('keeps search setup reachable after later and provides a retryable session sync', () => {
  const { window } = dom;
  window.eval(`window.__state.sessionId = 'session-a'; handleRpcEvent({ type: 'search_setup_status', session_id: 'session-a', search: { provider: 'brave', configured: true, setupRequest: { requestId: 's', sessionId: 'session-a', runId: 'r' } } });`);
  (window.document.getElementById('search-setup-later') as HTMLButtonElement).click();
  expect((window.document.getElementById('search-setup-guide') as HTMLElement).hidden).toBe(false);
  expect((window.document.getElementById('search-setup-body') as HTMLElement).hidden).toBe(true);
  (window.document.getElementById('search-setup-toggle') as HTMLButtonElement).click();
  window.eval(`setConnectionStatus('disconnected'); setConnectionStatus('connected');`);
  (window.document.getElementById('search-setup-sync') as HTMLButtonElement).click();
  expect(commands.some(item => (item.command as Record<string, unknown>)?.type === 'reset_search_cache')).toBe(true);
  expect((window.document.getElementById('search-setup-continue') as HTMLButtonElement).disabled).toBe(true);
});

it('preserves search drafts across providers, load/save failures and blank saved keys', async () => {
  const { window } = dom;
  const search = { provider: 'brave', configured: true, providers: [
    { id: 'brave', apiKeyConfigured: true, fields: {} }, { id: 'google', apiKeyConfigured: false, fields: { cx: '' } },
  ] };
  const fetch = vi.mocked(window.fetch);
  fetch.mockResolvedValue({ ok: true, json: async () => ({ search }) } as Response);
  await window.eval('loadSearchSettings()');
  const input = window.document.getElementById('search-field-api_key') as HTMLInputElement;
  expect(input.value).toBe(''); expect(input.placeholder).toContain('已保存');
  input.value = 'draft-secret'; input.dispatchEvent(new window.Event('input'));
  const select = window.document.getElementById('search-provider-select') as HTMLSelectElement;
  select.value = 'google'; select.dispatchEvent(new window.Event('change'));
  expect((window.document.getElementById('search-field-api_key') as HTMLInputElement).value).toBe('');
  select.value = 'brave'; select.dispatchEvent(new window.Event('change'));
  expect((window.document.getElementById('search-field-api_key') as HTMLInputElement).value).toBe('draft-secret');
  fetch.mockRejectedValueOnce(new Error('offline'));
  await window.eval('saveSearchSettings()');
  expect((window.document.getElementById('search-field-api_key') as HTMLInputElement).value).toBe('draft-secret');
  expect(window.document.getElementById('search-settings-status')?.textContent).toContain('填写内容已保留');
  expect(window.document.body.textContent).not.toContain('draft-secret');
  await window.eval('saveSearchSettings()');
  expect((window.document.getElementById('search-field-api_key') as HTMLInputElement).value).toBe('');
  await window.eval('saveSearchSettings()');
  const call = fetch.mock.calls.at(-1)!;
  expect(JSON.parse((call[1] as RequestInit).body as string).fields).not.toHaveProperty('api_key');
});

it('organizes the sidebar without switching sessions or interpreting a group title as markup', () => {
  const { window } = dom;
  const doc = window.document;
  const dialog = doc.querySelector<HTMLDialogElement>('#group-dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new window.Event('close')); };
  const click = (selector: string) => doc.querySelector<HTMLElement>(selector)!.click();
  const list = { type: 'session_list', current_session_id: 'active',
    sessions: [{ id: 'previous', title: '<img>', createdAt: 0 }],
    groups: [{ id: 'one', name: 'Hedgehog-GW' }, { id: 'two', name: '<img>' }],
    membership: { previous: 'one' } };
  window.eval(`handleRpcEvent(${JSON.stringify(list)})`);
  expect(doc.querySelectorAll('#session-list img')).toHaveLength(0);
  expect(doc.querySelector('.group-toggle')!.getAttribute('aria-expanded')).toBe('false');
  click('.group-toggle');
  expect(doc.querySelector('.group-toggle')!.getAttribute('aria-expanded')).toBe('true');
  click('.group-session .group-action');
  const choice = doc.querySelector<HTMLSelectElement>('#group-choice')!;
  expect(choice.value).toBe('one');
  choice.value = 'two';
  click('#group-save');
  click('#group-save');
  expect(commands).toHaveLength(1);
  expect(commands[0]?.command).toMatchObject({ type: 'session_group', operation: 'move', group_id: 'two', session_id: 'previous' });
  window.eval(`handleRpcEvent(${JSON.stringify({ ...list, request_id: 1, membership: { previous: 'two' } })})`);
  expect(dialog.open).toBe(false);
  expect(doc.querySelector('.group-toggle')!.getAttribute('aria-expanded')).toBe('true');
  click('#create-group');
  expect(doc.querySelector<HTMLButtonElement>('#group-save')!.disabled).toBe(true);
  const input = doc.querySelector<HTMLInputElement>('#group-name')!;
  input.value = '新分组';
  input.dispatchEvent(new window.Event('input'));
  click('#group-save');
  window.eval('handleRpcEvent({type:"session_group_error",request_id:2,reason:"invalid_name"})');
  expect(doc.querySelector('#group-status')!.textContent).toContain('不重复');
  expect(dialog.open).toBe(true);
});

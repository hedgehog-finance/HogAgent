import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { executeConfigurationRequest } from '../../src/configuration-service.ts';
import { hasSearchConfig, resetSearchSettingsCache, setSearchSettingsPath, createWebSearchTool } from '../../src/tools/web-search.ts';
import { SearchSetupRuntime } from '../../src/search-setup.ts';
import { AgentToolRegistry } from '../../src/tool-registry.ts';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'hog 搜索设置 '));
  vi.stubEnv('HOGAGENT_USER_DIR', directory);
  for (const key of Object.keys(process.env)) if (/^HOGAGENT_(SEARCH|BOCHA|METASO|ZHIPU|VOLCENGINE)_/.test(key)) vi.stubEnv(key, '');
  setSearchSettingsPath(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); setSearchSettingsPath(undefined); rmSync(directory, { recursive: true, force: true }); });
const write = (value: unknown) => { writeFileSync(join(directory, 'search_settings.json'), JSON.stringify(value)); resetSearchSettingsCache(); };

it('checks only the selected provider and its required parameters without a network probe', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
  write({ provider: 'brave', providers: { tavily: { api_key: 'other-secret' } } });
  expect(hasSearchConfig()).toBe(false);
  write({ provider: 'google', providers: { google: { api_key: 'secret' } } }); expect(hasSearchConfig()).toBe(false);
  write({ provider: 'custom', providers: { custom: { api_key: 'secret', endpoint: 'https://example.invalid/search' } } }); expect(hasSearchConfig()).toBe(true);
  await executeConfigurationRequest({ type: 'get_search_settings' });
  expect(fetch).not.toHaveBeenCalled();
});

it('persists through the shared configuration API, preserves other providers and never returns keys', async () => {
  write({ provider: 'brave', providers: { brave: { api_key: 'brave-secret' }, tavily: { api_key: 'tavily-secret' } }, unknown: 'preserved' });
  const result = await executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'google', fields: { api_key: 'google-secret', cx: 'engine' } } });
  expect(JSON.stringify(result)).not.toContain('secret');
  expect(result.search).toMatchObject({ configured: true, provider: 'google' });
  const stored = JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8'));
  expect(stored).toMatchObject({ unknown: 'preserved', providers: { brave: { api_key: 'brave-secret' }, tavily: { api_key: 'tavily-secret' } } });
  await executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'google', fields: { cx: 'changed' } } });
  expect(JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8')).providers.google.api_key).toBe('google-secret');
  await expect(executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'google', fields: { command: 'bad' } } })).rejects.toThrow('Invalid search');
});

it('resets search options to the current environment without saving default fields', async () => {
  vi.stubEnv('HOGAGENT_SEARCH_PROVIDER', 'metaso');
  vi.stubEnv('HOGAGENT_METASO_MODE', 'custom-mode');
  write({ provider: 'metaso', providers: { metaso: { mode: 'old' } } });
  await executeConfigurationRequest({ type: 'save_search_settings', search: {
    provider: 'metaso', fields: { mode: 'custom-mode', range: 'all_web' },
  } });
  expect(JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8'))).toEqual({});
  vi.stubEnv('HOGAGENT_METASO_MODE', 'next-mode');
  const { search } = await executeConfigurationRequest({ type: 'get_search_settings' });
  expect(search).toMatchObject({ provider: 'metaso', providers: expect.arrayContaining([
    expect.objectContaining({ id: 'metaso', fields: expect.objectContaining({ mode: 'next-mode' }) }),
  ]) });
});

it('uses the same search defaults in the form and runtime without copying an environment key to a new endpoint', async () => {
  vi.stubEnv('HOGAGENT_SEARCH_PROVIDER', 'custom');
  vi.stubEnv('HOGAGENT_SEARCH_API_KEY', 'env-secret');
  vi.stubEnv('HOGAGENT_SEARCH_ENDPOINT', 'https://env.example');
  const save = (fields: Record<string, string>) =>
    executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'custom', fields } });
  const read = () => JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8'));
  expect(await save({ endpoint: 'https://env.example' })).toMatchObject({ search: { configured: true } });
  expect(read()).toEqual({});
  vi.stubEnv('HOGAGENT_SEARCH_ENDPOINT', 'https://next.example');
  expect((await executeConfigurationRequest({ type: 'get_settings', runtime: true })).search)
    .toMatchObject({ endpoint: 'https://next.example', apiKeyConfigured: true });
  expect(await save({ endpoint: 'https://custom.example' })).toMatchObject({ search: { configured: false } });
  expect(await save({ api_key: 'saved' })).toMatchObject({ search: { configured: true } });
  expect(await save({ endpoint: 'https://another.example' })).toMatchObject({ search: { configured: false } });
  expect(read().providers.custom).toEqual({ endpoint: 'https://another.example' });
});

it('keeps a custom endpoint scoped to its provider when the environment selects a new default', async () => {
  vi.stubEnv('HOGAGENT_SEARCH_PROVIDER', 'custom');
  await executeConfigurationRequest({ type: 'save_search_settings', search: {
    provider: 'custom', fields: { endpoint: 'https://custom.example' },
  } });
  expect(JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8')))
    .toEqual({ providers: { custom: { endpoint: 'https://custom.example' } } });
  vi.stubEnv('HOGAGENT_SEARCH_PROVIDER', 'metaso');
  vi.stubEnv('HOGAGENT_METASO_ENDPOINT', 'https://metaso.example');
  vi.stubEnv('HOGAGENT_METASO_API_KEY', 'env-secret');
  expect((await executeConfigurationRequest({ type: 'get_settings', runtime: true })).search)
    .toMatchObject({ provider: 'metaso', endpoint: 'https://metaso.example', apiKeyConfigured: true });
});

it('does not borrow a previous provider credential when switching to an unconfigured provider', async () => {
  write({ provider: 'brave', api_key: 'brave-secret', providers: { brave: { api_key: 'brave-secret' } } });
  const result = await executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'tavily', fields: {} } });
  expect(result.search).toMatchObject({ provider: 'tavily', configured: false });
});

it('does not overwrite damaged settings or crash capability reads on a null JSON root', async () => {
  for (const damaged of [null, { providers: [] }, { providers: { brave: 'damaged-secret' } }]) {
    write(damaged);
    expect(hasSearchConfig()).toBe(false);
    await expect(executeConfigurationRequest({ type: 'get_search_settings' })).rejects.toThrow('Invalid search settings file');
    await expect(executeConfigurationRequest({ type: 'save_search_settings', search: { provider: 'brave', fields: { api_key: 'replacement' } } })).rejects.toThrow('Invalid search settings file');
    expect(JSON.parse(readFileSync(join(directory, 'search_settings.json'), 'utf8'))).toEqual(damaged);
  }
});

it('emits no startup request and only one demand-driven request per Run, bound to the current session', async () => {
  const emit = vi.fn(); let owner = { sessionId: 's', runId: 'r' };
  const runtime = new SearchSetupRuntime(() => owner, emit);
  expect(runtime.snapshot().setupRequest).toBeUndefined(); expect(emit).not.toHaveBeenCalled();
  runtime.requestSetup(); runtime.requestSetup();
  expect(emit).toHaveBeenCalledTimes(1); expect(runtime.snapshot().setupRequest).toMatchObject(owner);
  owner = { sessionId: 's', runId: '' };
  expect(runtime.snapshot().setupRequest).toMatchObject({ sessionId: 's', runId: 'r' });
  write({ provider: 'brave', api_key: 'secret' });
  runtime.notify();
  expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({ run_id: 'r', search: { configured: true, setupRequest: { sessionId: 's', runId: 'r' } } });
  owner = { sessionId: 'other', runId: 'next' }; expect(runtime.snapshot().setupRequest).toBeUndefined();
  runtime.startRun(); expect(emit.mock.calls.at(-1)?.[0].search.setupRequest).toBeUndefined();
  write({ provider: 'brave', api_key: 'secret' });
  const count = emit.mock.calls.length; runtime.requestSetup(); expect(emit).toHaveBeenCalledTimes(count);
});

it('an unconfigured builtin directs the model to existing alternatives and the existing settings without exposing credentials', async () => {
  const result = await createWebSearchTool().execute('search', { query: 'latest information' });
  const text = JSON.stringify(result);
  expect(text).toContain('search settings'); expect(text).toContain('web_fetch/fetch');
  expect(text).not.toContain('HOGAGENT_SEARCH_API_KEY');
});

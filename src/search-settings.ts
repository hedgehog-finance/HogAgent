/** Search configuration belongs to HogAgent; clients only receive redacted form data. */
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { getSystemDir } from './config.ts';
import { ALL_PROVIDERS, getProviderName, hasSearchApiKey, hasSearchConfig, searchOptionDefault, resetSearchSettingsCache } from './tools/web-search.ts';

const EXTRA_FIELDS: Record<string, string[]> = {
  google: ['cx'], custom: ['endpoint'], bocha: ['endpoint', 'freshness', 'categories'],
  metaso: ['endpoint', 'mode', 'range'], zhipu: ['base_url', 'model'], volcengine: ['endpoint', 'model'],
};
interface SearchSettings extends Record<string, unknown> {
  provider?: string;
  providers?: Record<string, Record<string, unknown>>;
}
export const SearchSettingsPatchSchema = Type.Object({
  provider: Type.Union(ALL_PROVIDERS.map(name => Type.Literal(name))),
  fields: Type.Record(Type.String(), Type.String({ maxLength: 4096 })),
}, { additionalProperties: false });

export function readSearchSettingsFile(): SearchSettings {
  const path = join(getSystemDir(), 'search_settings.json');
  if (!existsSync(path)) return {};
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('Cannot read search settings; check the local configuration file'); }
  if (!isRecord(value) || (value.providers !== undefined && (!isRecord(value.providers) || Object.values(value.providers).some(provider => !isRecord(provider))))) {
    throw new Error('Invalid search settings file');
  }
  return value as SearchSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readSearchConfiguration() {
  resetSearchSettingsCache();
  const stored = readSearchSettingsFile();
  const provider = getProviderName();
  return {
    provider, configured: hasSearchConfig(),
    providers: ALL_PROVIDERS.map(name => {
      const saved = stored.providers?.[name] ?? {};
      const fields = Object.fromEntries((EXTRA_FIELDS[name] ?? []).map(field => [field, String(saved[field] ?? (name === provider ? stored[field] : undefined) ?? searchOptionDefault(name, field) ?? '')]));
      return { id: name, apiKeyConfigured: hasSearchApiKey(name), fields };
    }),
  };
}

export function saveSearchProvider(provider: string, fields: Record<string, string>): void {
  if (!ALL_PROVIDERS.includes(provider)) throw new Error('Unsupported search provider');
  const allowed = new Set(['api_key', ...(EXTRA_FIELDS[provider] ?? [])]);
  if (Object.entries(fields).some(([key, value]) => !allowed.has(key) || typeof value !== 'string' || value.length > 4096)) throw new Error('Invalid search configuration fields');
  const existing = readSearchSettingsFile();
  // Move legacy top-level fields into their own provider before selecting another one.
  const previousProvider = existing.provider || (process.env.HOGAGENT_SEARCH_PROVIDER || 'custom').toLowerCase();
  if (previousProvider !== provider && ALL_PROVIDERS.includes(previousProvider)) {
    const original = { ...existing.providers?.[previousProvider] };
    for (const field of ['api_key', ...(EXTRA_FIELDS[previousProvider] ?? [])]) {
      if (existing[field] !== undefined) original[field] ??= existing[field];
      delete existing[field];
    }
    if (Object.keys(original).length) existing.providers = { ...existing.providers, [previousProvider]: original };
  }
  const previous = existing.providers?.[provider] ?? {};
  const next = { ...previous, ...fields };
  for (const [key, value] of Object.entries(next)) if (value === '') delete next[key];
  // Preserve a legacy top-level key only for its already selected provider.
  if (!('api_key' in fields) && !next.api_key && previousProvider === provider && existing.api_key) next.api_key = existing.api_key;
  // Keep keys and their destination together. Only non-credential options inherit new defaults.
  for (const key of EXTRA_FIELDS[provider] ?? []) {
    const fallback = searchOptionDefault(provider, key);
    if (fallback === undefined) continue;
    if (previousProvider === provider && !(key in fields)) next[key] ??= existing[key];
    const destination = key === 'endpoint' || key === 'base_url';
    if (destination) {
      const prior = previous[key] ?? (previousProvider === provider ? existing[key] : undefined) ?? fallback;
      if (!('api_key' in fields) && (next[key] ?? fallback) !== prior) delete next.api_key;
      if (next.api_key && fallback) next[key] ??= fallback;
    }
    if ((next[key] === fallback && !(destination && next.api_key)) || next[key] === undefined) delete next[key];
    if (previousProvider === provider) delete existing[key];
  }
  const providers = { ...existing.providers, [provider]: next };
  if (!Object.keys(next).length) delete providers[provider];
  const settings: SearchSettings = { ...existing, provider, active_provider: provider, providers };
  if (!Object.keys(providers).length) delete settings.providers;
  if (!next.api_key && provider === (process.env.HOGAGENT_SEARCH_PROVIDER || "custom").toLowerCase()) {
    delete settings.provider;
    delete settings.active_provider;
  }
  if (next.api_key) settings.api_key = next.api_key; else delete settings.api_key;
  // An unpinned provider may change with the environment. Only mirror its
  // legacy endpoint when the file also identifies the owner of that endpoint.
  if (provider === 'custom') {
    if (settings.provider && next.endpoint) settings.endpoint = next.endpoint;
    else delete settings.endpoint;
  }
  mkdirSync(getSystemDir(), { recursive: true });
  const path = join(getSystemDir(), 'search_settings.json'), temp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, JSON.stringify(settings, null, 2), { mode: 0o600 }); renameSync(temp, path); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
  resetSearchSettingsCache();
}

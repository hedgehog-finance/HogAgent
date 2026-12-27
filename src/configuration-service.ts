/** Session-free management API. HogAgent owns its configuration and provider discovery. */
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getProjectRoot, getSystemDir, getSystemConfigSnapshot, loadSystemConfig, saveSystemPreferences, SANDBOX_MODES, loadPersistedLlmSettings, loadSkillApiConfig, mergeLlmSettingsPatch, resolveLlmPreferences, resolveModelPreference, savePersistedLlmSettings, saveSkillApiConfig, type PersistedLlmSettings } from "./config.ts";
import { sameProviderEndpoint, fetchModelsForProvider } from "./model-updater.ts";
import { HEDGEHOG_DEFAULT_BASE_URL, HEDGEHOG_DEFAULT_MODEL_ID, getConfiguredThinkingLevels, selectDefaultModelConfig } from "./model-utils.ts";
import { isSkillDisabledInDevelopment } from './development-skill-policy.ts';
import { AutomationSettingsPatchSchema, getAutomationSettings, saveAutomationSettings } from "./automation/config.ts";
import { checkAutomationEnvironment, getAutomationInstallationStatus, installAutomation, requestAutomationPermissions } from "./automation/installer.ts";
import { SearchSettingsPatchSchema, readSearchConfiguration, saveSearchProvider } from './search-settings.ts';

const Fields = Type.Record(Type.String(), Type.Unknown());
const EndpointFields = {
  provider: Type.Optional(Type.String()), apiKey: Type.Optional(Type.String()),
  baseUrl: Type.Optional(Type.String()), modelId: Type.Optional(Type.String()),
};
const Settings = Type.Object({
  ...EndpointFields,
  providerApiKeys: Type.Optional(Type.Record(Type.String(), Type.String())),
  audit: Type.Optional(Type.Union([Type.Object({
    ...EndpointFields,
    minPassScore: Type.Optional(Type.Number()),
    maxIterations: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  }, { additionalProperties: true }), Type.Null()])),
  compaction: Type.Optional(Type.Object({
    autoCompactThreshold: Type.Optional(Type.Number({ exclusiveMinimum: 0, exclusiveMaximum: 1 })),
  }, { additionalProperties: true })),
}, { additionalProperties: true });
const Llm = Type.Object({ apiKey: Type.String(), provider: Type.Optional(Type.String()), model: Type.Optional(Type.String()), baseUrl: Type.Optional(Type.String()) }, { additionalProperties: false });
export const ConfigurationRequestSchema = Type.Union([
  Type.Object({ type: Type.Literal('get_search_settings') }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('save_search_settings'), search: SearchSettingsPatchSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("get_automation") }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("check_automation") }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("repair_automation") }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("request_automation_permissions") }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("save_automation"), automation: AutomationSettingsPatchSchema, userId: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("get_settings"), runtime: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("save_settings"), system: Type.Object({
    sandboxMode: Type.Optional(Type.Union(SANDBOX_MODES.map(mode => Type.Literal(mode)))),
    explicitCache: Type.Optional(Type.Boolean()), showCacheStats: Type.Optional(Type.Boolean()),
    compressorEnabled: Type.Optional(Type.Boolean()), compressThreshold: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
    subagentMaxTurns: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  }, { additionalProperties: false }) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("save_settings"), settings: Settings }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("sync_credentials"), llm: Type.Optional(Llm), apiKey: Type.Optional(Type.String()), workspace: Type.Optional(Type.String()) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("refresh_models"), provider: Type.Optional(Type.String()), baseUrl: Type.Optional(Type.String()), apiKey: Type.Optional(Type.String()) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("configure_skill"), name: Type.String(), config: Fields }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("get_skill_config"), name: Type.String() }, { additionalProperties: false }),
]);
export type ConfigurationRequest = Static<typeof ConfigurationRequestSchema>;

/** Shared with the in-session refresh_models RPC; credentials never come from Gateway keys.json. */
export async function listConfiguredModels(input: { provider?: string; baseUrl?: string; apiKey?: string }) {
  const settings = loadPersistedLlmSettings(true);
  const provider = input.provider || settings.provider || "hedgehog";
  const active = provider === (settings.provider || "hedgehog");
  const boundUrl = (active ? settings.baseUrl : undefined) ?? settings.providerBaseUrls?.[provider];
  const baseUrl = input.baseUrl ?? boundUrl;
  const sameEndpoint = sameProviderEndpoint(provider, baseUrl, boundUrl);
  const cachedUrl = settings.providerBaseUrls?.[provider];
  const cachedKey = (active ? settings.apiKey : undefined)
    ?? (sameProviderEndpoint(provider, cachedUrl, boundUrl) ? settings.providerApiKeys?.[provider] : undefined);
  const apiKey = input.apiKey ?? (sameEndpoint ? cachedKey : undefined);
  const models = (await fetchModelsForProvider(provider, baseUrl, apiKey)).map(model => ({
    ...model, thinkingLevels: getConfiguredThinkingLevels(provider, model.id),
  }));
  const preferred = resolveModelPreference(settings).modelId;
  const modelId = active && sameEndpoint && preferred
    ? settings.modelId ?? selectDefaultModelConfig(provider, models)?.id ?? preferred : "";
  return { provider, baseUrl: baseUrl || "", modelId, models,
    ...(models.length ? {} : { error: apiKey || provider === "custom" ? `${provider} has no available models` : "LLM Key is required" }) };
}

function syncLlm(input: Static<typeof Llm>): PersistedLlmSettings {
  const current = loadPersistedLlmSettings(true);
  const provider = input.provider || "hedgehog";
  const next = structuredClone(current);
  next.providerApiKeys = { ...current.providerApiKeys };
  if (input.apiKey) next.providerApiKeys[provider] = input.apiKey;
  else delete next.providerApiKeys[provider];
  const baseUrl = input.baseUrl || (provider === "hedgehog" ? HEDGEHOG_DEFAULT_BASE_URL : undefined);
  if (provider === 'hedgehog') {
    next.providerBaseUrls = { ...current.providerBaseUrls };
    if (baseUrl && input.apiKey) next.providerBaseUrls[provider] = baseUrl;
    else delete next.providerBaseUrls[provider];
  }
  if (!current.provider || current.provider === provider) {
    next.provider = provider;
    next.apiKey = input.apiKey;
    // A key rotation must not replace a user's return to the implicit default.
    if (!current.modelId && input.apiKey && input.model && (provider !== "hedgehog" || !current.provider || !current.apiKey)) next.modelId = input.model;
    // A managed Hedgehog key belongs to the issuing service environment.
    // Carry its endpoint with the key when switching local/test/production.
    if (baseUrl && input.apiKey && (provider === "hedgehog" || !current.baseUrl)) next.baseUrl = baseUrl;
  }
  if (current.audit?.provider === provider) {
    next.audit = { ...current.audit, apiKey: input.apiKey };
    if (baseUrl && input.apiKey && (provider === "hedgehog" || !next.audit.baseUrl)) next.audit.baseUrl = baseUrl;
  }
  if (JSON.stringify(next) !== JSON.stringify(current)) savePersistedLlmSettings(next);
  return loadPersistedLlmSettings(true);
}

function syncSkillKeys(apiKey: string, workspace?: string): void {
  const config = loadSkillApiConfig(true);
  const names = new Set(Object.keys(config).filter(name => name.startsWith("hedgehog-")));
  const dirs = [join(getSystemDir(), "skills"), join(getProjectRoot(), "skills"), ...(workspace ? [join(workspace, ".hogagent", "skills")] : [])];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith("hedgehog-") && existsSync(join(dir, entry.name, "SKILL.md"))) names.add(entry.name);
    }
  }
  for (const name of names) {
    if (isSkillDisabledInDevelopment(name)) continue;
    if (config[name]?.["api-key"] !== apiKey) saveSkillApiConfig(name, { "api-key": apiKey });
  }
}

export async function executeConfigurationRequest(input: unknown, onAutomationProgress?: (status: import("./automation/types.ts").AutomationSnapshot) => void): Promise<Record<string, unknown>> {
  if (!Value.Check(ConfigurationRequestSchema, input)) throw new Error("Invalid HogAgent configuration request");
  switch (input.type) {
    case 'get_search_settings': return { search: readSearchConfiguration() };
    case 'save_search_settings': {
      saveSearchProvider(input.search.provider, input.search.fields);
      return { search: readSearchConfiguration() };
    }
    case "get_automation": return { automation: getAutomationSettings(), status: getAutomationInstallationStatus() };
    case "request_automation_permissions": return { automation: getAutomationSettings(), status: await requestAutomationPermissions() };
    case "check_automation": {
      const status = await checkAutomationEnvironment();
      return { automation: getAutomationSettings(), status };
    }
    case "repair_automation": {
      const status = await installAutomation(onAutomationProgress, { repair: true });
      return { automation: getAutomationSettings(), status };
    }
    case "save_automation": {
      const previous = getAutomationSettings();
      const automation = saveAutomationSettings(input.automation, input.userId);
      const status = automation.enabled && !previous.enabled
        ? await installAutomation(onAutomationProgress) : await checkAutomationEnvironment();
      return { automation: getAutomationSettings(), status };
    }
    case "get_settings": {
      const settings = loadPersistedLlmSettings(true);
      if (!input.runtime) return { settings: resolveModelPreference(settings) };
      const { automation: _automation, ...system } = getSystemConfigSnapshot(loadSystemConfig(true));
      const search = readSearchConfiguration();
      const active = search.providers.find(entry => entry.id === search.provider);
      // A displayed fallback depth must not become an explicit model/depth selection
      // when a legacy client submits the form after typing a different model ID.
      const form = resolveLlmPreferences(settings);
      if (settings.thinkingLevel === undefined) delete form.thinkingLevel;
      return { settings: form, system, search: {
        provider: search.provider, endpoint: active?.fields.endpoint, apiKeyConfigured: active?.apiKeyConfigured,
      } };
    }
    case "save_settings": {
      if ("system" in input) {
        saveSystemPreferences(input.system);
        return { ok: true };
      }
      const current = loadPersistedLlmSettings(true);
      const patch = { ...input.settings } as PersistedLlmSettings;
      if (input.settings.audit === null) delete patch.audit;
      const next = mergeLlmSettingsPatch(current, patch);
      // Full settings forms may echo a preference retained by a model-only save.
      // Validate a new selection without rejecting an unchanged saved preference.
      const selectionChanged = next.thinkingLevel !== (current.thinkingLevel ?? "medium")
        || (next.provider || 'hedgehog') !== (current.provider || 'hedgehog')
        || (next.modelId || HEDGEHOG_DEFAULT_MODEL_ID) !== (current.modelId || HEDGEHOG_DEFAULT_MODEL_ID);
      if (patch.thinkingLevel !== undefined && selectionChanged) {
        const levels = getConfiguredThinkingLevels(next.provider || 'hedgehog', next.modelId || HEDGEHOG_DEFAULT_MODEL_ID);
        if (!levels.some(level => level === patch.thinkingLevel)) throw new Error('当前模型不支持该思考深度');
      }
      savePersistedLlmSettings(next);
      const saved = loadPersistedLlmSettings(true);
      const settings = resolveLlmPreferences(saved);
      // Reload resolves omitted defaults locally. A model-only confirmation must
      // not announce an implicit depth as an explicit user selection.
      if (saved.thinkingLevel === undefined && patch.thinkingLevel === undefined) delete settings.thinkingLevel;
      return { settings };
    }
    case "sync_credentials": {
      const settings = input.llm ? syncLlm(input.llm) : loadPersistedLlmSettings(true);
      if (input.apiKey !== undefined) syncSkillKeys(input.apiKey, input.workspace);
      return { settings: resolveModelPreference(settings) };
    }
    case "refresh_models": return listConfiguredModels(input);
    case "configure_skill":
      saveSkillApiConfig(input.name, input.config);
      return { ok: true };
    case "get_skill_config": return { config: loadSkillApiConfig(true)[input.name] || {} };
  }
}

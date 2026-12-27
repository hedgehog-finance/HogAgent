import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getSystemConfigSnapshot, loadConfig, loadSystemConfig, savePersistedLlmSettings,
  mergeLlmSettingsPatch, saveSkillApiConfig, saveSystemConfig,
} from "../../src/config.ts";

let root: string;
const read = (name: string) => JSON.parse(readFileSync(join(root, name), "utf8"));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hog-overrides-"));
  vi.stubEnv("HOGAGENT_USER_DIR", root);
  for (const key of ["PROVIDER", "API_KEY", "BASE_URL"]) vi.stubEnv("HOGAGENT_LLM_" + key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("restores omitted defaults, preserving unrelated options and explicit false overrides", () => {
  const defaults = getSystemConfigSnapshot({});
  saveSystemConfig({
    sandboxMode: "disabled", explicitCache: false, showCacheStats: false,
    automation: { enabled: true, headless: false },
    extensions: [
      { name: "content-compressor", enabled: false, config: { textThreshold: defaults.compressThreshold } },
      { name: "sub-agent", enabled: false, config: { maxTurns: defaults.subagentMaxTurns, other: 123 } },
    ],
  });
  expect(read("hogagent.json")).toEqual({
    automation: { enabled: true },
    extensions: [{ name: "sub-agent", enabled: false, config: { other: 123 } }],
  });
  expect(getSystemConfigSnapshot()).toEqual({ ...defaults, automation: { enabled: true, headless: false } });
  saveSystemConfig({ ...loadSystemConfig(), extensions: [], automation: defaults.automation });
  expect(read("hogagent.json")).toEqual({});
});

it("follows changed audit defaults after reset, retaining zero retries and explicit shutdown", () => {
  vi.stubEnv("HOGAGENT_AUDIT_PROVIDER", "custom");
  vi.stubEnv("HOGAGENT_AUDIT_MODEL_ID", "test-model");
  vi.stubEnv("HOGAGENT_AUDIT_MAX_ITERATIONS", "4");
  vi.stubEnv("HOGAGENT_AUDIT_MIN_PASS_SCORE", "83");
  savePersistedLlmSettings({ audit: { maxIterations: 0 } });
  expect(loadConfig().auditModel?.maxIterations).toBe(0);
  savePersistedLlmSettings({ thinkingLevel: "medium", quickThinkingLevel: "off",
    compaction: { autoCompactThreshold: 0.75 }, audit: { minPassScore: 83, maxIterations: 4 } });
  expect(read("llm-settings.json")).toEqual({});
  vi.stubEnv("HOGAGENT_AUDIT_MAX_ITERATIONS", "7");
  vi.stubEnv("HOGAGENT_AUDIT_MIN_PASS_SCORE", "90");
  expect(loadConfig().auditModel).toMatchObject({ maxIterations: 7, minPassScore: 90 });
  savePersistedLlmSettings({ audit: { provider: "close" } });
  expect(loadConfig().auditModel).toBeUndefined();
});

it("uses environment credentials only for the same provider and inference address", () => {
  for (const prefix of ["HOGAGENT_LLM_", "HOGAGENT_AUDIT_"]) {
    vi.stubEnv(prefix + "PROVIDER", "custom");
    vi.stubEnv(prefix + "API_KEY", "fixture");
    vi.stubEnv(prefix + "BASE_URL", "https://first.test/v1/");
  }
  vi.stubEnv("HOGAGENT_AUDIT_MODEL_ID", "fixture-model");
  savePersistedLlmSettings({ provider: "custom", baseUrl: "https://first.test/v1" });
  expect(loadConfig().llmProvider.apiKey).toBe("fixture");
  savePersistedLlmSettings({ baseUrl: "https://second.test/v1", audit: { baseUrl: "https://second.test/v1" } });
  const changed = loadConfig();
  expect(changed.llmProvider.apiKey).toBe("");
  expect(changed.auditModel?.apiKey).toBe("");
  expect(process.env.HOGAGENT_LLM_API_KEY).toBe("");
  expect(read("llm-settings.json")).not.toHaveProperty("apiKey");
});

it("does not inherit the Hedgehog endpoint when switching to another provider", () => {
  vi.stubEnv("HOGAGENT_LLM_API_KEY", "fixture");
  savePersistedLlmSettings({ provider: "openai" });
  expect(loadConfig().llmProvider).toMatchObject({ provider: "openai", apiKey: "", baseUrl: "" });
  expect(process.env.HOGAGENT_LLM_BASE_URL).toBe("");
  expect(process.env.HOGAGENT_LLM_API_KEY).toBe("");
});

it("keeps cached keys paired to their original endpoint during main and audit changes", () => {
  const previous = { provider: "custom", baseUrl: "https://first.test/v1", apiKey: "first",
    audit: { provider: "custom", baseUrl: "https://first.test/v1", apiKey: "first-audit" },
    providerApiKeys: { hedgehog: "managed" }, providerBaseUrls: { hedgehog: "https://test.example/v1" } };
  for (const provider of ["custom", "hedgehog"]) {
    const target = { provider, baseUrl: "https://other.test/v1" };
    const next = mergeLlmSettingsPatch(previous, { ...target, audit: target });
    expect(next).toMatchObject({ apiKey: "", audit: { apiKey: "" }, providerApiKeys: { hedgehog: "managed" } });
  }
  const updated = mergeLlmSettingsPatch(previous, { apiKey: "fresh" });
  expect(updated.providerBaseUrls?.custom).toBe("https://first.test/v1");
  expect(mergeLlmSettingsPatch(updated, {provider: "hedgehog"})).toMatchObject({apiKey:"managed", baseUrl:"https://test.example/v1"});
  const switched = mergeLlmSettingsPatch({ ...previous, providerApiKeys: { custom: "first" } }, {
    provider: "hedgehog", apiKey: "rotated", baseUrl: "https://new.test/v1", audit: { provider: "hedgehog" },
  });
  expect(switched.audit).toMatchObject({ apiKey: "rotated", baseUrl: "https://new.test/v1" });
  expect(mergeLlmSettingsPatch(switched, {provider:"custom"})).toMatchObject({apiKey:"first",baseUrl:"https://first.test/v1"});
});

it("keeps the shared skill API key while returning the long task flag to default", () => {
  saveSkillApiConfig("data", { "api-key": "fixture", isLongTaskSpecific: true });
  saveSkillApiConfig("data", { isLongTaskSpecific: false });
  expect(read("skills_config.json")).toEqual({ data: { "api-key": "fixture" } });
});

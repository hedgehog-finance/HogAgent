import { hostname } from "node:os";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { loadSystemConfig, saveSystemConfig } from "../config.ts";

export const AUTOMATION_CONSENT_VERSION = "2026-11-02";
export const AUTOMATION_CONSENT_TEXT = "开启“电脑与浏览器自动操作”，即授权 HogAgent 在你下达的任务范围内，使用这台电脑的桌面、浏览器及已登录应用，自动点击、输入、操作文件和提交信息。操作可能产生误点击、误提交、数据泄露、文件损失或费用等风险。涉及最终扣款时，模型会依据对话中的明确授权操作，缺少授权时询问并等待。此规则属于模型软约束，无法保证所有支付都被拦截。请在你信任并愿意授权操作的电脑和账号上启用。";
export const AUTOMATION_CUA_SERVER = "hogagent-cua";
export const AUTOMATION_PLAYWRIGHT_SERVER = "hogagent-playwright";

export const AutomationSettingsPatchSchema = Type.Object({
  enabled: Type.Boolean(),
  headless: Type.Optional(Type.Boolean()),
  consentVersion: Type.Optional(Type.Literal(AUTOMATION_CONSENT_VERSION)),
}, { additionalProperties: false });
export type AutomationSettingsPatch = Static<typeof AutomationSettingsPatchSchema>;
export interface AutomationSettings {
  enabled: boolean;
  headless: boolean;
  consentVersion?: string;
  consent?: { userId: string; host: string; acceptedAt: string; version: string };
}

export function getAutomationSettings(): AutomationSettings {
  const saved = loadSystemConfig().automation;
  const consent = saved?.consent;
  return {
    ...saved,
    enabled: saved?.enabled === true && consent?.version === AUTOMATION_CONSENT_VERSION
      && consent.host === hostname() && typeof consent.userId === "string" && consent.userId.trim().length > 0
      && Number.isFinite(Date.parse(consent.acceptedAt)),
    headless: saved?.headless === true,
  };
}

/** Only the host settings boundary supplies userId; model tools cannot grant consent. */
export function saveAutomationSettings(input: unknown, userId: string): AutomationSettings {
  if (!Value.Check(AutomationSettingsPatchSchema, input)) throw new Error("Invalid automation settings");
  if (typeof userId !== "string" || !userId.trim()) throw new Error("Automation consent requires an authenticated host user");
  const system = loadSystemConfig();
  const previous = getAutomationSettings();
  if (input.enabled && !previous.enabled && input.consentVersion !== AUTOMATION_CONSENT_VERSION) {
    throw new Error("Read the computer automation notice and select 启用并安装 before enabling automation");
  }
  const next: AutomationSettings = {
    ...previous,
    enabled: input.enabled,
    headless: input.headless ?? previous.headless,
    ...(input.enabled && !previous.enabled ? {
      consentVersion: AUTOMATION_CONSENT_VERSION,
      consent: { userId, host: hostname(), acceptedAt: new Date().toISOString(), version: AUTOMATION_CONSENT_VERSION },
    } : {}),
  };
  saveSystemConfig({ ...system, automation: next });
  return next;
}

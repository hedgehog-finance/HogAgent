import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTOMATION_CONSENT_VERSION, getAutomationSettings, saveAutomationSettings } from "../../src/automation/config.ts";
import { assertArchivePath, automationRoot, getAutomationInstallationStatus, installAutomation, verifyReleaseArchive } from "../../src/automation/installer.ts";
import { managedAutomationServers } from "../../src/automation/servers.ts";
import { WebAutomationSessionStore } from "../../src/automation/web-sessions.ts";
import { loadSystemConfig, saveSystemConfig } from "../../src/config.ts";
import { executeConfigurationRequest } from "../../src/configuration-service.ts";

describe("managed automation installation and consent", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "hog-automation-install-")); vi.stubEnv("HOGAGENT_USER_DIR", root); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });
  it("requires the displayed consent version and records host attribution without erasing other preferences", () => {
    saveSystemConfig({ showCacheStats: true });
    expect(() => saveAutomationSettings({ enabled: true }, "alice")).toThrow(/notice/);
    const saved = saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    expect(saved.consent).toMatchObject({ userId: "alice", version: AUTOMATION_CONSENT_VERSION });
    expect(saved.consent?.host).toBeTruthy();
    expect(loadSystemConfig().showCacheStats).toBe(true);
    expect(getAutomationSettings().enabled).toBe(true);
    expect(saveAutomationSettings({ enabled: false }, "alice").enabled).toBe(false);
    expect(managedAutomationServers("session-a")).toEqual([]);
  });
  it("does not treat an unacknowledged saved enabled flag as consent", () => {
    saveSystemConfig({ automation: { enabled: true, headless: false } });
    expect(getAutomationSettings().enabled).toBe(false);
  });
  it("requires fresh host consent after copying settings from another computer", () => {
    const original = saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    saveSystemConfig({ automation: { ...original, consent: { ...original.consent!, host: "another-computer" } } });
    expect(getAutomationSettings().enabled).toBe(false);
    expect(() => saveAutomationSettings({ enabled: true }, "alice")).toThrow(/notice/);
    expect(() => saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, " ")).toThrow(/authenticated/);
  });
  it("verifies archives before extraction and rejects corruption", () => {
    const bytes = Buffer.from("release fixture");
    for (const algorithm of ["sha256", "sha512"] as const) {
      const integrity = algorithm === "sha256" ? `sha256:${createHash(algorithm).update(bytes).digest("hex")}` : `sha512-${createHash(algorithm).update(bytes).digest("base64")}`;
      expect(() => verifyReleaseArchive(bytes, integrity)).not.toThrow();
      expect(() => verifyReleaseArchive(Buffer.from("corrupt"), integrity)).toThrow(/checksum/);
    }
    expect(() => verifyReleaseArchive(bytes, `invalid${createHash("sha512").update(bytes).digest("base64")}`)).toThrow(/integrity/);
  });
  it.each(["../secret", "/etc/passwd", "C:/Windows/file", "C:\\Windows\\file", "package/../../secret"])("rejects archive traversal %s", path => {
    expect(() => assertArchivePath(path)).toThrow(/Unsafe/);
  });
  it("accepts Chinese and spaced release paths", () => { expect(() => assertArchivePath("package/中文 空格/app.js")).not.toThrow(); });
  it("keeps a failed download unavailable, releases the installation lock and allows explicit retry", async () => {
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const first = await installAutomation();
    expect(first.installation).toMatchObject({ status: "error", error: "offline" });
    expect(first.browser.status).toBe("not_installed");
    expect(existsSync(join(automationRoot(), "install.lock"))).toBe(false);
    expect((await installAutomation()).installation.status).toBe("error");
  });
  it("returns the latest disabled settings when another terminal disables an in-flight enable request", async () => {
    const result = await executeConfigurationRequest({ type: "save_automation", userId: "alice", automation: { enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION } }, () => {
      saveAutomationSettings({ enabled: false }, "alice");
    });
    expect(result.automation).toMatchObject({ enabled: false });
    expect(result.status).toMatchObject({ enabled: false });
  });
  it("does not start another installer while an existing owner holds the installation lock", async () => {
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    mkdirSync(automationRoot(), { recursive: true });
    writeFileSync(join(automationRoot(), "install.lock"), JSON.stringify({ pid: process.pid }));
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    await expect(installAutomation()).rejects.toThrow(/already running/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("reclaims a proven dead installer without treating its stale progress as active", async () => {
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    const lock = join(automationRoot(), "install.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: 424242, token: "dead-owner" }));
    writeFileSync(join(automationRoot(), "installation.json"), JSON.stringify({ installingPid: 424242, progress: "stale" }));
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("dead"), { code: "ESRCH" }); });
    expect(getAutomationInstallationStatus().installation).toMatchObject({ status: "error" });
    expect(getAutomationInstallationStatus().installation.progress).toBeUndefined();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await installAutomation()).installation.error).toBe("offline");
    expect(existsSync(lock)).toBe(false);
  });
  it("always releases an owned lock when installation metadata cannot be read", async () => {
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    mkdirSync(automationRoot(), { recursive: true });
    writeFileSync(join(automationRoot(), "installation.json"), "{broken");
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    expect((await installAutomation()).installation.status).toBe("error");
    expect(existsSync(join(automationRoot(), "install.lock"))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not reclaim malformed ownership records even when their PID is dead", async () => {
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    const lock = join(automationRoot(), "install.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: 424242 }));
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("dead"), { code: "ESRCH" }); });
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    await expect(installAutomation()).rejects.toThrow(/owner cannot be verified/);
    expect(existsSync(lock)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("persists only admitted WebUI automation sessions and removes cancelled runs", () => {
    const path = join(root, "index.json");
    const store = new WebAutomationSessionStore(path);
    const saved = { connectionId: "conn-1", sessionId: "session-1", user: "alice", workspace: join(root, "中文 空格"), mode: "standard" as const, updatedAt: new Date().toISOString() };
    store.put(saved);
    store.put({ ...saved, mode: "long_task" });
    expect(store.list()).toEqual([{ ...saved, mode: "long_task" }]);
    expect(JSON.stringify(store.list())).not.toContain("approved");
    store.remove(saved.connectionId);
    expect(store.list()).toEqual([]);
    store.put(saved);
    expect(store.list()).toEqual([]);
    store.start(saved.connectionId);
    store.put(saved);
    expect(store.list()).toEqual([saved]);
  });
});

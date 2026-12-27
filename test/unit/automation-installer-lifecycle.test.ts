import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AUTOMATION_CONSENT_VERSION, saveAutomationSettings } from "../../src/automation/config.ts";
import { automationRoot, checkAutomationEnvironment, getAutomationInstallationStatus, installAutomation, requestAutomationPermissions } from "../../src/automation/installer.ts";
import { managedAutomationServers } from "../../src/automation/servers.ts";
import { CUA_VERSION, PLAYWRIGHT_MCP_VERSION } from "../../src/automation/releases.ts";
import { acquireDesktopLease } from "../../src/automation/desktop-lock.ts";

const mocks = vi.hoisted(() => ({ exec: vi.fn(), observe: vi.fn(), windowsStartup: vi.fn(), archives: new Map<string, Uint8Array>(), root: "", system: {}, existingMacApp: false }));
vi.mock("../../src/automation/windows-driver.ts", () => ({ ensureWindowsDriverAutostart: mocks.windowsStartup }));
vi.mock("../../src/mcp/client-manager.ts", () => ({ ExternalMcpClientManager: class {
  async initialize() {}
  async observeAutomation(...args: unknown[]) { return mocks.observe(...args); }
  async close() {}
} }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: Parameters<typeof fs.existsSync>[0]) => path === "/Applications/CuaDriver.app" ? mocks.existingMacApp : fs.existsSync(path) };
});
vi.mock("../../src/config.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/config.ts")>(),
  getSystemDir: () => mocks.root,
  loadSystemConfig: () => mocks.system,
  saveSystemConfig: (value: object) => { mocks.system = value; },
}));
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: mocks.exec }) };
});
vi.mock("../../src/automation/releases.ts", async () => {
  const { default: JSZip } = await import("jszip");
  const { createHash } = await import("node:crypto");
  const make = async (name: string, files: Record<string, string>) => {
    const zip = new JSZip();
    for (const [path, value] of Object.entries(files)) zip.file(path, value);
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const url = `https://fixture.invalid/${name.replaceAll("/", "-")}.zip`;
    mocks.archives.set(url, bytes);
    return { name, url, integrity: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
  };
  const cua = await make("cua", { "cua-driver": "driver fixture", "cua-driver.exe": "driver fixture", "CuaDriver.app/Contents/MacOS/cua-driver": "driver fixture" });
  return {
    CUA_VERSION: "0.38.0", PLAYWRIGHT_MCP_VERSION: "0.0.84",
    CUA_ARCHIVES: { "linux-arm64": cua, "linux-x64": cua, "win32-arm64": cua, "win32-x64": cua, "darwin-arm64": cua, "darwin-x64": cua },
    PLAYWRIGHT_ARCHIVES: await Promise.all([
      make("@playwright/mcp", { "cli.js": "mcp fixture" }),
      make("playwright", { "cli.js": "pw fixture", "index.mjs": "pw fixture" }),
      make("playwright-core", { "package.json": "{}" }),
    ]),
  };
});

describe("automation installer lifecycle without native processes", () => {
  let root: string;
  const nativeProcess = process;
  const setPlatform = (platform: NodeJS.Platform) => {
    vi.stubGlobal("process", Object.defineProperty(Object.create(nativeProcess), "platform", { value: platform }));
  };
  const write = (path: string, value = "fixture") => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
  const installed = (browser = true) => {
    const base = join(automationRoot(), "existing 中文 空格");
    const state = { cuaCommand: join(base, "cua-driver.exe"), cuaVersion: CUA_VERSION,
      playwrightCli: join(base, "node_modules", "@playwright", "mcp", "cli.js"), playwrightVersion: PLAYWRIGHT_MCP_VERSION,
      browserPath: join(automationRoot(), `browsers-${PLAYWRIGHT_MCP_VERSION}`) };
    write(state.cuaCommand); write(state.playwrightCli);
    for (const file of ["playwright/cli.js", "playwright/index.mjs", "playwright-core/package.json"]) write(join(base, "node_modules", file));
    if (browser) write(join(state.browserPath, ".installed"), PLAYWRIGHT_MCP_VERSION);
    write(join(automationRoot(), "installation.json"), JSON.stringify(state));
    return state;
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hog-installer-lifecycle-"));
    mocks.root = root; mocks.system = {}; mocks.existingMacApp = false;
    vi.stubEnv("HOGAGENT_USER_DIR", root);
    vi.stubEnv("DISPLAY", ""); vi.stubEnv("WAYLAND_DISPLAY", "");
    vi.stubEnv("CUA_DRIVER_RS_ENABLE_WAYLAND", "");
    mocks.observe.mockReset().mockResolvedValue({ text: "desktop", images: [{ type: "image", data: "screen", mimeType: "image/png" }] });
    mocks.windowsStartup.mockReset().mockResolvedValue({ status: "configured" });
    setPlatform("linux");
    saveAutomationSettings({ enabled: true, consentVersion: AUTOMATION_CONSENT_VERSION }, "alice");
    mocks.exec.mockReset().mockImplementation(async (_command, args, options) => {
      if (args.includes("install")) mkdirSync(options.env.PLAYWRIGHT_BROWSERS_PATH, { recursive: true });
      if (args.includes("get_desktop_state")) return { stdout: JSON.stringify({ screenshot_png_b64: "screen", screenshot_mime_type: "image/png" }), stderr: "" };
      return { stdout: "{}", stderr: "" };
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const bytes = mocks.archives.get(url);
      return bytes ? new Response(new Uint8Array(bytes).buffer) : new Response(null, { status: 404 });
    }));
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

  it('opens only the official Mac grant helper and still requires a fresh permission check', async () => {
    setPlatform('darwin'); const state = installed();
    const snapshot = await requestAutomationPermissions();
    expect(mocks.exec).toHaveBeenCalledWith(state.cuaCommand, ['permissions', 'grant'], expect.objectContaining({ timeout: 30000 }));
    expect(snapshot.desktop.status).toBe('permission_required');
    expect(snapshot.setup).toMatchObject({ platform: 'darwin', canRequestPermissions: true });
    expect(snapshot.setup?.steps.join(' ')).toContain('终端聊天中的同意不能代替');
    expect(existsSync(join(automationRoot(), 'desktop.lock'))).toBe(false);
    expect(existsSync(join(automationRoot(), 'install.lock'))).toBe(false);
    mocks.exec.mockImplementation(async (_command, args) => ({ stdout: args.includes('status') ? JSON.stringify({ accessibility: true, screen_recording: true, source: { attribution: 'driver-daemon' } }) : JSON.stringify({ screenshot_png_b64: 'image' }) }));
    expect((await checkAutomationEnvironment()).desktop.status).toBe('available');
    expect(mocks.exec.mock.calls.filter(([, args]) => args.includes('grant'))).toHaveLength(1);
  });
  it.each(['linux', 'win32'])('does not issue Mac grants on %s', async platform => {
    setPlatform(platform as NodeJS.Platform); installed();
    expect(getAutomationInstallationStatus().setup?.platform).toBe(platform);
    await expect(requestAutomationPermissions()).rejects.toThrow('只有 macOS');
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it.each(['darwin', 'win32'] as const)('passes explicit empty JSON to the %s desktop probe instead of waiting for piped stdin', async platform => {
    setPlatform(platform); const state = installed();
    mocks.exec.mockImplementation(async (_command, args) => {
      if (args[0] === 'permissions') return { stdout: JSON.stringify({ accessibility: true, screen_recording: true, source: { attribution: 'driver-daemon' } }), stderr: '' };
      if (args[0] === 'call') {
        // Matches the native CLI: absent positional JSON switches to stdin input.
        if (args[2] !== '{}') throw Object.assign(new Error('waiting for stdin EOF'), { killed: true, signal: 'SIGTERM' });
        return { stdout: JSON.stringify({ screenshot_png_b64: 'verified-capture' }), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    });
    expect((await checkAutomationEnvironment()).desktop.status).toBe('available');
    expect(mocks.exec).toHaveBeenCalledWith(state.cuaCommand,
      ['call', 'get_desktop_state', '{}', ...(platform === 'win32' ? ['--socket', '\\\\.\\pipe\\cua-driver'] : [])],
      expect.objectContaining({ timeout: 15000 }));
    expect(mocks.exec.mock.calls.some(([, args]) => args.includes('grant'))).toBe(false);
  });
  it('does not install, enable or replace a missing Driver when requesting permissions', async () => {
    setPlatform('darwin');
    await expect(requestAutomationPermissions()).rejects.toThrow('请先启用');
    installed(); saveAutomationSettings({ enabled: false }, 'alice');
    await expect(requestAutomationPermissions()).rejects.toThrow('请先启用');
    expect(mocks.exec).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps permission uncertainty explicit and does not take an uncertain desktop lease', async () => {
    setPlatform('darwin'); installed();
    mocks.exec.mockRejectedValueOnce(new Error('permission timeout with private output'));
    expect((await requestAutomationPermissions()).desktop).toMatchObject({ status: 'permission_required', reason: expect.not.stringContaining('private output') });
    write(join(automationRoot(), 'desktop.lock', 'owner.json'), JSON.stringify({ pid: process.pid, token: 'uncertain-owner', expiresAt: Date.now() + 30_000, uncertain: true, activeCall: true }));
    mocks.exec.mockClear();
    await expect(requestAutomationPermissions()).rejects.toThrow('旧桌面调用');
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it("repair downloads verified packages and reinstalls Chromium even when a stale completion marker exists", async () => {
    const previous = installed();
    const status = await installAutomation(undefined, { repair: true });
    expect(status.installation.status).toBe("available");
    expect(status.browser.status).toBe("available");
    expect(status.desktop.status).toBe("unavailable");
    expect(status.headless).toBe(true);
    const calls = mocks.exec.mock.calls;
    expect(calls.some(([, args]) => args.includes("install") && args.includes("chromium") && args.includes("--force"))).toBe(true);
    const saved = JSON.parse(readFileSync(join(automationRoot(), "installation.json"), "utf8"));
    expect(saved.playwrightCli).not.toBe(previous.playwrightCli);
    expect(saved.cuaCommand).not.toBe(previous.cuaCommand);
    expect(existsSync(previous.playwrightCli)).toBe(true);
    expect(existsSync(previous.cuaCommand)).toBe(true);
  });
  it('does not repair shared runtimes while a computer action owns the desktop', async () => {
    installed();
    const lease = await acquireDesktopLease(join(automationRoot(), 'desktop.lock'), AbortSignal.timeout(1000));
    try {
      await expect(installAutomation(undefined, { repair: true })).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
      expect(mocks.exec).not.toHaveBeenCalled();
      await lease.assertOwned();
    } finally { await lease.release(); }
  });
  it('keeps an uncertain desktop lock intact and refuses repair before changing installation state', async () => {
    installed();
    const path = join(automationRoot(), 'installation.json');
    const initial = readFileSync(path, 'utf8');
    write(join(automationRoot(), 'desktop.lock', 'owner.json'), JSON.stringify({ pid: process.pid, token: 'unknown-effect', expiresAt: Date.now() + 30_000, uncertain: true, activeCall: true }));
    await expect(installAutomation(undefined, { repair: true })).rejects.toThrow('旧桌面调用');
    expect(readFileSync(path, 'utf8')).toBe(initial);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.exec).not.toHaveBeenCalled();
  });
  it("does not expose incomplete or differently pinned components to MCP", () => {
    const state = installed();
    expect(managedAutomationServers("session/中文")).toHaveLength(2);
    rmSync(join(state.browserPath, ".installed"));
    expect(managedAutomationServers("session/中文").map(server => server.name)).toEqual(["hogagent-cua"]);
    write(join(automationRoot(), "installation.json"), JSON.stringify({ ...state, cuaVersion: "different" }));
    expect(managedAutomationServers("session/中文")).toEqual([]);
  });
  it("retains an existing macOS app whose code signature differs from the pinned archive", async () => {
    setPlatform("darwin"); installed(); mocks.existingMacApp = true;
    mocks.exec.mockImplementation(async (command, args, options) => {
      if (args.includes("install")) mkdirSync(options.env.PLAYWRIGHT_BROWSERS_PATH, { recursive: true });
      if (command.includes("PlistBuddy")) return { stdout: args[1].includes("Identifier") ? "com.trycua.driver" : CUA_VERSION, stderr: "" };
      if (args.includes("--display")) return { stdout: "", stderr: `CDHash=${args.at(-1) === "/Applications/CuaDriver.app" ? "def456" : "abc123"}` };
      return { stdout: "{}", stderr: "" };
    });
    const status = await installAutomation(undefined, { repair: true });
    expect(status.installation.error).toMatch(/signature.*not be replaced/);
    expect(mocks.exec.mock.calls.some(([command]) => command === "/usr/bin/open")).toBe(false);
    expect(existsSync("/Applications/CuaDriver.app")).toBe(true);
  });
  it("does not report a marker alone as a usable browser before a successful probe", async () => {
    installed();
    expect(getAutomationInstallationStatus().browser.status).toBe("unavailable");
    mocks.exec.mockRejectedValue(new Error("missing system library"));
    expect((await checkAutomationEnvironment()).browser.status).toBe("unavailable");
  });
  it("keeps both modalities unavailable when the user disabled external MCP without changing that preference", async () => {
    installed();
    mocks.system = { ...mocks.system, extensions: [{ name: "external-mcp", enabled: false }] };
    const status = await checkAutomationEnvironment();
    expect(status.browser).toMatchObject({ status: "unavailable", reason: expect.stringContaining("external-mcp") });
    expect(status.desktop.status).toBe("unavailable");
    expect(mocks.exec).not.toHaveBeenCalled();
    expect(mocks.system).toMatchObject({ extensions: [{ name: "external-mcp", enabled: false }] });
  });
  it("uses Windows named pipe arguments and preserves paths containing Chinese and spaces", async () => {
    setPlatform("win32");
    const state = installed();
    const servers = managedAutomationServers("C:\\中文 空格\\session");
    expect(servers[0]!.transport).toMatchObject({ command: state.cuaCommand, args: ["mcp", "--socket", "\\\\.\\pipe\\cua-driver"] });
    expect(servers[1]!.transport).toMatchObject({ command: process.execPath });
    const status = await checkAutomationEnvironment();
    expect(status.headless).toBe(false);
    expect(status.desktop.status).toBe("available");
    expect(mocks.exec.mock.calls.some(([command, args]) => command === state.cuaCommand && JSON.stringify(args) === JSON.stringify(["call", "get_desktop_state", "{}", "--socket", "\\\\.\\pipe\\cua-driver"]))).toBe(true);
  });
  it.each([
    ["darwin", ["mcp"]],
    ["linux", ["mcp", "--direct", "--grant", "existing-profile"]],
  ] as const)("uses the documented %s MCP execution path without changing an existing daemon's grants", (platform, args) => {
    setPlatform(platform); installed();
    expect(managedAutomationServers("session-a")[0]!.transport).toMatchObject({ args });
  });
  it("stops after disabling during Chromium install and never registers or starts a Windows driver", async () => {
    setPlatform("win32");
    installed(false);
    mocks.exec.mockImplementation(async (_command, args, options) => {
      if (args.includes("install")) {
        mkdirSync(options.env.PLAYWRIGHT_BROWSERS_PATH, { recursive: true });
        saveAutomationSettings({ enabled: false }, "alice");
      }
      return { stdout: "{}", stderr: "" };
    });
    const status = await installAutomation();
    expect(status.enabled).toBe(false);
    expect(mocks.exec.mock.calls).toHaveLength(1);
    expect(mocks.windowsStartup).not.toHaveBeenCalled();
    expect(existsSync(join(automationRoot(), `browsers-${PLAYWRIGHT_MCP_VERSION}`, ".installed"))).toBe(false);
    expect(existsSync(join(automationRoot(), "install.lock"))).toBe(false);
  });
  it("uses the owned Windows interactive launcher and preserves a setup refusal until repair", async () => {
    setPlatform("win32"); const state = installed();
    mocks.windowsStartup.mockResolvedValueOnce({ status: "unavailable", reason: "Existing task belongs to another user" });
    const unavailable = await installAutomation();
    expect(mocks.windowsStartup).toHaveBeenCalledWith(state.cuaCommand, expect.any(AbortSignal));
    expect(unavailable.desktop).toMatchObject({ status: "unavailable", reason: expect.stringContaining("another user") });
    expect(unavailable.browser.status).toBe("available");
    expect((await checkAutomationEnvironment()).desktop.status).toBe("unavailable");
    expect((await installAutomation()).desktop.status).toBe("available");
    expect(mocks.exec.mock.calls.some(([, args]) => args.includes("autostart"))).toBe(false);
  });
  it("a disabled settings update cannot be replaced by an older in-flight environment check", async () => {
    setPlatform("win32"); installed();
    mocks.exec.mockImplementationOnce(async () => {
      saveAutomationSettings({ enabled: false }, "alice");
      return { stdout: "{}", stderr: "" };
    });
    expect((await checkAutomationEnvironment()).enabled).toBe(false);
    expect(mocks.exec.mock.calls).toHaveLength(1);
  });
  it("reports X11, XWayland and native Wayland separately using a real capture probe", async () => {
    installed(); vi.stubEnv("DISPLAY", ":0");
    expect((await checkAutomationEnvironment()).desktop.reason).toContain("X11");
    vi.stubEnv("WAYLAND_DISPLAY", "wayland-0"); vi.stubEnv("XDG_CURRENT_DESKTOP", "GNOME");
    vi.stubEnv("CUA_DRIVER_RS_ENABLE_WAYLAND", "");
    expect((await checkAutomationEnvironment()).desktop.reason).toContain("XWayland");
    vi.stubEnv("DISPLAY", "");
    expect((await checkAutomationEnvironment()).desktop.status).toBe("unavailable");
    vi.stubEnv("CUA_DRIVER_RS_ENABLE_WAYLAND", "1");
    expect((await checkAutomationEnvironment()).desktop.reason).toContain("Wayland (GNOME)");
    expect(managedAutomationServers("session")[0]!.managedEnvironment).toHaveProperty("CUA_DRIVER_RS_ENABLE_WAYLAND", "1");
    mocks.observe.mockRejectedValue(new Error("capture refused"));
    expect((await checkAutomationEnvironment()).desktop.status).toBe("unavailable");
  });
});

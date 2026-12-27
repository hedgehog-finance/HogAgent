import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync, mkdirSync, statSync } from "node:fs";
import { chmod, cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { getSystemDir, isExtensionEnabled, loadSystemConfig } from "../config.ts";
import { writePrivateMcpJson } from "../mcp/config.ts";
import { getAutomationSettings } from "./config.ts";
import { CUA_ARCHIVES, CUA_VERSION, PLAYWRIGHT_ARCHIVES, PLAYWRIGHT_MCP_VERSION, type ReleaseArchive } from "./releases.ts";
import type { AutomationSnapshot } from "./types.ts";
import { ensureWindowsDriverAutostart } from "./windows-driver.ts";
import { automationSetup } from './setup.ts';
import { acquireDesktopLease } from './desktop-lock.ts';

const exec = promisify(execFile);
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
interface Installation { cuaCommand?: string; playwrightCli?: string; cuaVersion?: string; playwrightVersion?: string; browserPath?: string; cuaSetupError?: string; error?: string; progress?: string; installingPid?: number }
export function automationRoot(): string { return join(getSystemDir(), "automation"); }
function installationPath(): string { return join(automationRoot(), "installation.json"); }
export function readAutomationInstallation(): Installation {
  try { return JSON.parse(readFileSync(installationPath(), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error("Cannot read automation installation state"); }
}
function saveInstallation(state: Installation): void { writePrivateMcpJson(installationPath(), state); }
function processIsDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
function isFile(path: string | undefined): boolean {
  try { return Boolean(path && statSync(path).isFile()); } catch { return false; }
}
export function installedAutomationComponents(state = readAutomationInstallation()): { cua: boolean; playwright: boolean; browser: boolean } {
  const cua = state.cuaVersion === CUA_VERSION && isFile(state.cuaCommand);
  const playwright = state.playwrightVersion === PLAYWRIGHT_MCP_VERSION && isFile(state.playwrightCli)
    && ["playwright/cli.js", "playwright/index.mjs", "playwright-core/package.json"].every(file => isFile(resolve(dirname(state.playwrightCli!), "..", "..", file)));
  let browser = false;
  try { browser = playwright && Boolean(state.browserPath) && readFileSync(join(state.browserPath!, ".installed"), "utf8") === PLAYWRIGHT_MCP_VERSION; } catch { /* Missing or partial browser installation. */ }
  return { cua, playwright, browser };
}

/** Reclaim only a proven dead owner; a live, unknown or malformed owner is never removed. */
async function acquireInstallLock(path: string): Promise<() => Promise<void>> {
  const token = randomUUID();
  const ownerPath = join(path, "owner.json");
  const readOwner = async (): Promise<{ pid: number; token: string } | undefined> => {
    try {
      const owner = JSON.parse(await readFile(ownerPath, "utf8"));
      return owner && Number.isSafeInteger(owner.pid) && owner.pid > 0 && typeof owner.token === "string" && owner.token ? owner : undefined;
    } catch { return undefined; }
  };
  for (;;) {
    try { await mkdir(path, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = await readOwner();
      if (!owner || !processIsDead(owner.pid)) throw new Error("Automation installation is already running or its lock owner cannot be verified");
      const claim = join(path, "reclaim");
      let claimed = false;
      let moved = false;
      try {
        await mkdir(claim); claimed = true;
        const current = await readOwner();
        if (current?.token === owner.token && processIsDead(current.pid)) {
          const retired = `${path}.retired-${token}`;
          await rename(path, retired); moved = true;
          await rm(retired, { recursive: true, force: true });
        }
      } catch (error) {
        if (!["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      } finally { if (claimed && !moved) await rm(claim, { recursive: true, force: true }); }
      if (!moved) throw new Error("Automation installation is already running or its lock is being repaired");
    }
  }
  try { await writeFile(ownerPath, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }), { flag: "wx", mode: 0o600 }); }
  catch (error) { await rm(path, { recursive: true, force: true }); throw error; }
  return async () => { if ((await readOwner())?.token === token) await rm(path, { recursive: true, force: true }); };
}
export function verifyReleaseArchive(bytes: Uint8Array, integrity: string): void {
  if (!/^(sha256:[0-9a-f]{64}|sha512-[A-Za-z0-9+/]{86}==)$/.test(integrity)) throw new Error("Invalid automation release integrity");
  const sha256 = integrity.startsWith("sha256:");
  const expected = integrity.slice(7);
  const actual = createHash(sha256 ? "sha256" : "sha512").update(bytes).digest(sha256 ? "hex" : "base64");
  if (actual !== expected) throw new Error("Automation release checksum mismatch");
}
export function assertArchivePath(path: string): void {
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.includes("\\") || path.split("/").includes("..")) {
    throw new Error("Unsafe path in automation release archive");
  }
}
async function download(archive: ReleaseArchive, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const response = await fetch(archive.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
  if (!response.ok || !response.body) throw new Error(`Automation download failed (${response.status})`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_ARCHIVE_BYTES) throw new Error("Automation download exceeds size limit");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  signal.throwIfAborted();
  verifyReleaseArchive(bytes, archive.integrity);
  return bytes;
}
async function unpack(archive: ReleaseArchive, destination: string, signal: AbortSignal, stripPackage = false): Promise<void> {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const bytes = await download(archive, signal);
  if (archive.url.endsWith(".zip")) {
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes);
    for (const entry of Object.values(zip.files)) {
      signal.throwIfAborted();
      assertArchivePath((entry as typeof entry & { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name);
      assertArchivePath(entry.name);
      if (entry.dir) continue;
      const target = join(destination, entry.name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await entry.async("nodebuffer"), { flag: "wx", mode: 0o600 });
    }
    return;
  }
  const file = join(destination, ".release.tgz");
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  const listing = await exec("tar", ["-tf", file], { maxBuffer: 8 * 1024 * 1024, windowsHide: true, signal });
  listing.stdout.split(/\r?\n/).filter(Boolean).forEach(assertArchivePath);
  await exec("tar", ["-xf", file, "-C", destination, ...(stripPackage ? ["--strip-components=1"] : [])], { windowsHide: true, signal });
  await rm(file);
}
async function findInstalled(root: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(root, entry.name);
    if (entry.name === name) return path;
    if (entry.isDirectory()) { const found = await findInstalled(path, name); if (found) return found; }
  }
  return undefined;
}
export function getAutomationInstallationStatus(): AutomationSnapshot {
  const config = getAutomationSettings();
  const state = readAutomationInstallation();
  const { cua: cuaInstalled, browser: browserInstalled } = installedAutomationComponents(state);
  const interrupted = state.installingPid && processIsDead(state.installingPid);
  const error = interrupted ? "Previous automation installation stopped unexpectedly; select repair to retry" : state.error;
  return {
    enabled: config.enabled, preferred: "cua", paymentPolicy: "conversation", pending: [],
    setup: automationSetup(config.enabled, cuaInstalled && !state.installingPid),
    headless: config.headless || process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY,
    desktop: { status: !config.enabled ? "disabled" : !cuaInstalled ? "not_installed" : "unavailable", ...(cuaInstalled ? { reason: "Run environment check to verify the current desktop and OS permissions" } : {}) },
    browser: { status: !config.enabled ? "disabled" : browserInstalled ? "unavailable" : "not_installed", ...(browserInstalled ? { reason: "Run environment check to verify Chromium and required OS libraries" } : {}) },
    installation: { status: state.installingPid && !interrupted ? "installing" : error ? "error" : cuaInstalled && browserInstalled ? "available" : "not_installed", ...(error ? { error } : {}), ...(state.progress && !interrupted ? { progress: state.progress } : {}) },
  };
}

/** Only the trusted configuration channel may request OS UI; this grants nothing. */
export async function requestAutomationPermissions(): Promise<AutomationSnapshot> {
  const status = getAutomationInstallationStatus();
  if (!status.setup?.canRequestPermissions) throw new Error('请先启用并完成安装；只有 macOS 支持此授权入口，其他系统请按执行电脑的引导操作');
  const lease = await acquireDesktopLease(join(automationRoot(), 'desktop.lock'), AbortSignal.timeout(2000));
  let releaseInstall: (() => Promise<void>) | undefined;
  try {
    releaseInstall = await acquireInstallLock(join(automationRoot(), 'install.lock'));
    if (!getAutomationSettings().enabled) throw new Error('电脑自动操作已停用');
    const state = readAutomationInstallation();
    if (state.installingPid || !installedAutomationComponents(state).cua) throw new Error('安装状态已改变，请重新检查');
    await lease.assertOwned();
    try {
      await exec(state.cuaCommand!, ['permissions', 'grant'], { timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 });
    } catch {
      // The grant helper may exit before the user finishes in System Settings.
      // Never expose its output or treat a launched prompt as successful consent.
      status.desktop = { status: 'permission_required', reason: '系统授权尚未确认。请在执行 Mac 完成辅助功能和屏幕录制授权，按系统提示重新打开 CuaDriver 后重新检查。' };
      return getAutomationSettings().enabled ? status : getAutomationInstallationStatus();
    }
    status.desktop = { status: 'permission_required', reason: '授权引导已请求。请在执行 Mac 完成系统授权并重新打开 CuaDriver，然后点击重新检查；打开引导不代表权限已生效。' };
    return getAutomationSettings().enabled ? status : getAutomationInstallationStatus();
  } finally { try { await releaseInstall?.(); } finally { await lease.release(); } }
}

/** Probes are read-only: they never grant OS consent or change a browser profile. */
export async function checkAutomationEnvironment(): Promise<AutomationSnapshot> {
  const status = getAutomationInstallationStatus();
  if (!status.enabled) return status;
  if (!isExtensionEnabled("external-mcp", loadSystemConfig().extensions)) {
    const reason = "The external-mcp extension is disabled; enable it and restart HogAgent before using desktop or browser automation";
    return { ...status, desktop: { status: "unavailable", reason }, browser: { status: "unavailable", reason } };
  }
  const state = readAutomationInstallation();
  if (installedAutomationComponents(state).browser && state.playwrightCli && state.browserPath) {
    try {
      const entry = resolve(dirname(state.playwrightCli), "..", "..", "playwright", "index.mjs");
      await exec(process.execPath, ["--input-type=module", "-e",
        "const {pathToFileURL}=await import('node:url'); const {chromium}=await import(pathToFileURL(process.argv[1]).href); const browser=await chromium.launch({headless:true}); await browser.close();", entry],
      { timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: state.browserPath } });
      status.browser = { status: "available" };
    } catch {
      status.browser = { status: "unavailable", reason: "Chromium launch probe failed; repair the browser installation and install required OS libraries" };
    }
  }
  if (!getAutomationSettings().enabled) return getAutomationInstallationStatus();
  if (!installedAutomationComponents(state).cua || !state.cuaCommand) return status;
  if (state.cuaSetupError) {
    status.desktop = { status: "unavailable", reason: `${state.cuaSetupError}; resolve the host condition, then repair the managed startup configuration` };
    return status;
  }
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    status.desktop = { status: "unavailable", reason: "No Linux display session; headless browser remains available" };
    return status;
  }
  if (process.platform === "linux" && process.env.WAYLAND_DISPLAY && !process.env.DISPLAY && process.env.CUA_DRIVER_RS_ENABLE_WAYLAND !== "1") {
    status.desktop = { status: "unavailable", reason: "Wayland session detected without XWayland; native Cua Wayland requires the host's CUA_DRIVER_RS_ENABLE_WAYLAND=1 opt-in and compositor permissions" };
    return status;
  }
  try {
    const options = { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
    if (process.platform === "darwin") {
      const { stdout } = await exec(state.cuaCommand, ["permissions", "status", "--json"], options);
      if (!getAutomationSettings().enabled) return getAutomationInstallationStatus();
      const permissions = JSON.parse(stdout);
      if (permissions.accessibility !== true || permissions.screen_recording !== true || permissions.source?.attribution !== "driver-daemon") {
        status.desktop = { status: "permission_required", reason: "Grant Accessibility and Screen Recording to CuaDriver.app locally, then check again" };
        return status;
      }
    }
    if (process.platform === "linux") {
      // `cua-driver call` requires a daemon, while Linux uses the official
      // direct MCP runtime. Probe that same path through the existing Client.
      const { ExternalMcpClientManager } = await import("../mcp/client-manager.ts");
      const manager = new ExternalMcpClientManager(process.cwd(), () => "automation-probe", () => join(automationRoot(), "probe"));
      try {
        await manager.initialize();
        const observation = await manager.observeAutomation({ serverName: "hogagent-cua", toolName: "get_desktop_state", args: {} }, AbortSignal.timeout(15_000));
        if (!observation.images?.length) throw new Error("Driver cannot capture the current desktop");
      } finally { await manager.close(); }
    } else {
      // Windows always connects to the interactive-session daemon. Failure
      // must not start a replacement runtime in Session 0.
      // Without explicit JSON, the CLI waits for EOF on execFile's open stdin pipe.
      const args = ["call", "get_desktop_state", "{}", ...(process.platform === "win32" ? ["--socket", "\\\\.\\pipe\\cua-driver"] : [])];
      const { stdout } = await exec(state.cuaCommand, args, options);
      const result: unknown = JSON.parse(stdout);
      const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
      // Cua's finite CLI projects structuredContent and merges its image as
      // screenshot_png_b64; it does not print the original MCP content array.
      if (record.error || record.isError === true || record.status === "refused" || typeof record.screenshot_png_b64 !== "string" || !record.screenshot_png_b64) throw new Error("Driver cannot capture the current desktop");
    }
    const linuxRoute = process.env.WAYLAND_DISPLAY
      ? `Wayland (${process.env.XDG_CURRENT_DESKTOP || "unknown compositor"}); ${process.env.CUA_DRIVER_RS_ENABLE_WAYLAND === "1" ? "native compositor limits apply" : "XWayland windows only"}`
      : "X11; toolkit-specific input limits apply";
    status.desktop = { status: "available", ...(process.platform === "linux" ? { reason: linuxRoute } : {}) };
  } catch {
    status.desktop = { status: "unavailable", reason: process.platform === "win32" ? "Check the HogAgent-CuaDriver task and the same Windows account's unlocked interactive desktop, then retry environment check; Session 0 cannot control apps" : "Cua desktop probe failed; check the logged-in desktop, Driver runtime and system permissions" };
  }
  return getAutomationSettings().enabled ? status : getAutomationInstallationStatus();
}

/** Runs only after explicit enable/repair; no shell script, sudo or system binary replacement. */
export async function installAutomation(onProgress?: (status: AutomationSnapshot) => void, options: { repair?: boolean } = {}): Promise<AutomationSnapshot> {
  const initialSettings = getAutomationSettings();
  if (!initialSettings.enabled) return getAutomationInstallationStatus();
  mkdirSync(automationRoot(), { recursive: true, mode: 0o700 });
  const lockPath = join(automationRoot(), "install.lock");
  // Repair can replace shared browser files or alter Driver startup. Use the
  // same lock order as permission setup: desktop ownership, then installation.
  const desktopLease = await acquireDesktopLease(join(automationRoot(), 'desktop.lock'), AbortSignal.timeout(2000));
  let releaseLock: () => Promise<void>;
  try { releaseLock = await acquireInstallLock(lockPath); }
  catch (error) { await desktopLease.release(); throw error; }
  const stage = join(automationRoot(), `staging-${randomUUID()}`);
  const controller = new AbortController();
  const assertEnabled = () => {
    const current = getAutomationSettings();
    if (!current.enabled || current.consent?.acceptedAt !== initialSettings.consent?.acceptedAt) {
      controller.abort(new Error("Automation was disabled or its authorization changed; installation stopped"));
    }
    controller.signal.throwIfAborted();
  };
  // Stop downloads/child processes even when disabling occurs inside a long stage.
  const cancellation = setInterval(() => { try { assertEnabled(); } catch { /* AbortSignal carries the reason to pending work. */ } }, 100);
  cancellation.unref();
  let state: Installation = {};
  const progress = (message: string) => {
    assertEnabled();
    state = { ...state, installingPid: process.pid, progress: message, error: undefined }; saveInstallation(state); onProgress?.(getAutomationInstallationStatus());
    assertEnabled();
  };
  try {
    state = readAutomationInstallation();
    await mkdir(stage, { recursive: true });
    progress("Installing pinned Playwright MCP and Chromium");
    if (options.repair || !installedAutomationComponents(state).playwright) {
      const target = join(automationRoot(), `playwright-${PLAYWRIGHT_MCP_VERSION}`);
      const staging = join(stage, "playwright");
      for (const archive of PLAYWRIGHT_ARCHIVES) { assertEnabled(); await unpack(archive, join(staging, "node_modules", archive.name), controller.signal, true); }
      assertEnabled();
      // A previous partial directory is never executed or overwritten.
      const destination = existsSync(target) ? `${target}-${randomUUID()}` : target;
      await rename(staging, destination);
      state.playwrightCli = join(destination, "node_modules", "@playwright", "mcp", "cli.js");
      state.playwrightVersion = PLAYWRIGHT_MCP_VERSION;
    }
    if (!state.playwrightCli || !installedAutomationComponents(state).playwright) throw new Error("Verified Playwright release is incomplete");
    state.browserPath = join(automationRoot(), `browsers-${PLAYWRIGHT_MCP_VERSION}`);
    if (options.repair || !installedAutomationComponents(state).browser) {
      assertEnabled();
      const playwrightCli = resolve(dirname(state.playwrightCli), "..", "..", "playwright", "cli.js");
      await exec(process.execPath, [playwrightCli, "install", "chromium", ...(options.repair ? ["--force"] : [])], { timeout: 600_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal: controller.signal, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: state.browserPath } });
      assertEnabled();
      await writeFile(join(state.browserPath, ".installed"), PLAYWRIGHT_MCP_VERSION);
    }
    assertEnabled();
    saveInstallation(state);
    progress("Installing pinned Cua Driver");
    if (options.repair || !installedAutomationComponents(state).cua) {
      const archive = CUA_ARCHIVES[`${process.platform}-${process.arch}`];
      if (!archive) throw new Error(`Cua Driver release unavailable for ${process.platform}/${process.arch}`);
      const cuaStage = join(stage, "cua");
      await unpack(archive, cuaStage, controller.signal);
      assertEnabled();
      if (process.platform === "darwin") {
        const app = await findInstalled(cuaStage, "CuaDriver.app");
        if (!app) throw new Error("Official archive does not contain CuaDriver.app");
        await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { signal: controller.signal });
        const destination = "/Applications/CuaDriver.app";
        if (existsSync(destination)) {
          await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", destination], { signal: controller.signal });
          const bundle = await exec("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", join(destination, "Contents", "Info.plist")], { signal: controller.signal });
          const version = await exec("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", join(destination, "Contents", "Info.plist")], { signal: controller.signal });
          if (bundle.stdout.trim() !== "com.trycua.driver" || version.stdout.trim() !== CUA_VERSION) throw new Error("Existing CuaDriver.app has a different identity/version and will not be replaced; update it explicitly to the pinned release");
          const signatures = await Promise.all([app, destination].map(path => exec("/usr/bin/codesign", ["--display", "--verbose=4", path], { signal: controller.signal })));
          const hashes = signatures.map(result => result.stderr.match(/^CDHash=([a-f0-9]+)$/m)?.[1]);
          if (!hashes[0] || hashes[0] !== hashes[1]) throw new Error("Existing CuaDriver.app does not match the pinned release signature and will not be replaced");
        } else {
          assertEnabled();
          await cp(app, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        }
        assertEnabled();
        await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", destination], { signal: controller.signal });
        state.cuaCommand = join(destination, "Contents", "MacOS", "cua-driver");
      } else {
        const binary = await findInstalled(cuaStage, process.platform === "win32" ? "cua-driver.exe" : "cua-driver");
        if (!binary || !(await lstat(binary)).isFile()) throw new Error("Cua Driver executable missing from verified archive");
        const destination = join(automationRoot(), `cua-${CUA_VERSION}-${randomUUID()}`);
        const relative = binary.slice(cuaStage.length + 1);
        await rename(cuaStage, destination);
        state.cuaCommand = join(destination, relative);
        if (process.platform !== "win32") await chmod(state.cuaCommand, 0o755);
      }
      state.cuaVersion = CUA_VERSION;
    }
    progress("Checking desktop permissions");
    if (process.platform === "darwin" && state.cuaCommand) {
      assertEnabled();
      await exec("/usr/bin/open", ["-g", "/Applications/CuaDriver.app", "--args", "serve", "--permission-mode", "standard", "--grant", "existing-profile"], { timeout: 15_000, signal: controller.signal });
    }
    if (process.platform === "win32" && state.cuaCommand) {
      assertEnabled();
      const startup = await ensureWindowsDriverAutostart(state.cuaCommand, controller.signal);
      assertEnabled();
      state.cuaSetupError = startup.status === "unavailable" ? startup.reason ?? "Windows interactive Driver setup was not confirmed" : undefined;
    }
    assertEnabled();
    state = { ...state, installingPid: undefined, progress: undefined, error: undefined };
    saveInstallation(state);
    return await checkAutomationEnvironment();
  } catch (error) {
    // Child output and downloaded content never enter logs or UI errors.
    const message = error instanceof Error ? error.message.split("\n")[0]!.slice(0, 300) : "Automation installation failed";
    state = { ...state, installingPid: undefined, progress: undefined, error: message };
    saveInstallation(state);
    return getAutomationInstallationStatus();
  } finally {
    clearInterval(cancellation);
    try { await rm(stage, { recursive: true, force: true }); }
    finally { try { await releaseLock(); } finally { await desktopLease.release(); } }
  }
}

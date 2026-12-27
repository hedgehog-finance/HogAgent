import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { EffectiveExternalMcpServer } from "../mcp/config.ts";
import { AUTOMATION_CUA_SERVER, AUTOMATION_PLAYWRIGHT_SERVER, getAutomationSettings } from "./config.ts";
import { automationRoot, installedAutomationComponents, readAutomationInstallation } from "./installer.ts";

export function managedAutomationServers(sessionId: string): EffectiveExternalMcpServer[] {
  const config = getAutomationSettings();
  if (!config.enabled) return [];
  const installation = readAutomationInstallation();
  const installed = installedAutomationComponents(installation);
  const common = { enabled: true, source: "system" as const, managedAutomation: true as const,
    maxConcurrency: 1, timeouts: { connectMs: 30_000, callMs: 60_000, taskForegroundMs: 0 },
    exposure: { allowedTools: ["*"], directTools: [], resourceUriPrefixes: [], allowedPrompts: [] } };
  const servers: EffectiveExternalMcpServer[] = [];
  const displayEnvironment = Object.fromEntries(["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "SESSIONNAME", "CUA_DRIVER_RS_ENABLE_WAYLAND"].filter(name => process.env[name]).map(name => [name, process.env[name]!]));
  if (installed.cua && installation.cuaCommand) {
    servers.push({ ...common, name: AUTOMATION_CUA_SERVER,
      description: "Current host desktop automation. Prefer Cua; observe before acting. Obtain explicit conversational authorization before committing a charge. OS permissions still apply.",
      transport: { type: "stdio", command: installation.cuaCommand,
        // Proxy clients cannot change the grants of a daemon already running.
        args: process.platform === "linux" ? ["mcp", "--direct", "--grant", "existing-profile"]
          : ["mcp", ...(process.platform === "win32" ? ["--socket", "\\\\.\\pipe\\cua-driver"] : [])] },
      managedEnvironment: { ...displayEnvironment, CUA_DRIVER_PERMISSION_MODE: "standard" },
    });
  }
  if (installed.browser && installation.playwrightCli && installation.browserPath) {
    const profile = join(automationRoot(), "profiles", createHash("sha256").update(sessionId).digest("hex").slice(0, 32));
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    const headless = config.headless || process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
    servers.push({ ...common, name: AUTOMATION_PLAYWRIGHT_SERVER,
      description: "DOM and headless browser automation in a dedicated browser profile. This is not the current Cua tab or its login. Do not claim a same-tab handoff without verified browser target identity. Obtain explicit conversational authorization before committing a charge.",
      transport: { type: "stdio", command: process.execPath,
        args: [installation.playwrightCli, "--browser", "chromium", "--user-data-dir", profile, ...(headless ? ["--headless"] : [])] },
      managedEnvironment: { ...displayEnvironment, PLAYWRIGHT_BROWSERS_PATH: installation.browserPath },
    });
  }
  return servers;
}

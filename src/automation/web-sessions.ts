import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { automationRoot } from "./installer.ts";
import { writePrivateMcpJson } from "../mcp/config.ts";
import { createLogger } from "../utils/logger.ts";

const log = createLogger("automation-recovery");

export interface RecoverableWebSession {
  connectionId: string;
  sessionId: string;
  user: string;
  workspace: string;
  mode: "standard" | "long_task";
  updatedAt: string;
}
/** Only admitted computer runs are indexed; ordinary chat history never auto-runs. */
export class WebAutomationSessionStore {
  private readonly path: string;
  constructor(path = join(automationRoot(), "web-sessions")) { this.path = path; }
  private entryPath(connectionId: string): string { return join(this.path, `${createHash("sha256").update(connectionId).digest("hex")}.json`); }
  list(): RecoverableWebSession[] {
    if (!existsSync(this.path)) return [];
    const entries: RecoverableWebSession[] = [];
    for (const name of readdirSync(this.path)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name) || existsSync(join(this.path, `${name}.stopped`))) continue;
      try {
        const entry = JSON.parse(readFileSync(join(this.path, name), "utf8"));
        if (!entry || typeof entry !== "object" || entry.stopped
          || typeof entry.connectionId !== "string" || !entry.connectionId
          || typeof entry.sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(entry.sessionId)
          || typeof entry.user !== "string" || !entry.user || typeof entry.workspace !== "string" || !entry.workspace
          || !["standard", "long_task"].includes(entry.mode)
          || this.entryPath(entry.connectionId) !== join(this.path, name)) throw new Error("Invalid recovery entry");
        entries.push(entry);
      } catch {
        // Keep evidence for repair. One damaged/stale entry must not stop the
        // Web server or prevent unrelated sessions from recovering.
        log.warn("Skipping unreadable automation session index; original retained", { file: name });
      }
    }
    return entries;
  }
  put(entry: RecoverableWebSession): void {
    const target = this.entryPath(entry.connectionId);
    if (existsSync(`${target}.stopped`)) return;
    // Separate files avoid lost updates when several child processes admit work.
    writePrivateMcpJson(target, entry);
  }
  remove(connectionId: string): void {
    // The stop marker is a separate file: a child that already passed its put
    // check cannot overwrite cancellation with a late atomic rename.
    writePrivateMcpJson(`${this.entryPath(connectionId)}.stopped`, { connectionId, stopped: true });
  }
  /** A deliberate new prompt may start another run after an explicit stop. */
  start(connectionId: string): void {
    rmSync(this.entryPath(connectionId), { force: true });
    rmSync(`${this.entryPath(connectionId)}.stopped`, { force: true });
  }
}

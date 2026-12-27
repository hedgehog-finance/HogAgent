import { execFile, type ChildProcess } from "node:child_process";
import { win32 } from "node:path";

/** Shells are spawned in their own POSIX group; Windows uses native tree kill. */
export function terminateProcessTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  if (!child.pid) { child.kill("SIGKILL"); return; }
  if (platform === "win32") {
    const taskkill = win32.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkill, ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true, timeout: 5000 }, error => {
      if (error) child.kill("SIGKILL");
    });
    return;
  }
  try { process.kill(-child.pid, "SIGKILL"); }
  catch { child.kill("SIGKILL"); }
}

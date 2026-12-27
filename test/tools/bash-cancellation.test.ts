import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createBashTool } from "../../src/tools/builtin-tools.ts";

it.skipIf(process.platform === "win32").each(["abort", "timeout"] as const)("stops shell descendants on %s", async reason => {
  const dir = mkdtempSync(join(tmpdir(), "hog-shell-cancel-"));
  const ready = join(dir, "ready");
  const late = join(dir, "late");
  const controller = new AbortController();
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const program = `require('fs').writeFileSync(${JSON.stringify(ready)}, 'ready'); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(late)}, 'late'), 900)`;
  const bash = createBashTool({ backend: "bare-shell", workspaceDir: dir, tempDir: dir, shells: ["/bin/sh"],
    buildSpawn: (shell, command) => ({ command: shell, args: ["-c", command], cwd: dir, env: process.env }) });
  try {
    // wait forces the shell to remain the parent instead of exec-optimizing Node.
    const result = bash.execute("fixture", { command: `${quote(process.execPath)} -e ${quote(program)} & wait`, timeout: reason === "timeout" ? 500 : 5000 }, controller.signal);
    await vi.waitFor(() => expect(existsSync(ready)).toBe(true));
    if (reason === "abort") controller.abort();
    expect((await result).content).toEqual([expect.objectContaining({ text: expect.stringContaining(reason === "abort" ? "command aborted" : "command timed out") })]);
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(existsSync(late)).toBe(false);
  } finally { controller.abort(); rmSync(dir, { recursive: true, force: true }); }
});

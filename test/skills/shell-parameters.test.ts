import { basename, join, resolve } from "node:path";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createBashTool } from "../../src/tools/builtin-tools.ts";
import { prepareBashRuntime } from "../../src/tools/bash-sandbox.ts";

function resultText(result: unknown): string {
  return (result as { content: Array<{ text: string }> }).content.map((item) => item.text).join("\n");
}

function quoteShellLiteral(value: string): string {
  if (process.platform === "win32") return `'${value.replaceAll("'", "''")}'`;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

describe("built-in Skill shell parameters", () => {
  it("uses JSON parameter files without shell parsing or injection", async () => {
    const root = mkdtempSync(join(tmpdir(), "hogagent-skill 中文 shell-"));
    const workspace = join(root, "workspace");
    const systemDir = join(root, "system");
    const paramsDir = join(workspace, "params");
    const sentinel = join(workspace, "must-not-exist");
    mkdirSync(paramsDir, { recursive: true });

    try {
      const prepared = await prepareBashRuntime({
        workspaceDir: workspace,
        projectRoot: resolve("."),
        systemDir,
        sandboxMode: process.platform === "win32" ? "enabled" : "disabled",
      });
      if (!prepared.available) throw new Error(prepared.reason);
      if (process.platform === "win32") {
        expect(prepared.runtime.shells.map((shell) => basename(shell).toLowerCase())).not.toContain("cmd.exe");
      }

      const tool = createBashTool(prepared.runtime);
      const injection = process.platform === "win32"
        ? "$(New-Item must-not-exist)"
        : "$(touch must-not-exist)";
      const hostileText = `中文 O'Brien & | ${injection}`;
      const paramsFile = join(paramsDir, "tmp-gen-chart-1.json");
      const spec = {
        chart: "bar",
        option: { title: { text: hostileText }, series: [{ type: "bar", data: [1, 2] }] },
      };
      writeFileSync(paramsFile, `\uFEFF${JSON.stringify(spec)}`, "utf8");
      const command = [
        ...(process.platform === "win32" ? ["&"] : []),
        quoteShellLiteral(process.execPath),
        quoteShellLiteral(resolve("skills/gen-chart/scripts/echarts-config.mjs")),
        "--spec",
        quoteShellLiteral(paramsFile),
      ].join(" ");
      expect(command).not.toContain("\n");
      const output = resultText(await tool.execute("chart-spec", { command }));
      expect(output).toContain(hostileText);
      expect(output).not.toMatch(/Failed to read\/parse|exit code/i);
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

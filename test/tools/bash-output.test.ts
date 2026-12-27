import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { createBashTool } from "../../src/tools/builtin-tools.ts";
import type { BashRuntime } from "../../src/tools/bash-sandbox.ts";

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn: vi.fn(),
}));
afterEach(() => vi.clearAllMocks());

const runtime: BashRuntime = {
  backend: "bare-shell", workspaceDir: ".", tempDir: ".", shells: ["powershell.exe"],
  buildSpawn: (command, text) => ({ command, args: [text], cwd: ".", env: {} }),
};

it("decodes split UTF-8 characters independently on stdout and stderr", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const pending = createBashTool(runtime).execute("utf8", { command: "fixture" });
  for (const byte of Buffer.from("中文报告😀")) child.stdout.write(Buffer.from([byte]));
  for (const byte of Buffer.from("权限不足")) child.stderr.write(Buffer.from([byte]));
  child.stdout.end(); child.stderr.end(); child.emit("close", 0);
  expect(await pending).toMatchObject({ content: [{ text: "中文报告😀\n[stderr]\n权限不足" }] });
  expect(spawn).toHaveBeenCalledWith("powershell.exe", ["fixture"], expect.objectContaining({ windowsHide: true }));
});

it("returns execution permission failures without retrying in another shell", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const pending = createBashTool({ ...runtime, shells: ["powershell.exe", "bash"] }).execute("denied", { command: "fixture" });
  child.emit("error", Object.assign(new Error("EACCES: execution denied"), { code: "EACCES" }));
  expect(await pending).toMatchObject({ content: [{ text: expect.stringContaining("Command failed: EACCES") }] });
  expect(spawn).toHaveBeenCalledOnce();
});

it("does not start a shell for an already aborted operation", async () => {
  const controller = new AbortController(); controller.abort();
  const result = await createBashTool(runtime).execute("aborted", { command: "fixture" }, controller.signal);
  expect(spawn).not.toHaveBeenCalled();
  expect(result).toMatchObject({ details: { error: expect.stringContaining("aborted") } });
});

it.each([-1, 0.5, Infinity, 2147483648])("rejects invalid timeout %s before spawning", async timeout => {
  const result = await createBashTool(runtime).execute("timeout", { command: "fixture", timeout });
  expect(spawn).not.toHaveBeenCalled();
  expect(result).toMatchObject({ details: { error: expect.stringContaining("timeout must be") } });
});

it("removes cancellation listeners after ordinary completion", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const controller = new AbortController();
  const pending = createBashTool(runtime).execute("complete", { command: "fixture" }, controller.signal);
  child.emit("close", 0);
  await pending;
  controller.abort();
  expect(child.kill).not.toHaveBeenCalled();
});


it("terminates once when timeout and abort overlap before shell close", async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const controller = new AbortController();
  try {
    const pending = createBashTool(runtime).execute("overlap", { command: "fixture", timeout: 20 }, controller.signal);
    await vi.advanceTimersByTimeAsync(20);
    controller.abort();
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit("close", null);
    await pending;
  } finally { vi.useRealTimers(); }
});

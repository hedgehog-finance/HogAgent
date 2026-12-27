import { execFile, type ChildProcess } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { terminateProcessTree } from "../../src/utils/process-tree.ts";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it("kills the dedicated POSIX group, including shell descendants", () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const child = { pid: 4321, kill: vi.fn() };
  terminateProcessTree(child as unknown as ChildProcess, "linux");
  expect(kill).toHaveBeenCalledWith(-4321, "SIGKILL");
  expect(child.kill).not.toHaveBeenCalled();
});

it("uses Windows tree termination with an absolute native utility and hidden window", () => {
  terminateProcessTree({ pid: 4321, kill: vi.fn() } as unknown as ChildProcess, "win32");
  expect(execFile).toHaveBeenCalledWith(expect.stringMatching(/\\System32\\taskkill\.exe$/),
    ["/F", "/T", "/PID", "4321"], { windowsHide: true, timeout: 5000 }, expect.any(Function));
});

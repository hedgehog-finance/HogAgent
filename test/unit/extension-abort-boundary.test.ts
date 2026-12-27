import { afterEach, expect, it, vi } from "vitest";
import { getLoadedExtensions, notifyAgentAbort } from "../../src/extensions/index.ts";
import type { IExtension } from "../../src/utils/types.ts";

const loaded = getLoadedExtensions() as IExtension[];
afterEach(() => { loaded.splice(0); vi.restoreAllMocks(); });

it("waits for every abort hook even when one throws before returning a Promise", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const later = vi.fn(async () => {});
  loaded.push(
    { name: "pending", version: "test", initialize: async () => {}, onAgentAbort: () => gate },
    { name: "throwing", version: "test", initialize: async () => {}, onAgentAbort: () => { throw new Error("synchronous hook failure"); } },
    { name: "later", version: "test", initialize: async () => {}, onAgentAbort: later },
  );
  let settled = false;
  const result = notifyAgentAbort().then(() => { settled = true; }, () => { settled = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(later).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
  } finally { release(); await result; }
  expect(settled).toBe(true);
});

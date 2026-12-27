import { describe, expect, it } from "vitest";
import { addTokenUsage, normalizeTokenUsage } from "../../src/utils/token-usage.ts";

describe("per-call token accounting", () => {
  it("retains both provider-only totals and component-only usage across retries", () => {
    const total = normalizeTokenUsage({});
    addTokenUsage(total, { totalTokens: 100 });
    addTokenUsage(total, { input: 20, output: 10, cacheRead: 50, cacheWrite: 5 });
    expect(total).toEqual({ input: 20, output: 10, cacheRead: 50, cacheWrite: 5, totalTokens: 185 });
  });
  it("does not count cached tokens twice when the provider total is present", () => {
    expect(normalizeTokenUsage({ input: 20, output: 10, cacheRead: 50, cacheWrite: 5, totalTokens: 85 }).totalTokens).toBe(85);
  });
  it("prevents invalid counters from poisoning subsequent calls", () => {
    const total = normalizeTokenUsage({ input: -1, output: NaN, cacheRead: Infinity, cacheWrite: "20", totalTokens: -20 });
    addTokenUsage(total, { input: 30, output: 4 });
    expect(total.totalTokens).toBe(34);
  });
});

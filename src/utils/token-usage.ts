/** Provider counters are disjoint (input excludes cached reads/writes). */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

/** Normalize each call before aggregation so missing totals cannot lose usage. */
export function normalizeTokenUsage(value: unknown): TokenUsage {
  const usage = (value && typeof value === "object" ? value : {}) as Partial<TokenUsage>;
  const count = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  const input = count(usage.input);
  const output = count(usage.output);
  const cacheRead = count(usage.cacheRead);
  const cacheWrite = count(usage.cacheWrite);
  return { input, output, cacheRead, cacheWrite,
    totalTokens: Math.max(count(usage.totalTokens), input + output + cacheRead + cacheWrite) };
}

export function addTokenUsage(target: TokenUsage, source: Partial<TokenUsage>): void {
  const usage = normalizeTokenUsage(source);
  for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) target[key] += usage[key];
}

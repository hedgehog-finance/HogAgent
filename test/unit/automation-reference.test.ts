import { describe, expect, it } from "vitest";
import { refreshAutomationReference } from "../../src/mcp/client-manager.ts";

describe("Cua browser observation references", () => {
  const before = { content: [{ type: "text", text: JSON.stringify({ refs: [{ ref: "p1:7", role: "button", name: "Pay $5" }] }) }] };
  it("rebinds only a unique unchanged semantic target after a new snapshot", () => {
    expect(refreshAutomationReference(before, { refs: [{ ref: "p2:9", role: "button", name: "Pay $5" }] }, "p1:7")).toBe("p2:9");
  });
  it("refuses a changed transaction target instead of choosing the same position", () => {
    expect(() => refreshAutomationReference(before, { refs: [{ ref: "p2:7", role: "button", name: "Pay $50" }] }, "p1:7")).toThrow(/changed/);
  });
  it("refuses ambiguous targets and unobserved refs", () => {
    expect(() => refreshAutomationReference(before, { refs: [1, 2].map(i => ({ ref: `p2:${i}`, role: "button", name: "Pay $5" })) }, "p1:7")).toThrow(/ambiguous/);
    expect(() => refreshAutomationReference(undefined, before, "p1:7")).toThrow(/cannot be rebound/);
  });
  it("matches fixed Cua dom_refs_v1 structured output without confusing node kinds", () => {
    const prior = { structuredContent: { refs: [{ ref: "p1:1", node: "BUTTON", label: "Continue", frame: "main" }] } };
    const current = { structuredContent: { refs: [
      { ref: "p2:1", node: "BUTTON", label: "Continue", frame: "main" },
      { ref: "p2:2", node: "A", label: "Continue", frame: "main" },
    ] } };
    expect(refreshAutomationReference(prior, current, "p1:1")).toBe("p2:1");
  });
});

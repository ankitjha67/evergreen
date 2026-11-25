import { describe, expect, it } from "vitest";
import type { BreakingChangeSpec } from "../src/types.js";
import { marketplaceEntry, renderMarketplace, searchMarketplace } from "../src/server/marketplace.js";

const spec = (overrides: Partial<BreakingChangeSpec> = {}): BreakingChangeSpec => ({
  specVersion: "1", vendor: "stripe", api: "stripe-node", version: "2025-03-31",
  title: "Stripe <Basil>", languages: ["typescript", "javascript"],
  changes: [{ id: "one", severity: "breaking", title: "Change", description: "desc",
    detect: { patterns: ["old"], filePatterns: ["**/*.ts"] }, replace: { guidance: "use new" } }],
  ...overrides,
});

describe("marketplace registry", () => {
  it("creates deterministic catalog metadata", () => {
    expect(marketplaceEntry(spec()).checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(marketplaceEntry(spec())).toEqual(marketplaceEntry(spec()));
  });

  it("filters by free text, vendor, and language case-insensitively", () => {
    const specs = [spec(), spec({ vendor: "openai", api: "openai-node", title: "OpenAI v4", languages: ["typescript"] })];
    expect(searchMarketplace(specs, { q: "OPENAI" })).toHaveLength(1);
    expect(searchMarketplace(specs, { vendor: "STRIPE", language: "JavaScript" })).toHaveLength(1);
    expect(searchMarketplace(specs, { language: "python" })).toHaveLength(0);
  });

  it("escapes catalog-controlled HTML and encodes spec links", () => {
    const html = renderMarketplace([marketplaceEntry(spec())]);
    expect(html).toContain("Stripe &lt;Basil&gt;");
    expect(html).not.toContain("<Basil>");
    expect(html).toContain("stripe%40stripe-node%402025-03-31");
  });

  it("renders a usable empty catalog", () => {
    const html = renderMarketplace([]);
    expect(html).toContain("Changefeed Marketplace");
    expect(html).toContain("No matching specifications");
  });
});

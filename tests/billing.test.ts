import { describe, expect, it } from "vitest";
import { billingPeriod, previewInvoice, resolveBillingPlan } from "../src/billing.js";
import { renderBilling } from "../src/server/billing.js";
import type { UsageRecord } from "../src/usage.js";
const rec = (event: UsageRecord["event"], timestamp: string, costUSD = 1, specRef = "stripe@node@v1"): UsageRecord => ({ timestamp, event, repo: "acme/api", specRef, provider: "test", model: "test", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, costUSD } });
describe("usage billing", () => {
  it("uses UTC calendar-month periods", () => expect(billingPeriod(new Date("2026-11-14T20:00:00Z"))).toEqual({ start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" }));
  it("rejects unknown plans", () => expect(() => resolveBillingPlan("enterprise")).toThrow("Unknown billing plan"));
  it("meters only records in the half-open period", () => {
    const plan = { ...resolveBillingPlan("free"), includedScans: 1, includedMigrations: 0 };
    const invoice = previewInvoice([rec("scan", "2026-10-31T23:59:59Z"), rec("scan", "2026-11-01T00:00:00Z"), rec("scan", "2026-11-02T00:00:00Z"), rec("auto-pr", "2026-11-03T00:00:00Z", 2), rec("scan", "2026-12-01T00:00:00Z")], plan, billingPeriod(new Date("2026-11-14")));
    expect(invoice.usage).toEqual({ scans: 2, migrations: 1, prs: 0, inferenceCostUSD: 4 });
    expect(invoice.overage).toEqual({ scans: 1, migrations: 1 });
    expect(invoice.charges.totalUSD).toBe(6.6);
  });
  it("groups line items by specification", () => {
    const invoice = previewInvoice([rec("migrate", "2026-11-02", 2, "b@api@1"), rec("scan", "2026-11-03", 1, "a@api@1")], resolveBillingPlan(), billingPeriod(new Date("2026-11-14")));
    expect(invoice.bySpec.map((x) => x.specRef)).toEqual(["b@api@1", "a@api@1"]);
  });
  it("escapes specification refs in the billing UI", () => {
    const invoice = previewInvoice([rec("scan", "2026-11-03", 0, "<script>alert(1)</script>")], resolveBillingPlan(), billingPeriod(new Date("2026-11-14")));
    const html = renderBilling(invoice); expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>alert");
  });
});

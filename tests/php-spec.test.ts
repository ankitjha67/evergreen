import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import { loadSpec } from "../src/changefeed/loader.js";
import { scan } from "../src/scanner/scan.js";
import { specRef } from "../src/types.js";

const SPEC_PATH = resolve("specs/stripe-php-2025-03-31-basil.json");
const FIXTURE_PATH = resolve("fixtures/demo-repo-php");

describe("Stripe PHP spec", () => {
  it("loads and validates", async () => {
    const spec = await loadSpec(SPEC_PATH);
    expect(spec.vendor).toBe("stripe");
    expect(spec.api).toBe("stripe-php");
    expect(spec.languages).toEqual(["php"]);
    expect(spec.changes).toHaveLength(3);
    expect(specRef(spec)).toBe("stripe@stripe-php@2025-03-31.basil");
  });

  it("has correct rule IDs", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const ids = spec.changes.map((c) => c.id);
    expect(ids).toContain("stripe-php-basil-001");
    expect(ids).toContain("stripe-php-basil-002");
    expect(ids).toContain("stripe-php-basil-003");
  });

  it("scans PHP fixture and finds all rules", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const result = await scan(FIXTURE_PATH, spec);
    expect(result.findings.length).toBeGreaterThanOrEqual(3);

    const ruleIds = [...new Set(result.findings.map((f) => f.ruleId))];
    expect(ruleIds).toContain("stripe-php-basil-001");
    expect(ruleIds).toContain("stripe-php-basil-002");
    expect(ruleIds).toContain("stripe-php-basil-003");
  });

  it("matches billing.php file", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const result = await scan(FIXTURE_PATH, spec);
    const files = [...new Set(result.findings.map((f) => f.file))];
    expect(files.some((f) => f.endsWith("billing.php"))).toBe(true);
  });

  it("detects Invoice::upcoming pattern", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const result = await scan(FIXTURE_PATH, spec);
    const upcomingFindings = result.findings.filter((f) => f.ruleId === "stripe-php-basil-001");
    expect(upcomingFindings.length).toBeGreaterThanOrEqual(1);
  });

  it("detects current_period_end pattern", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const result = await scan(FIXTURE_PATH, spec);
    const periodFindings = result.findings.filter((f) => f.ruleId === "stripe-php-basil-002");
    expect(periodFindings.length).toBeGreaterThanOrEqual(1);
  });

  it("detects Stripe::setApiKey pattern", async () => {
    const spec = await loadSpec(SPEC_PATH);
    const result = await scan(FIXTURE_PATH, spec);
    const apiKeyFindings = result.findings.filter((f) => f.ruleId === "stripe-php-basil-003");
    expect(apiKeyFindings.length).toBeGreaterThanOrEqual(1);
  });
});

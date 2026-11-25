import { describe, it, expect } from "vitest";
import { liveness, readiness, startup, formatHealthReport, type HealthDeps } from "../src/server/health.js";

function makeDeps(overrides?: Partial<HealthDeps>): HealthDeps {
  return {
    specsCount: 5,
    specsDir: "specs",
    githubAppId: "12345",
    hasPrivateKey: true,
    hasWebhookSecret: true,
    startedAt: new Date(Date.now() - 60_000),
    version: "0.9.0",
    ...overrides,
  };
}

describe("liveness", () => {
  it("returns pass for healthy system", () => {
    const result = liveness(makeDeps());
    expect(result.status).toBe("pass");
    expect(result.version).toBe("0.9.0");
    expect(result.uptime).toBeGreaterThanOrEqual(0);
    expect(result.checks.length).toBeGreaterThan(0);
  });

  it("includes node version check", () => {
    const result = liveness(makeDeps());
    const nodeCheck = result.checks.find((c) => c.name === "node");
    expect(nodeCheck).toBeDefined();
    expect(nodeCheck!.status).toBe("pass");
  });

  it("includes memory check", () => {
    const result = liveness(makeDeps());
    const memCheck = result.checks.find((c) => c.name === "memory");
    expect(memCheck).toBeDefined();
    expect(memCheck!.message).toContain("heap");
  });
});

describe("readiness", () => {
  it("returns ready when specs loaded and GitHub configured", () => {
    const result = readiness(makeDeps());
    expect(result.ready).toBe(true);
    expect(result.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("returns not ready when no specs loaded", () => {
    const result = readiness(makeDeps({ specsCount: 0, specsDir: "/nonexistent" }));
    expect(result.ready).toBe(false);
    const specsCheck = result.checks.find((c) => c.name === "specs");
    expect(specsCheck!.status).toBe("fail");
  });

  it("returns not ready when GitHub config missing", () => {
    const result = readiness(makeDeps({ githubAppId: undefined }));
    expect(result.ready).toBe(false);
    const ghCheck = result.checks.find((c) => c.name === "github");
    expect(ghCheck!.status).toBe("fail");
    expect(ghCheck!.message).toContain("GITHUB_APP_ID missing");
  });

  it("returns not ready when private key missing", () => {
    const result = readiness(makeDeps({ hasPrivateKey: false }));
    expect(result.ready).toBe(false);
  });
});

describe("startup", () => {
  it("returns started for healthy system", () => {
    const result = startup(makeDeps());
    expect(result.started).toBe(true);
  });

  it("returns not started when critical checks fail", () => {
    const result = startup(makeDeps({ specsCount: 0, specsDir: "/nonexistent" }));
    expect(result.started).toBe(false);
  });

  it("includes all check categories", () => {
    const result = startup(makeDeps());
    const names = result.checks.map((c) => c.name);
    expect(names).toContain("specs");
    expect(names).toContain("github");
    expect(names).toContain("node");
    expect(names).toContain("memory");
  });
});

describe("formatHealthReport", () => {
  it("formats passing health report", () => {
    const result = liveness(makeDeps());
    const report = formatHealthReport(result);
    expect(report).toContain("PASS");
    expect(report).toContain("0.9.0");
    expect(report).toContain("[OK]");
  });

  it("includes check details", () => {
    const result = liveness(makeDeps());
    const report = formatHealthReport(result);
    expect(report).toContain("node:");
    expect(report).toContain("memory:");
  });
});

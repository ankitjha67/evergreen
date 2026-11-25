// FR-14 - Deployment health probes (Kubernetes-compatible liveness, readiness, startup)
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface HealthCheck {
  name: string;
  status: "pass" | "fail" | "warn";
  message?: string;
  durationMs?: number;
}

export interface HealthResponse {
  status: "pass" | "fail" | "warn";
  version: string;
  uptime: number;
  timestamp: string;
  checks: HealthCheck[];
}

export interface ReadinessCheck {
  ready: boolean;
  checks: HealthCheck[];
  timestamp: string;
}

export interface StartupCheck {
  started: boolean;
  checks: HealthCheck[];
  timestamp: string;
}

export interface HealthDeps {
  specsCount: number;
  specsDir: string;
  githubAppId?: string;
  hasPrivateKey: boolean;
  hasWebhookSecret: boolean;
  startedAt: Date;
  version: string;
}

function checkSpecs(deps: HealthDeps): HealthCheck {
  if (deps.specsCount > 0) {
    return { name: "specs", status: "pass", message: `${deps.specsCount} spec(s) loaded` };
  }
  if (existsSync(resolve(deps.specsDir))) {
    return { name: "specs", status: "warn", message: "specs directory exists but no specs loaded" };
  }
  return { name: "specs", status: "fail", message: "specs directory not found" };
}

function checkGitHub(deps: HealthDeps): HealthCheck {
  const issues: string[] = [];
  if (!deps.githubAppId) issues.push("GITHUB_APP_ID missing");
  if (!deps.hasPrivateKey) issues.push("private key missing");
  if (!deps.hasWebhookSecret) issues.push("webhook secret missing");

  if (issues.length === 0) {
    return { name: "github", status: "pass", message: "GitHub App configured" };
  }
  return { name: "github", status: "fail", message: issues.join("; ") };
}

function checkMemory(): HealthCheck {
  const mem = process.memoryUsage();
  const heapUsedMB = Math.round(mem.heapUsed / 1024 / 1024);
  const heapTotalMB = Math.round(mem.heapTotal / 1024 / 1024);
  const pct = Math.round((mem.heapUsed / mem.heapTotal) * 100);

  if (pct > 90) {
    return { name: "memory", status: "warn", message: `heap ${heapUsedMB}/${heapTotalMB}MB (${pct}%)` };
  }
  return { name: "memory", status: "pass", message: `heap ${heapUsedMB}/${heapTotalMB}MB (${pct}%)` };
}

function checkNodeVersion(): HealthCheck {
  const major = parseInt(process.version.slice(1), 10);
  if (major < 20) {
    return { name: "node", status: "fail", message: `Node ${process.version} < 20 required` };
  }
  return { name: "node", status: "pass", message: `Node ${process.version}` };
}

export function liveness(deps: HealthDeps): HealthResponse {
  const checks = [checkNodeVersion(), checkMemory()];
  const status = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
  return {
    status,
    version: deps.version,
    uptime: Math.floor((Date.now() - deps.startedAt.getTime()) / 1000),
    timestamp: new Date().toISOString(),
    checks,
  };
}

export function readiness(deps: HealthDeps): ReadinessCheck {
  const checks = [checkSpecs(deps), checkGitHub(deps), checkNodeVersion()];
  const ready = checks.every((c) => c.status === "pass");
  return { ready, checks, timestamp: new Date().toISOString() };
}

export function startup(deps: HealthDeps): StartupCheck {
  const checks = [checkSpecs(deps), checkGitHub(deps), checkNodeVersion(), checkMemory()];
  const started = !checks.some((c) => c.status === "fail");
  return { started, checks, timestamp: new Date().toISOString() };
}

export function formatHealthReport(resp: HealthResponse): string {
  const lines = [
    `Health: ${resp.status.toUpperCase()}`,
    `Version: ${resp.version} | Uptime: ${resp.uptime}s | ${resp.timestamp}`,
    "",
  ];
  for (const c of resp.checks) {
    const icon = c.status === "pass" ? "[OK]" : c.status === "warn" ? "[!!]" : "[XX]";
    lines.push(`  ${icon} ${c.name}: ${c.message ?? c.status}`);
  }
  return lines.join("\n");
}

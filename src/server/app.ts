// FR-08.2 - Express webhook server for Evergreen GitHub App
import express from "express";
import { Webhooks } from "@octokit/webhooks";
import { join, resolve } from "node:path";
import { readFileSync, watch } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAppOctokit, AppConfig } from "../github/client.js";
import { SpecRegistry } from "../registry/specs.js";
import { handlePush, handlePullRequest, handleInstallation, WebhookContext } from "./webhooks.js";
import { getUsageSummary, type UsageRecord } from "../usage.js";
import { EventLog, type WebhookEvent } from "./event-log.js";
import { specRef } from "../types.js";
import { renderDashboard } from "./dashboard.js";
import { buildCampaignStats } from "./campaigns.js";
import { CampaignStore, CampaignStoreError, type CampaignStatus, validateCampaignInput } from "../portal/store.js";
import { enrichCampaigns, renderPortal } from "./portal.js";
import { renderMarketplace, searchMarketplace } from "./marketplace.js";
import { billingPeriod, previewInvoice, resolveBillingPlan } from "../billing.js";
import { renderBilling } from "./billing.js";
import { liveness, readiness, startup, type HealthDeps } from "./health.js";

export interface ServerConfig {
  port: number;
  appId: string;
  privateKey: string;
  webhookSecret: string;
  specsDir: string;
  logLevel: "debug" | "info" | "warn" | "error";
  portalApiKey?: string;
  portalDataFile?: string;
  billingPlan?: string;
}

const LOG_LEVELS: Record<string, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function createLogger(level: string) {
  const threshold = LOG_LEVELS[level] ?? 1;
  return (lvl: string, msg: string, meta?: Record<string, unknown>) => {
    if ((LOG_LEVELS[lvl] ?? 1) >= threshold) {
      const ts = new Date().toISOString();
      const metaStr = meta ? ` ${JSON.stringify(meta)}` : "";
      console.log(`[${ts}] [${lvl.toUpperCase()}] ${msg}${metaStr}`);
    }
  };
}

export function loadServerConfig(): ServerConfig {
  const appId = process.env.GITHUB_APP_ID;
  const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!appId) throw new Error("GITHUB_APP_ID is required");
  if (!webhookSecret) throw new Error("GITHUB_WEBHOOK_SECRET is required");

  let privateKey: string;
  if (process.env.GITHUB_PRIVATE_KEY) {
    privateKey = process.env.GITHUB_PRIVATE_KEY.replace(/\\n/g, "\n");
  } else if (process.env.GITHUB_PRIVATE_KEY_PATH) {
    privateKey = readFileSync(process.env.GITHUB_PRIVATE_KEY_PATH, "utf8");
  } else {
    throw new Error("GITHUB_PRIVATE_KEY or GITHUB_PRIVATE_KEY_PATH is required");
  }

  return {
    port: parseInt(process.env.PORT ?? "3000", 10),
    appId,
    privateKey,
    webhookSecret,
    specsDir: process.env.SPECS_DIR ?? join(resolve("."), "specs"),
    logLevel: (process.env.LOG_LEVEL as any) ?? "info",
    portalApiKey: process.env.PORTAL_API_KEY,
    portalDataFile: process.env.PORTAL_DATA_FILE ?? join(resolve("."), "data", "portal-campaigns.json"),
    billingPlan: process.env.BILLING_PLAN ?? "free",
  };
}

function portalAuth(apiKey?: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!apiKey) return next();
    const bearer = req.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    const supplied = bearer ?? req.header("x-evergreen-api-key") ?? "";
    const expectedHash = createHash("sha256").update(apiKey).digest();
    const suppliedHash = createHash("sha256").update(supplied).digest();
    if (!timingSafeEqual(expectedHash, suppliedHash)) {
      res.status(401).json({ error: "Invalid or missing portal API key" });
      return;
    }
    next();
  };
}

function sendCampaignError(res: express.Response, error: unknown): void {
  if (error instanceof CampaignStoreError) {
    const status = error.code === "invalid" ? 400 : error.code === "not_found" ? 404 : 409;
    res.status(status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(500).json({ error: error instanceof Error ? error.message : "Unexpected campaign error" });
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of hits) {
      const live = timestamps.filter((t) => now - t < windowMs);
      if (live.length === 0) hits.delete(key);
      else hits.set(key, live);
    }
  }, windowMs);
  cleanup.unref();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = req.ip ?? "unknown";
    const now = Date.now();
    const timestamps = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (timestamps.length >= maxRequests) {
      res.status(429).json({ error: "Too many requests", retryAfterMs: windowMs - (now - timestamps[0]) });
      return;
    }
    timestamps.push(now);
    hits.set(key, timestamps);
    next();
  };
}

export async function createServer(config: ServerConfig) {
  const log = createLogger(config.logLevel);
  const app = express();

  // Load spec registry
  const registry = new SpecRegistry();
  await registry.loadFromDirectory(config.specsDir);
  log("info", `Loaded ${registry.size} spec(s) from ${config.specsDir}`);

  // GitHub App auth
  const appConfig: AppConfig = {
    appId: config.appId,
    privateKey: config.privateKey,
    webhookSecret: config.webhookSecret,
  };
  const appOctokit = createAppOctokit(appConfig);

  // Webhook signature verification
  const webhooks = new Webhooks({ secret: config.webhookSecret });

  const eventLog = new EventLog();
  const campaignStore = new CampaignStore(config.portalDataFile ?? join(resolve("."), "data", "portal-campaigns.json"));
  const ctx: WebhookContext = { appOctokit, registry, log };

  // Register event handlers with event logging
  webhooks.on("push", async ({ id, payload }) => {
    const start = Date.now();
    const evt: WebhookEvent = {
      id, event: "push", repo: payload.repository?.full_name,
      sender: payload.sender?.login, receivedAt: new Date().toISOString(), status: "processed",
    };
    try {
      await handlePush(ctx, payload);
    } catch (e: any) {
      evt.status = "error";
      evt.error = e.message;
      log("error", `Push handler error: ${e.message}`);
    }
    evt.durationMs = Date.now() - start;
    eventLog.push(evt);
  });

  webhooks.on("pull_request", async ({ id, payload }) => {
    const start = Date.now();
    const evt: WebhookEvent = {
      id, event: "pull_request", action: payload.action,
      repo: payload.repository?.full_name, sender: payload.sender?.login,
      receivedAt: new Date().toISOString(), status: "processed",
    };
    try {
      await handlePullRequest(ctx, payload);
    } catch (e: any) {
      evt.status = "error";
      evt.error = e.message;
      log("error", `PR handler error: ${e.message}`);
    }
    evt.durationMs = Date.now() - start;
    eventLog.push(evt);
  });

  webhooks.on("installation", async ({ id, payload }) => {
    const start = Date.now();
    const evt: WebhookEvent = {
      id, event: "installation", action: payload.action,
      sender: payload.sender?.login, receivedAt: new Date().toISOString(), status: "processed",
    };
    try {
      await handleInstallation(ctx, payload);
    } catch (e: any) {
      evt.status = "error";
      evt.error = e.message;
      log("error", `Installation handler error: ${e.message}`);
    }
    evt.durationMs = Date.now() - start;
    eventLog.push(evt);
  });

  // Security headers
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    next();
  });

  // Request logging middleware
  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      const duration = Date.now() - start;
      log("info", `${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
    });
    next();
  });

  const serverStartedAt = new Date();
  const healthDeps = (): HealthDeps => ({
    specsCount: registry.size,
    specsDir: config.specsDir,
    githubAppId: config.appId,
    hasPrivateKey: !!config.privateKey,
    hasWebhookSecret: !!config.webhookSecret,
    startedAt: serverStartedAt,
    version: "0.9.0",
  });

  app.get("/healthz", (_req, res) => {
    const result = liveness(healthDeps());
    res.status(result.status === "fail" ? 503 : 200).json(result);
  });

  app.get("/readyz", (_req, res) => {
    const result = readiness(healthDeps());
    res.status(result.ready ? 200 : 503).json(result);
  });

  app.get("/startupz", (_req, res) => {
    const result = startup(healthDeps());
    res.status(result.started ? 200 : 503).json(result);
  });

  // Legacy alias
  app.get("/ready", (_req, res) => {
    const result = readiness(healthDeps());
    res.status(result.ready ? 200 : 503).json({ ready: result.ready, specs: registry.size });
  });

  // Usage stats API
  app.get("/api/usage", async (_req, res) => {
    try {
      const summary = await getUsageSummary();
      res.json(summary);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Specs API
  app.get("/api/specs", (_req, res) => {
    const specs = registry.allSpecs().map((s) => ({
      ref: specRef(s),
      vendor: s.vendor,
      api: s.api,
      version: s.version,
      title: s.title,
      languages: s.languages,
      rules: s.changes.length,
      deadline: s.deadline,
    }));
    res.json({ count: specs.length, specs });
  });

  // FR-12 - Public registry index compatible with `evergreen fetch-registry`
  app.get("/api/registry/v1/index", (req, res) => {
    const entries = searchMarketplace(registry.allSpecs(), {
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      vendor: typeof req.query.vendor === "string" ? req.query.vendor : undefined,
      language: typeof req.query.language === "string" ? req.query.language : undefined,
    });
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    res.json({ version: "1", registry: "Evergreen", specs: entries.map((entry) => ({
      ...entry, url: `${baseUrl}/api/registry/v1/specs/${encodeURIComponent(entry.ref)}`,
    })) });
  });

  app.get("/api/registry/v1/specs/:ref", (req, res) => {
    const spec = registry.get(req.params.ref);
    if (!spec) { res.status(404).json({ error: "Specification not found" }); return; }
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(spec);
  });

  app.get("/marketplace", (_req, res) => {
    res.type("html").send(renderMarketplace(searchMarketplace(registry.allSpecs())));
  });

  // Webhook event log API
  app.get("/api/events", (req, res) => {
    const raw = parseInt((req.query.limit as string) ?? "50", 10);
    const limit = Number.isNaN(raw) ? 50 : Math.min(Math.max(raw, 1), 500);
    res.json({ events: eventLog.recent(limit), stats: eventLog.stats() });
  });

  // FR-06.2 - Vendor campaign analytics API
  app.get("/api/campaigns", async (req, res) => {
    try {
      const summary = await getUsageSummary(undefined, 10000);
      const campaigns = buildCampaignStats(summary.recentEvents as UsageRecord[]);
      const vendor = req.query.vendor as string | undefined;
      const filtered = vendor ? campaigns.filter((c) => c.vendor === vendor) : campaigns;
      res.json({ count: filtered.length, campaigns: filtered });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // FR-11 - Authenticated vendor campaign lifecycle API
  app.use("/api/portal", portalAuth(config.portalApiKey), express.json({ limit: "256kb" }));

  const portalViews = async () => {
    const [definitions, usage] = await Promise.all([campaignStore.list(), getUsageSummary(undefined, 10000)]);
    return enrichCampaigns(definitions, buildCampaignStats(usage.recentEvents as UsageRecord[]));
  };

  const invoicePreview = async (date?: string) => {
    const usage = await getUsageSummary(undefined, 100000);
    return previewInvoice(usage.recentEvents as UsageRecord[], resolveBillingPlan(config.billingPlan), billingPeriod(date ? new Date(date) : new Date()));
  };

  app.get("/api/portal/campaigns", async (_req, res) => {
    try {
      const campaigns = await portalViews();
      res.json({ count: campaigns.length, campaigns });
    } catch (error) { sendCampaignError(res, error); }
  });

  app.get("/api/portal/billing", async (req, res) => {
    try { res.json({ invoice: await invoicePreview(typeof req.query.date === "string" ? req.query.date : undefined) }); }
    catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Billing preview unavailable" }); }
  });

  app.post("/api/portal/campaigns", async (req, res) => {
    try {
      const input = validateCampaignInput(req.body);
      if (!registry.get(input.specRef!)) throw new CampaignStoreError("invalid", `Unknown specRef: ${input.specRef}`);
      const campaign = await campaignStore.create(input as Parameters<CampaignStore["create"]>[0]);
      res.status(201).json({ campaign });
    } catch (error) { sendCampaignError(res, error); }
  });

  app.patch("/api/portal/campaigns/:id", async (req, res) => {
    try {
      const patch = validateCampaignInput(req.body, true);
      if (patch.specRef && !registry.get(patch.specRef)) throw new CampaignStoreError("invalid", `Unknown specRef: ${patch.specRef}`);
      const campaign = await campaignStore.update(req.params.id, patch);
      res.json({ campaign });
    } catch (error) { sendCampaignError(res, error); }
  });

  app.post("/api/portal/campaigns/:id/transition", async (req, res) => {
    try {
      if (typeof req.body?.status !== "string") throw new CampaignStoreError("invalid", "status is required");
      const campaign = await campaignStore.transition(req.params.id, req.body.status as CampaignStatus);
      res.json({ campaign });
    } catch (error) { sendCampaignError(res, error); }
  });

  app.delete("/api/portal/campaigns/:id", async (req, res) => {
    try {
      await campaignStore.delete(req.params.id);
      res.status(204).send();
    } catch (error) { sendCampaignError(res, error); }
  });

  app.get("/portal", async (_req, res) => {
    try {
      res.type("html").send(renderPortal(await portalViews()));
    } catch (error) {
      res.status(500).type("text").send(error instanceof Error ? error.message : "Portal unavailable");
    }
  });

  app.get("/portal/billing", async (req, res) => {
    try { res.type("html").send(renderBilling(await invoicePreview(typeof req.query.date === "string" ? req.query.date : undefined))); }
    catch (error) { res.status(400).type("text").send(error instanceof Error ? error.message : "Billing preview unavailable"); }
  });

  // Admin dashboard
  app.get("/admin", async (_req, res) => {
    const usage = await getUsageSummary().catch(() => null);
    const specs = registry.allSpecs().map((s) => ({ ref: specRef(s), vendor: s.vendor, api: s.api, version: s.version, title: s.title, languages: s.languages, rules: s.changes.length }));
    const events = eventLog.recent(20);
    const evtStats = eventLog.stats();
    res.type("html").send(renderDashboard({ version: "0.9.0", uptime: Math.floor(process.uptime()), specs, events, evtStats, usage }));
  });

  // Simple in-memory rate limiter for webhook endpoint
  const rateLimiter = createRateLimiter(60, 60_000); // 60 requests per minute

  // Webhook endpoint
  app.post("/api/github/webhooks", rateLimiter, express.raw({ type: "application/json" }), async (req, res) => {
    const signature = req.headers["x-hub-signature-256"] as string;
    const event = req.headers["x-github-event"] as string;
    const deliveryId = req.headers["x-github-delivery"] as string;

    if (!signature) {
      res.status(401).json({ error: "Missing signature" });
      return;
    }

    try {
      await webhooks.verifyAndReceive({
        id: deliveryId ?? "unknown",
        name: event as any,
        signature,
        payload: req.body.toString(),
      });
      res.status(202).json({ received: true });
    } catch (e: any) {
      if (e.message?.includes("signature")) {
        log("warn", `Webhook signature verification failed: ${deliveryId}`);
        res.status(401).json({ error: "Invalid signature" });
      } else {
        log("error", `Webhook processing error: ${e.message}`);
        res.status(202).json({ received: true });
      }
    }
  });

  return { app, registry, eventLog, campaignStore };
}

export async function startServer(config?: ServerConfig): Promise<void> {
  const cfg = config ?? loadServerConfig();
  const { app, registry } = await createServer(cfg);

  // Spec hot-reload: watch specs directory for changes
  try {
    const watcher = watch(cfg.specsDir, { persistent: false }, async (eventType, filename) => {
      if (filename?.endsWith(".json")) {
        console.log(`[hot-reload] Spec change detected (${filename}), reloading...`);
        try {
          await registry.loadFromDirectory(cfg.specsDir);
          console.log(`[hot-reload] Reloaded ${registry.size} spec(s)`);
        } catch (e: any) {
          console.error(`[hot-reload] Reload failed: ${e.message}`);
        }
      }
    });
    watcher.unref();
  } catch {
    console.log("[hot-reload] Could not watch specs directory (fs.watch unavailable)");
  }

  const server = app.listen(cfg.port, () => {
    console.log(`Evergreen GitHub App server listening on port ${cfg.port}`);
    console.log(`Webhook URL: POST http://localhost:${cfg.port}/api/github/webhooks`);
    console.log(`Health: GET http://localhost:${cfg.port}/healthz | /readyz | /startupz`);
    console.log(`Admin dashboard: http://localhost:${cfg.port}/admin`);
  });

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received - shutting down gracefully...`);
    server.close(() => {
      console.log("Server closed. Goodbye.");
      process.exit(0);
    });
    setTimeout(() => {
      console.error("Graceful shutdown timed out after 10s, forcing exit.");
      process.exit(1);
    }, 10_000).unref();
  };

  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
}

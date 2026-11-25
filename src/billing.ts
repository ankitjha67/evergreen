// FR-13 - Deterministic usage metering and invoice previews
import type { UsageRecord } from "./usage.js";

export type BillingPlanId = "free" | "growth" | "scale";
export interface BillingPlan { id: BillingPlanId; name: string; monthlyFeeUSD: number; includedScans: number; includedMigrations: number; scanOverageUSD: number; migrationOverageUSD: number; computeMarkupPercent: number; }
export const BILLING_PLANS: Record<BillingPlanId, BillingPlan> = {
  free: { id: "free", name: "Free", monthlyFeeUSD: 0, includedScans: 25, includedMigrations: 2, scanOverageUSD: 0.1, migrationOverageUSD: 2.5, computeMarkupPercent: 0 },
  growth: { id: "growth", name: "Growth", monthlyFeeUSD: 99, includedScans: 500, includedMigrations: 50, scanOverageUSD: 0.05, migrationOverageUSD: 1.5, computeMarkupPercent: 15 },
  scale: { id: "scale", name: "Scale", monthlyFeeUSD: 499, includedScans: 5000, includedMigrations: 500, scanOverageUSD: 0.02, migrationOverageUSD: 0.75, computeMarkupPercent: 10 },
};
export interface InvoicePreview {
  plan: BillingPlan; period: { start: string; end: string };
  usage: { scans: number; migrations: number; prs: number; inferenceCostUSD: number };
  overage: { scans: number; migrations: number };
  charges: { subscriptionUSD: number; scanOverageUSD: number; migrationOverageUSD: number; computeUSD: number; totalUSD: number };
  bySpec: { specRef: string; events: number; migrations: number; costUSD: number }[];
}
const money = (value: number) => Number(value.toFixed(2));
export function billingPeriod(now = new Date()): { start: string; end: string } {
  if (Number.isNaN(now.getTime())) throw new Error("Invalid billing date");
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString() };
}
export function resolveBillingPlan(value?: string): BillingPlan {
  const plan = BILLING_PLANS[(value ?? "free").toLowerCase() as BillingPlanId];
  if (!plan) throw new Error(`Unknown billing plan: ${value}`);
  return plan;
}
export function previewInvoice(records: UsageRecord[], plan: BillingPlan, period: { start: string; end: string }): InvoicePreview {
  const start = Date.parse(period.start), end = Date.parse(period.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error("Invalid billing period");
  const active = records.filter((r) => { const t = Date.parse(r.timestamp); return Number.isFinite(t) && t >= start && t < end; });
  const scans = active.filter((r) => r.event === "scan").length;
  const migrations = active.filter((r) => r.event === "migrate" || r.event === "auto-pr").length;
  const prs = active.filter((r) => Boolean(r.prUrl)).length;
  const inferenceCost = active.reduce((sum, r) => sum + Math.max(0, Number(r.usage?.costUSD) || 0), 0);
  const scanOverage = Math.max(0, scans - plan.includedScans), migrationOverage = Math.max(0, migrations - plan.includedMigrations);
  const charges = { subscriptionUSD: plan.monthlyFeeUSD, scanOverageUSD: money(scanOverage * plan.scanOverageUSD), migrationOverageUSD: money(migrationOverage * plan.migrationOverageUSD), computeUSD: money(inferenceCost * (1 + plan.computeMarkupPercent / 100)), totalUSD: 0 };
  charges.totalUSD = money(charges.subscriptionUSD + charges.scanOverageUSD + charges.migrationOverageUSD + charges.computeUSD);
  const specs = new Map<string, { events: number; migrations: number; costUSD: number }>();
  for (const r of active) { const item = specs.get(r.specRef) ?? { events: 0, migrations: 0, costUSD: 0 }; item.events++; if (r.event === "migrate" || r.event === "auto-pr") item.migrations++; item.costUSD += Math.max(0, Number(r.usage?.costUSD) || 0); specs.set(r.specRef, item); }
  const bySpec = [...specs].map(([specRef, item]) => ({ ...item, specRef, costUSD: money(item.costUSD) })).sort((a, b) => b.costUSD - a.costUSD || a.specRef.localeCompare(b.specRef));
  return { plan, period, usage: { scans, migrations, prs, inferenceCostUSD: money(inferenceCost) }, overage: { scans: scanOverage, migrations: migrationOverage }, charges, bySpec };
}

// FR-11.4 - Vendor portal analytics projection and HTML overview
import type { CampaignStats } from "./campaigns.js";
import type { PortalCampaign } from "../portal/store.js";

export interface PortalCampaignView extends PortalCampaign {
  analytics: CampaignStats | null;
  progressPercent: number;
}

export function enrichCampaigns(campaigns: PortalCampaign[], analytics: CampaignStats[]): PortalCampaignView[] {
  const bySpec = new Map(analytics.map((item) => [item.specRef, item]));
  return campaigns.map((campaign) => {
    const stats = bySpec.get(campaign.specRef) ?? null;
    return {
      ...campaign,
      analytics: stats,
      progressPercent: Math.min(100, Math.round(((stats?.reposScanned ?? 0) / campaign.targetRepos) * 100)),
    };
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const escapeHtml = (value: unknown): string => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function renderPortal(campaigns: PortalCampaignView[]): string {
  const totals = campaigns.reduce((sum, item) => ({
    scanned: sum.scanned + (item.analytics?.reposScanned ?? 0),
    affected: sum.affected + (item.analytics?.reposAffected ?? 0),
    prs: sum.prs + (item.analytics?.prsCreated ?? 0),
    cost: sum.cost + (item.analytics?.totalCostUSD ?? 0),
  }), { scanned: 0, affected: 0, prs: 0, cost: 0 });
  const cards = campaigns.map((item) => `<article class="campaign">
    <div class="head"><div><span class="status ${item.status}">${escapeHtml(item.status)}</span><h2>${escapeHtml(item.name)}</h2></div><strong>${item.progressPercent}%</strong></div>
    <p>${escapeHtml(item.description || item.specRef)}</p>
    <div class="bar"><i style="width:${item.progressPercent}%"></i></div>
    <div class="metrics"><span><b>${item.analytics?.reposScanned ?? 0}</b> scanned</span><span><b>${item.analytics?.reposAffected ?? 0}</b> affected</span><span><b>${item.analytics?.prsCreated ?? 0}</b> PRs</span><span><b>$${(item.analytics?.totalCostUSD ?? 0).toFixed(4)}</b> spend</span></div>
    <footer>Target ${item.targetRepos} repos${item.deadline ? ` · Deadline ${escapeHtml(item.deadline)}` : ""} · ${escapeHtml(item.specRef)}</footer>
  </article>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evergreen Vendor Portal</title><style>
  :root{color-scheme:dark;font-family:Inter,ui-sans-serif,system-ui;background:#07110d;color:#e8f5ee}*{box-sizing:border-box}body{margin:0}.wrap{max-width:1180px;margin:auto;padding:40px 24px}header{display:flex;justify-content:space-between;align-items:end;margin-bottom:28px}h1{margin:0;font-size:2rem}header p{color:#91aa9d}.summary,.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.summary div,.campaign{background:#0d1c16;border:1px solid #1d3a2c;border-radius:14px}.summary div{padding:18px}.summary b{display:block;font-size:1.6rem;color:#79e6ac}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:18px;margin-top:24px}.campaign{padding:22px}.head{display:flex;justify-content:space-between}.head h2{margin:8px 0}.head strong{font-size:1.7rem;color:#79e6ac}.status{font-size:.72rem;text-transform:uppercase;letter-spacing:.08em;padding:4px 8px;border-radius:99px;background:#23372e}.status.active{background:#135c38}.status.paused{background:#634c17}.status.completed{background:#234d63}.campaign p,footer{color:#9ab0a4}.bar{height:8px;background:#1a3025;border-radius:9px;overflow:hidden;margin:18px 0}.bar i{display:block;height:100%;background:#43d98d}.metrics{font-size:.8rem}.metrics b{display:block;font-size:1.15rem;color:#fff}footer{font-size:.76rem;margin-top:18px}.empty{text-align:center;padding:60px;background:#0d1c16;border-radius:14px;margin-top:24px}@media(max-width:760px){.grid{grid-template-columns:1fr}.summary{grid-template-columns:repeat(2,1fr)}header{display:block}.metrics{grid-template-columns:repeat(2,1fr)}}
  </style></head><body><main class="wrap"><header><div><h1>Evergreen Vendor Portal</h1><p>Migration campaign health and customer adoption</p></div><a href="/admin" style="color:#79e6ac">Admin</a></header>
  <nav style="margin-bottom:20px"><a href="/portal/billing" style="color:#79e6ac">View invoice preview</a></nav><section class="summary"><div><b>${campaigns.length}</b> campaigns</div><div><b>${totals.scanned}</b> repos scanned</div><div><b>${totals.prs}</b> PRs created</div><div><b>$${totals.cost.toFixed(4)}</b> total spend</div></section>
  ${campaigns.length ? `<section class="grid">${cards}</section>` : '<div class="empty">No vendor campaigns yet. Create one through the portal API.</div>'}</main></body></html>`;
}

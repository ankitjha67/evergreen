// FR-12 - Public changefeed registry and marketplace projection
import { createHash } from "node:crypto";
import type { BreakingChangeSpec } from "../types.js";
import { specRef } from "../types.js";

export interface MarketplaceEntry {
  ref: string;
  vendor: string;
  api: string;
  version: string;
  title: string;
  languages: string[];
  rules: number;
  deadline?: string;
  docsUrl?: string;
  checksum: string;
}

export function marketplaceEntry(spec: BreakingChangeSpec): MarketplaceEntry {
  return {
    ref: specRef(spec), vendor: spec.vendor, api: spec.api, version: spec.version,
    title: spec.title, languages: [...spec.languages].sort(), rules: spec.changes.length,
    deadline: spec.deadline, docsUrl: spec.docsUrl,
    checksum: createHash("sha256").update(JSON.stringify(spec)).digest("hex"),
  };
}

export function searchMarketplace(
  specs: BreakingChangeSpec[],
  query: { q?: string; vendor?: string; language?: string } = {},
): MarketplaceEntry[] {
  const q = query.q?.trim().toLowerCase();
  const vendor = query.vendor?.trim().toLowerCase();
  const language = query.language?.trim().toLowerCase();
  return specs.map(marketplaceEntry).filter((entry) => {
    if (vendor && entry.vendor.toLowerCase() !== vendor) return false;
    if (language && !entry.languages.some((item) => item.toLowerCase() === language)) return false;
    if (q && ![entry.ref, entry.vendor, entry.api, entry.version, entry.title, ...entry.languages]
      .some((item) => item.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => a.vendor.localeCompare(b.vendor) || b.version.localeCompare(a.version));
}

const escapeHtml = (value: unknown): string => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function renderMarketplace(entries: MarketplaceEntry[]): string {
  const cards = entries.map((entry) => `<article data-search="${escapeHtml([entry.ref, entry.title, ...entry.languages].join(" ").toLowerCase())}">
    <div class="vendor">${escapeHtml(entry.vendor)}</div><h2>${escapeHtml(entry.title)}</h2>
    <p>${escapeHtml(entry.api)} <b>${escapeHtml(entry.version)}</b></p>
    <div class="tags">${entry.languages.map((lang) => `<span>${escapeHtml(lang)}</span>`).join("")}<span>${entry.rules} rules</span></div>
    <footer><code>${escapeHtml(entry.ref)}</code><a href="/api/registry/v1/specs/${encodeURIComponent(entry.ref)}">JSON</a></footer>
  </article>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evergreen Marketplace</title><style>
  :root{color-scheme:dark;font-family:Inter,system-ui;background:#07110d;color:#e8f5ee}*{box-sizing:border-box}body{margin:0}.wrap{max-width:1120px;margin:auto;padding:48px 24px}header{display:flex;justify-content:space-between;align-items:end}h1{font-size:2.4rem;margin:0}header p,p{color:#9ab0a4}input{width:100%;margin:28px 0;padding:15px 18px;border:1px solid #28513d;border-radius:10px;background:#0d1c16;color:white;font-size:1rem}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}article{background:#0d1c16;border:1px solid #1d3a2c;border-radius:14px;padding:20px}.vendor{color:#79e6ac;text-transform:uppercase;font-size:.75rem;letter-spacing:.1em}h2{font-size:1.15rem;min-height:2.8em}.tags{display:flex;gap:6px;flex-wrap:wrap}.tags span{background:#183326;padding:5px 8px;border-radius:20px;font-size:.72rem}footer{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #1d3a2c;margin-top:20px;padding-top:15px;font-size:.72rem}code{overflow:hidden;text-overflow:ellipsis}a{color:#79e6ac}.empty{text-align:center;color:#9ab0a4;padding:40px}@media(max-width:800px){.grid{grid-template-columns:1fr}header{display:block}}
  </style></head><body><main class="wrap"><header><div><h1>Changefeed Marketplace</h1><p>Verified migration specifications for breaking API changes.</p></div><a href="/api/registry/v1/index">Registry index</a></header><input id="search" placeholder="Search vendor, API, version, or language" aria-label="Search specifications"><section class="grid" id="grid">${cards}</section><div class="empty" id="empty" hidden>No matching specifications.</div></main><script>const s=document.getElementById('search'),cards=[...document.querySelectorAll('article')],empty=document.getElementById('empty');s.addEventListener('input',()=>{const q=s.value.toLowerCase().trim();let n=0;cards.forEach(c=>{const show=c.dataset.search.includes(q);c.hidden=!show;if(show)n++});empty.hidden=n!==0});</script></body></html>`;
}

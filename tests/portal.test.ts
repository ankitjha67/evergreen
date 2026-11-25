// FR-11 - Vendor campaign store and portal
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { CampaignStore, CampaignStoreError, validateCampaignInput } from "../src/portal/store.js";
import { enrichCampaigns, renderPortal } from "../src/server/portal.js";
import type { CampaignStats } from "../src/server/campaigns.js";

const dirs: string[] = [];

async function makeStore(): Promise<CampaignStore> {
  const dir = await mkdtemp(join(process.cwd(), "portal-test-"));
  dirs.push(dir);
  return new CampaignStore(join(dir, "data", "campaigns.json"));
}

const input = {
  specRef: "stripe@stripe-node@2025-03-31.basil",
  name: "Basil migration",
  description: "Move customers before sunset",
  targetRepos: 20,
  deadline: "2027-01-31",
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("CampaignStore", () => {
  it("creates and durably reloads a draft campaign", async () => {
    const store = await makeStore();
    const created = await store.create(input);
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.status).toBe("draft");
    expect((await store.list())[0]).toEqual(created);
  });

  it("updates campaign metadata", async () => {
    const store = await makeStore();
    const created = await store.create(input);
    const updated = await store.update(created.id, { name: "Updated", targetRepos: 50 });
    expect(updated.name).toBe("Updated");
    expect(updated.targetRepos).toBe(50);
  });

  it("supports the draft-active-paused-active-completed lifecycle", async () => {
    const store = await makeStore();
    const created = await store.create(input);
    expect((await store.transition(created.id, "active")).activatedAt).toBeTruthy();
    expect((await store.transition(created.id, "paused")).status).toBe("paused");
    await store.transition(created.id, "active");
    expect((await store.transition(created.id, "completed")).completedAt).toBeTruthy();
  });

  it("rejects illegal transitions and completed edits", async () => {
    const store = await makeStore();
    const created = await store.create(input);
    await expect(store.transition(created.id, "completed")).rejects.toMatchObject({ code: "conflict" });
    await store.transition(created.id, "active");
    await store.transition(created.id, "completed");
    await expect(store.update(created.id, { name: "Too late" })).rejects.toBeInstanceOf(CampaignStoreError);
  });

  it("only deletes draft campaigns", async () => {
    const store = await makeStore();
    const draft = await store.create(input);
    await store.delete(draft.id);
    expect(await store.list()).toEqual([]);
    const active = await store.create(input);
    await store.transition(active.id, "active");
    await expect(store.delete(active.id)).rejects.toMatchObject({ code: "conflict" });
  });

  it("serializes concurrent creates without losing records", async () => {
    const store = await makeStore();
    await Promise.all(Array.from({ length: 8 }, (_, index) => store.create({ ...input, name: `Campaign ${index}` })));
    expect(await store.list()).toHaveLength(8);
  });
});

describe("campaign input validation", () => {
  it("normalizes valid input", () => {
    expect(validateCampaignInput({ ...input, name: "  Basil  " })).toMatchObject({ name: "Basil", targetRepos: 20 });
  });

  it.each([
    [{ ...input, name: "" }, "name"],
    [{ ...input, targetRepos: 0 }, "targetRepos"],
    [{ ...input, targetRepos: 1.5 }, "targetRepos"],
    [{ ...input, deadline: "not-a-date" }, "deadline"],
    [{ ...input, description: "x".repeat(2001) }, "description"],
  ])("rejects invalid values", (value, field) => {
    expect(() => validateCampaignInput(value)).toThrow(field);
  });
});

describe("portal projection", () => {
  it("joins analytics and caps progress at 100 percent", async () => {
    const store = await makeStore();
    const campaign = await store.create({ ...input, targetRepos: 2 });
    const stats: CampaignStats = {
      specRef: input.specRef, vendor: "stripe", api: "stripe-node", version: "v1",
      reposScanned: 3, reposAffected: 2, totalFindings: 4, prsCreated: 1,
      totalCostUSD: 0.25, totalTokens: { input: 10, output: 5 }, repos: [],
      firstSeen: "2026-01-01T00:00:00Z", lastSeen: "2026-01-02T00:00:00Z",
    };
    const view = enrichCampaigns([campaign], [stats])[0];
    expect(view.analytics).toBe(stats);
    expect(view.progressPercent).toBe(100);
  });

  it("renders an empty state and escapes vendor-controlled text", async () => {
    expect(renderPortal([])).toContain("No vendor campaigns yet");
    const store = await makeStore();
    const campaign = await store.create({ ...input, name: "<script>alert(1)</script>" });
    const html = renderPortal(enrichCampaigns([campaign], []));
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

// FR-11.1/11.2 - Durable vendor campaign definitions and lifecycle
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type CampaignStatus = "draft" | "active" | "paused" | "completed";

export interface PortalCampaign {
  id: string;
  specRef: string;
  name: string;
  description?: string;
  targetRepos: number;
  deadline?: string;
  status: CampaignStatus;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
  completedAt?: string;
}

export interface CampaignInput {
  specRef: string;
  name: string;
  description?: string;
  targetRepos: number;
  deadline?: string;
}

export class CampaignStoreError extends Error {
  constructor(public readonly code: "invalid" | "not_found" | "conflict", message: string) {
    super(message);
    this.name = "CampaignStoreError";
  }
}

const TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  draft: ["active"],
  active: ["paused", "completed"],
  paused: ["active", "completed"],
  completed: [],
};

export function validateCampaignInput(value: unknown, partial = false): Partial<CampaignInput> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CampaignStoreError("invalid", "Request body must be a JSON object");
  }
  const body = value as Record<string, unknown>;
  const out: Partial<CampaignInput> = {};
  const required = (key: keyof CampaignInput) => !partial || Object.hasOwn(body, key);

  if (required("specRef")) {
    if (typeof body.specRef !== "string" || !body.specRef.trim()) throw new CampaignStoreError("invalid", "specRef is required");
    out.specRef = body.specRef.trim();
  }
  if (required("name")) {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
      throw new CampaignStoreError("invalid", "name must be between 1 and 120 characters");
    }
    out.name = body.name.trim();
  }
  if (Object.hasOwn(body, "description")) {
    if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 2000)) {
      throw new CampaignStoreError("invalid", "description must be at most 2000 characters");
    }
    out.description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : undefined;
  }
  if (required("targetRepos")) {
    if (!Number.isInteger(body.targetRepos) || (body.targetRepos as number) < 1) {
      throw new CampaignStoreError("invalid", "targetRepos must be a positive integer");
    }
    out.targetRepos = body.targetRepos as number;
  }
  if (Object.hasOwn(body, "deadline")) {
    if (body.deadline !== undefined && (typeof body.deadline !== "string" || Number.isNaN(Date.parse(body.deadline)))) {
      throw new CampaignStoreError("invalid", "deadline must be a valid ISO date");
    }
    out.deadline = body.deadline as string | undefined;
  }
  return out;
}

export class CampaignStore {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async list(): Promise<PortalCampaign[]> {
    await this.writeQueue;
    return this.readAll();
  }

  async create(input: CampaignInput): Promise<PortalCampaign> {
    return this.mutate((campaigns) => {
      const now = new Date().toISOString();
      const campaign: PortalCampaign = { id: randomUUID(), ...input, status: "draft", createdAt: now, updatedAt: now };
      campaigns.push(campaign);
      return campaign;
    });
  }

  async update(id: string, patch: Partial<CampaignInput>): Promise<PortalCampaign> {
    return this.mutate((campaigns) => {
      const campaign = campaigns.find((item) => item.id === id);
      if (!campaign) throw new CampaignStoreError("not_found", "Campaign not found");
      if (campaign.status === "completed") throw new CampaignStoreError("conflict", "Completed campaigns cannot be edited");
      Object.assign(campaign, patch, { updatedAt: new Date().toISOString() });
      return campaign;
    });
  }

  async transition(id: string, status: CampaignStatus): Promise<PortalCampaign> {
    if (!Object.hasOwn(TRANSITIONS, status)) throw new CampaignStoreError("invalid", "Invalid campaign status");
    return this.mutate((campaigns) => {
      const campaign = campaigns.find((item) => item.id === id);
      if (!campaign) throw new CampaignStoreError("not_found", "Campaign not found");
      if (!TRANSITIONS[campaign.status].includes(status)) {
        throw new CampaignStoreError("conflict", `Cannot transition campaign from ${campaign.status} to ${status}`);
      }
      const now = new Date().toISOString();
      campaign.status = status;
      campaign.updatedAt = now;
      if (status === "active" && !campaign.activatedAt) campaign.activatedAt = now;
      if (status === "completed") campaign.completedAt = now;
      return campaign;
    });
  }

  async delete(id: string): Promise<void> {
    await this.mutate((campaigns) => {
      const index = campaigns.findIndex((item) => item.id === id);
      if (index < 0) throw new CampaignStoreError("not_found", "Campaign not found");
      if (campaigns[index].status !== "draft") throw new CampaignStoreError("conflict", "Only draft campaigns can be deleted");
      campaigns.splice(index, 1);
    });
  }

  private async readAll(): Promise<PortalCampaign[]> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("campaign store root must be an array");
      return parsed as PortalCampaign[];
    } catch (error: any) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  private mutate<T>(operation: (campaigns: PortalCampaign[]) => T): Promise<T> {
    const run = this.writeQueue.then(async () => {
      const campaigns = await this.readAll();
      const result = operation(campaigns);
      await mkdir(dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(tempPath, `${JSON.stringify(campaigns, null, 2)}\n`, "utf8");
      await rename(tempPath, this.filePath);
      return result;
    });
    this.writeQueue = run.catch(() => undefined);
    return run;
  }
}

import type {
  Contact,
  Creator,
  Opportunity,
  Organization,
  PlatformAccount,
  Project,
  SubmissionBatch,
} from "@/lib/types";
import { organizations } from "./organizations";
import { contacts } from "./contacts";
import { creators } from "./creators";
import { projects } from "./projects";
import { opportunities } from "./opportunities";
import { submissionBatches } from "./submissions";

/*
 * 视觉样板（M1）统一数据入口。
 * 全部为固定、脱敏、虚构 fixture；仅用于视觉样板，不代表真实业务写入。
 */
export const fixture = {
  organizations,
  contacts,
  creators,
  projects,
  opportunities,
  submissionBatches,
};

export function getCreator(id: string): Creator | undefined {
  return creators.find((c) => c.id === id);
}

export function getContact(id?: string | null): Contact | undefined {
  if (!id) return undefined;
  return contacts.find((c) => c.id === id);
}

export function getOrganization(id?: string | null): Organization | undefined {
  if (!id) return undefined;
  return organizations.find((o) => o.id === id);
}

export function getProject(id: string): Project | undefined {
  return projects.find((p) => p.id === id);
}

export function getAccount(
  accountId: string,
): { account: PlatformAccount; creator: Creator } | undefined {
  for (const creator of creators) {
    const account = creator.accounts.find((a) => a.id === accountId);
    if (account) return { account, creator };
  }
  return undefined;
}

export function getOpportunitiesByProject(projectId: string): Opportunity[] {
  return opportunities.filter((o) => o.projectId === projectId);
}

export function getOpportunity(id: string): Opportunity | undefined {
  return opportunities.find((o) => o.id === id);
}

export function getBatchesByProject(projectId: string): SubmissionBatch[] {
  return submissionBatches.filter((b) => b.projectId === projectId);
}

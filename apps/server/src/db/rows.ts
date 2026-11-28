/*
 * 行 → DTO 映射与公共查询辅助。所有服务统一从这里取行，避免各处重复解析。
 */

import type { Db } from "./connection.js";
import type {
  CreatorDTO,
  OrganizationDTO,
  PlatformAccountDTO,
  ContactDTO,
  RelationshipDTO,
} from "../domain/types.js";

export function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  return JSON.parse(raw) as T;
}

export interface CreatorRow {
  id: string;
  display_name: string;
  type: string | null;
  aliases: string;
  tags: string;
  note: string | null;
  source: string | null;
  asset_status: "library" | "temporary";
  archived: number;
}

export interface AccountRow {
  id: string;
  creator_id: string;
  platform: string;
  platform_user_id: string | null;
  profile_url: string | null;
  nickname: string;
  followers: number | null;
  followers_observed_at: string | null;
}

export function mapAccount(r: AccountRow): PlatformAccountDTO {
  return {
    id: r.id,
    platform: r.platform as PlatformAccountDTO["platform"],
    platformUserId: r.platform_user_id,
    profileUrl: r.profile_url,
    nickname: r.nickname,
    followers: r.followers,
    followersObservedAt: r.followers_observed_at,
  };
}

export function listAccounts(db: Db, creatorId: string): PlatformAccountDTO[] {
  const rows = db
    .prepare("SELECT * FROM platform_accounts WHERE creator_id = ? ORDER BY rowid")
    .all(creatorId) as AccountRow[];
  return rows.map(mapAccount);
}

export function mapCreator(row: CreatorRow, accounts: PlatformAccountDTO[]): CreatorDTO {
  return {
    id: row.id,
    displayName: row.display_name,
    type: (row.type as CreatorDTO["type"]) ?? null,
    aliases: parseJson<string[]>(row.aliases) ?? [],
    tags: parseJson<string[]>(row.tags) ?? [],
    note: row.note,
    source: row.source,
    assetStatus: row.asset_status,
    archived: row.archived === 1,
    accounts,
  };
}

export interface ContactRow {
  id: string;
  name: string;
  role: string | null;
  wechat: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  organization_id: string | null;
}

export function mapContact(r: ContactRow): ContactDTO {
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    wechat: r.wechat,
    phone: r.phone,
    email: r.email,
    note: r.note,
    organizationId: r.organization_id,
  };
}

export interface OrganizationRow {
  id: string;
  name: string;
  type: string | null;
  note: string | null;
}

export function mapOrganization(r: OrganizationRow): OrganizationDTO {
  return { id: r.id, name: r.name, type: r.type, note: r.note };
}

export interface RelationshipRow {
  id: string;
  contact_id: string | null;
  organization_id: string | null;
  creator_id: string;
  role: string;
  channel: string | null;
  account_id: string | null;
  active: number;
}

export function mapRelationship(r: RelationshipRow): RelationshipDTO {
  return {
    id: r.id,
    contactId: r.contact_id,
    organizationId: r.organization_id,
    creatorId: r.creator_id,
    role: r.role,
    channel: r.channel,
    accountId: r.account_id,
    active: r.active === 1,
  };
}

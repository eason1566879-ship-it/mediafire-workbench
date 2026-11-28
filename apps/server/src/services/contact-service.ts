/*
 * 联系人 / 机构 / 关系服务（M-03/A-01/H-02/H-03，M3 W1 所有）。
 * - 联系人、机构独立于达人主体；同一商务可代理多个达人，同一达人可有多个联系渠道；
 * - 关系（联系人/机构 ↔ 达人）多对多；换商务不删除历史：旧关系置为失效（active=0）保留；
 * - 联系电话/微信不作为达人唯一键，绝不据此合并主体；
 * - 临时达人提升入库仅改 asset_status，ID/机会/报价/历史不变（H-02）。
 * 本文件只做本模块写入；公共 creator-service 只读复用，不改其签名。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import {
  mapContact,
  mapOrganization,
  mapRelationship,
  type ContactRow,
  type OrganizationRow,
  type RelationshipRow,
} from "../db/rows.js";
import { getCreator } from "./creator-service.js";
import { listQuotes } from "./quote-service.js";
import { listConfirmations } from "./confirmation-service.js";
import { listReferenceQuotes, type ReferenceQuoteDTO } from "./reference-quote-service.js";
import type {
  ContactDTO,
  OrganizationDTO,
  RelationshipDTO,
  CreatorDTO,
  CommunicationStatus,
  CreatorType,
} from "../domain/types.js";

/* ==================== 联系人 ==================== */

export interface ContactInput {
  name: string;
  role?: string | null;
  wechat?: string | null;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  organizationId?: string | null;
}

export function createContact(db: Db, input: ContactInput): ContactDTO {
  const name = (input.name ?? "").trim();
  if (!name) throw err.validation("联系人称呼必填");
  const id = newId("ct");
  db.prepare(
    `INSERT INTO contacts (id, name, role, wechat, phone, email, note, organization_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    input.role ?? null,
    input.wechat ?? null,
    input.phone ?? null,
    input.email ?? null,
    input.note ?? null,
    input.organizationId ?? null,
    nowIso(),
    nowIso(),
  );
  return getContact(db, id)!;
}

export function getContact(db: Db, id: string): ContactDTO | undefined {
  const row = db.prepare("SELECT * FROM contacts WHERE id = ?").get(id) as ContactRow | undefined;
  return row ? mapContact(row) : undefined;
}

export function listContacts(db: Db): ContactDTO[] {
  const rows = db.prepare("SELECT * FROM contacts ORDER BY rowid").all() as ContactRow[];
  return rows.map(mapContact);
}

export function updateContact(db: Db, id: string, patch: Partial<ContactInput>): ContactDTO {
  const existing = getContact(db, id);
  if (!existing) throw err.notFound("联系人不存在", { contactId: id });
  if (patch.name !== undefined && !patch.name.trim()) throw err.validation("联系人称呼不能为空");
  db.prepare(
    `UPDATE contacts SET
       name = ?, role = ?, wechat = ?, phone = ?, email = ?, note = ?, organization_id = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    (patch.name ?? existing.name).trim(),
    patch.role !== undefined ? patch.role ?? null : existing.role,
    patch.wechat !== undefined ? patch.wechat ?? null : existing.wechat,
    patch.phone !== undefined ? patch.phone ?? null : existing.phone,
    patch.email !== undefined ? patch.email ?? null : existing.email,
    patch.note !== undefined ? patch.note ?? null : existing.note,
    patch.organizationId !== undefined ? patch.organizationId ?? null : existing.organizationId,
    nowIso(),
    id,
  );
  return getContact(db, id)!;
}

/** 仅当联系人未被关系/机会/报价引用时才删除；被引用一律保留（H-03）。 */
export function deleteContact(db: Db, id: string): void {
  const existing = getContact(db, id);
  if (!existing) throw err.notFound("联系人不存在", { contactId: id });
  const usedRel = db
    .prepare("SELECT COUNT(*) c FROM relationships WHERE contact_id = ?")
    .get(id) as { c: number };
  const usedOpp = db
    .prepare("SELECT COUNT(*) c FROM opportunities WHERE primary_contact_id = ?")
    .get(id) as { c: number };
  const usedQuote = db
    .prepare("SELECT COUNT(*) c FROM quote_revisions WHERE provider_contact_id = ?")
    .get(id) as { c: number };
  if (usedRel.c + usedOpp.c + usedQuote.c > 0) {
    throw err.conflict("该联系人已被关系/机会/报价引用，不能删除，可改为失效关系", { contactId: id });
  }
  db.prepare("DELETE FROM contacts WHERE id = ?").run(id);
}

/* ==================== 机构 ==================== */

export interface OrganizationInput {
  name: string;
  type?: string | null;
  note?: string | null;
}

export function createOrganization(db: Db, input: OrganizationInput): OrganizationDTO {
  const name = (input.name ?? "").trim();
  if (!name) throw err.validation("机构名称必填");
  const id = newId("org");
  db.prepare(
    `INSERT INTO organizations (id, name, type, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, name, input.type ?? null, input.note ?? null, nowIso(), nowIso());
  return getOrganization(db, id)!;
}

export function getOrganization(db: Db, id: string): OrganizationDTO | undefined {
  const row = db.prepare("SELECT * FROM organizations WHERE id = ?").get(id) as
    | OrganizationRow
    | undefined;
  return row ? mapOrganization(row) : undefined;
}

export function listOrganizations(db: Db): OrganizationDTO[] {
  const rows = db.prepare("SELECT * FROM organizations ORDER BY rowid").all() as OrganizationRow[];
  return rows.map(mapOrganization);
}

export function updateOrganization(
  db: Db,
  id: string,
  patch: Partial<OrganizationInput>,
): OrganizationDTO {
  const existing = getOrganization(db, id);
  if (!existing) throw err.notFound("机构不存在", { organizationId: id });
  if (patch.name !== undefined && !patch.name.trim()) throw err.validation("机构名称不能为空");
  db.prepare("UPDATE organizations SET name = ?, type = ?, note = ?, updated_at = ? WHERE id = ?").run(
    (patch.name ?? existing.name).trim(),
    patch.type !== undefined ? patch.type ?? null : existing.type,
    patch.note !== undefined ? patch.note ?? null : existing.note,
    nowIso(),
    id,
  );
  return getOrganization(db, id)!;
}

export function deleteOrganization(db: Db, id: string): void {
  const existing = getOrganization(db, id);
  if (!existing) throw err.notFound("机构不存在", { organizationId: id });
  const usedContact = db
    .prepare("SELECT COUNT(*) c FROM contacts WHERE organization_id = ?")
    .get(id) as { c: number };
  const usedRel = db
    .prepare("SELECT COUNT(*) c FROM relationships WHERE organization_id = ?")
    .get(id) as { c: number };
  if (usedContact.c + usedRel.c > 0) {
    throw err.conflict("该机构仍被联系人或关系引用，不能删除", { organizationId: id });
  }
  db.prepare("DELETE FROM organizations WHERE id = ?").run(id);
}

/* ==================== 关系（多对多，失效保留） ==================== */

export interface LinkRelationshipInput {
  creatorId: string;
  contactId?: string | null;
  organizationId?: string | null;
  role: string;
  channel?: string | null;
  accountId?: string | null;
}

export function linkRelationship(db: Db, input: LinkRelationshipInput): RelationshipDTO {
  const creator = getCreator(db, input.creatorId);
  if (!creator) throw err.notFound("达人主体不存在", { creatorId: input.creatorId });
  if (!input.contactId && !input.organizationId) {
    throw err.validation("关系必须指定联系人或机构其一");
  }
  if (input.contactId && !getContact(db, input.contactId)) {
    throw err.notFound("联系人不存在", { contactId: input.contactId });
  }
  if (input.organizationId && !getOrganization(db, input.organizationId)) {
    throw err.notFound("机构不存在", { organizationId: input.organizationId });
  }
  const role = (input.role ?? "").trim();
  if (!role) throw err.validation("关系角色必填（本人/经纪/商务等）");

  // 同一联系人/机构 + 同一达人 + 同一角色的有效关系已存在 → 幂等返回，不重复建
  const dup = db
    .prepare(
      `SELECT * FROM relationships
       WHERE creator_id = ? AND active = 1
         AND COALESCE(contact_id,'') = COALESCE(?, '')
         AND COALESCE(organization_id,'') = COALESCE(?, '')
         AND role = ?`,
    )
    .get(input.creatorId, input.contactId ?? null, input.organizationId ?? null, role) as
    | RelationshipRow
    | undefined;
  if (dup) return mapRelationship(dup);

  const id = newId("rel");
  db.prepare(
    `INSERT INTO relationships (id, contact_id, organization_id, creator_id, role, channel, account_id, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
  ).run(
    id,
    input.contactId ?? null,
    input.organizationId ?? null,
    input.creatorId,
    role,
    input.channel ?? null,
    input.accountId ?? null,
  );
  return getRelationship(db, id)!;
}

export function getRelationship(db: Db, id: string): RelationshipDTO | undefined {
  const row = db.prepare("SELECT * FROM relationships WHERE id = ?").get(id) as
    | RelationshipRow
    | undefined;
  return row ? mapRelationship(row) : undefined;
}

export function listRelationshipsByCreator(
  db: Db,
  creatorId: string,
  opts: { activeOnly?: boolean } = {},
): RelationshipDTO[] {
  const sql = opts.activeOnly
    ? "SELECT * FROM relationships WHERE creator_id = ? AND active = 1 ORDER BY rowid"
    : "SELECT * FROM relationships WHERE creator_id = ? ORDER BY rowid";
  const rows = db.prepare(sql).all(creatorId) as RelationshipRow[];
  return rows.map(mapRelationship);
}

/** 关系变更：旧关系置失效（active=0），行保留以追溯历史（M-03）。 */
export function deactivateRelationship(db: Db, id: string): RelationshipDTO {
  const existing = getRelationship(db, id);
  if (!existing) throw err.notFound("关系不存在", { relationshipId: id });
  db.prepare("UPDATE relationships SET active = 0 WHERE id = ?").run(id);
  return getRelationship(db, id)!;
}

/* ==================== 达人详情（含联系人/机构/跨项目历史） ==================== */

export interface CreatorContactRef {
  relationshipId: string;
  active: boolean;
  role: string;
  channel: string | null;
  accountId: string | null;
  contact: ContactDTO | null;
  organization: OrganizationDTO | null;
}

export interface CreatorHistoryItem {
  opportunityId: string;
  projectId: string;
  projectName: string;
  communicationStatus: CommunicationStatus;
  /** 最近一轮报价（整数分）；null = 未记录 */
  latestQuoteCents: number | null;
  latestQuoteLabel: string | null;
  confirmed: boolean;
  clientPriceCents: number | null;
  createdAt: string;
}

export interface CreatorDetailDTO extends CreatorDTO {
  contacts: CreatorContactRef[];
  history: CreatorHistoryItem[];
  /** 历史参考价（Q-01）：非永久报价，不自动成为本次成交价 */
  referenceQuotes: ReferenceQuoteDTO[];
}

export function getCreatorDetail(db: Db, creatorId: string): CreatorDetailDTO | undefined {
  const creator = getCreator(db, creatorId);
  if (!creator) return undefined;

  const relRows = db
    .prepare("SELECT * FROM relationships WHERE creator_id = ? ORDER BY active DESC, rowid")
    .all(creatorId) as RelationshipRow[];
  const contacts: CreatorContactRef[] = relRows.map((r) => {
    const contact = r.contact_id ? getContact(db, r.contact_id) ?? null : null;
    const organization = r.organization_id
      ? getOrganization(db, r.organization_id) ?? null
      : null;
    return {
      relationshipId: r.id,
      active: r.active === 1,
      role: r.role,
      channel: r.channel,
      accountId: r.account_id,
      contact,
      organization,
    };
  });

  const oppRows = db
    .prepare(
      `SELECT o.id, o.project_id, o.communication_status, o.created_at, p.name AS project_name
       FROM opportunities o JOIN projects p ON p.id = o.project_id
       WHERE o.creator_id = ? ORDER BY o.created_at`,
    )
    .all(creatorId) as {
    id: string;
    project_id: string;
    communication_status: CommunicationStatus;
    created_at: string;
    project_name: string;
  }[];

  const history: CreatorHistoryItem[] = oppRows.map((o) => {
    const quotes = listQuotes(db, o.id);
    const latest = quotes[quotes.length - 1];
    let latestQuoteCents: number | null = null;
    let latestQuoteLabel: string | null = null;
    if (latest) {
      if (latest.pricingMode === "package") {
        latestQuoteCents = latest.packageAmountCents;
        latestQuoteLabel = "打包";
      } else {
        const sum = latest.lines.reduce((s, l) => s + l.lineAmountCents, 0);
        latestQuoteCents = sum > 0 ? sum : null;
        latestQuoteLabel = "单项";
      }
    }
    const confirmations = listConfirmations(db, o.id);
    const activeConf = confirmations.find((c) => c.status === "confirmed");
    return {
      opportunityId: o.id,
      projectId: o.project_id,
      projectName: o.project_name,
      communicationStatus: o.communication_status,
      latestQuoteCents,
      latestQuoteLabel,
      confirmed: Boolean(activeConf),
      clientPriceCents: activeConf?.clientPriceCents ?? null,
      createdAt: o.created_at,
    };
  });

  return { ...creator, contacts, history, referenceQuotes: listReferenceQuotes(db, creatorId) };
}

/* ==================== 临时达人提升入库（H-02） ==================== */

/**
 * 收进达人库：仅 asset_status temporary → library。
 * 内部 ID、机会、报价、提报、历史全部不变，不复制第二套档案。
 */
export function promoteToLibrary(db: Db, creatorId: string): CreatorDTO {
  const creator = getCreator(db, creatorId);
  if (!creator) throw err.notFound("达人主体不存在", { creatorId });
  if (creator.assetStatus === "library") return creator;
  db.prepare(
    "UPDATE creators SET asset_status = 'library', updated_at = ? WHERE id = ?",
  ).run(nowIso(), creatorId);
  return getCreator(db, creatorId)!;
}

/* ==================== 达人资料轻量编辑（仅本模块自有字段） ==================== */

export interface CreatorProfilePatch {
  displayName?: string;
  type?: CreatorType | null;
  aliases?: string[];
  tags?: string[];
  note?: string | null;
  source?: string | null;
}

export function updateCreatorProfile(db: Db, creatorId: string, patch: CreatorProfilePatch): CreatorDTO {
  const existing = getCreator(db, creatorId);
  if (!existing) throw err.notFound("达人主体不存在", { creatorId });
  if (patch.displayName !== undefined && !patch.displayName.trim()) {
    throw err.validation("达人显示名不能为空");
  }
  const typeValues: CreatorType[] = ["individual", "team", "studio"];
  if (patch.type !== undefined && patch.type !== null && !typeValues.includes(patch.type)) {
    throw err.validation("达人类型非法", { type: patch.type });
  }
  db.prepare(
    `UPDATE creators SET display_name = ?, type = ?, aliases = ?, tags = ?, note = ?, source = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    (patch.displayName ?? existing.displayName).trim(),
    patch.type !== undefined ? patch.type : existing.type,
    patch.aliases !== undefined ? JSON.stringify(patch.aliases) : JSON.stringify(existing.aliases),
    patch.tags !== undefined ? JSON.stringify(patch.tags) : JSON.stringify(existing.tags),
    patch.note !== undefined ? patch.note ?? null : existing.note,
    patch.source !== undefined ? patch.source ?? null : existing.source,
    nowIso(),
    creatorId,
  );
  return getCreator(db, creatorId)!;
}

/** 供导入/合并复用：按微信/手机查找既有联系人（只作提示，不据此合并达人）。 */
export function findContactByChannel(
  db: Db,
  channels: { wechat?: string | null; phone?: string | null },
): ContactDTO | undefined {
  if (channels.wechat) {
    const row = db
      .prepare("SELECT * FROM contacts WHERE wechat = ? LIMIT 1")
      .get(channels.wechat) as ContactRow | undefined;
    if (row) return mapContact(row);
  }
  if (channels.phone) {
    const row = db
      .prepare("SELECT * FROM contacts WHERE phone = ? LIMIT 1")
      .get(channels.phone) as ContactRow | undefined;
    if (row) return mapContact(row);
  }
  return undefined;
}

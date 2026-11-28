/*
 * 沟通记录服务（J-01 第 6 步/S-01）。只记录事实，不提供发送接口；
 * 关联达人与可选机会，不创建消息发送服务（P-05）。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { getCreator } from "./creator-service.js";
import type { InteractionDTO } from "../domain/types.js";

export interface RecordInteractionInput {
  creatorId: string;
  opportunityId?: string | null;
  contactId?: string | null;
  time?: string | null;
  channel?: string | null;
  summary: string;
  excerpt?: string | null;
}

interface InteractionRow {
  id: string;
  creator_id: string;
  opportunity_id: string | null;
  contact_id: string | null;
  time: string;
  channel: string | null;
  summary: string;
  excerpt: string | null;
}

function mapInteraction(r: InteractionRow): InteractionDTO {
  return {
    id: r.id,
    creatorId: r.creator_id,
    opportunityId: r.opportunity_id,
    contactId: r.contact_id,
    time: r.time,
    channel: r.channel,
    summary: r.summary,
    excerpt: r.excerpt,
  };
}

export function recordInteraction(db: Db, input: RecordInteractionInput): InteractionDTO {
  const creator = getCreator(db, input.creatorId);
  if (!creator) throw err.notFound("达人主体不存在", { creatorId: input.creatorId });
  const summary = (input.summary ?? "").trim();
  if (!summary) throw err.validation("沟通摘要必填");

  const id = newId("i");
  db.prepare(
    `INSERT INTO interactions
      (id, creator_id, opportunity_id, contact_id, time, channel, summary, excerpt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.creatorId,
    input.opportunityId ?? null,
    input.contactId ?? null,
    input.time ?? nowIso().slice(0, 10),
    input.channel ?? null,
    summary,
    input.excerpt ?? null,
    nowIso(),
  );
  const row = db.prepare("SELECT * FROM interactions WHERE id = ?").get(id) as InteractionRow;
  return mapInteraction(row);
}

export function listInteractionsByCreator(db: Db, creatorId: string): InteractionDTO[] {
  const rows = db
    .prepare("SELECT * FROM interactions WHERE creator_id = ? ORDER BY time, rowid")
    .all(creatorId) as InteractionRow[];
  return rows.map(mapInteraction);
}

export function listInteractionsByOpportunity(db: Db, opportunityId: string): InteractionDTO[] {
  const rows = db
    .prepare("SELECT * FROM interactions WHERE opportunity_id = ? ORDER BY time, rowid")
    .all(opportunityId) as InteractionRow[];
  return rows.map(mapInteraction);
}

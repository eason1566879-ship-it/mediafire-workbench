/*
 * 人工合并服务（I-06/T-07 后半，M3 W1 所有）。
 * - 预览并列双方资料/账号/联系人/项目引用/冲突字段；冲突未解决不得执行；
 * - 合并为事务，开始前必须自动备份（DI 注入 createBackup）；失败整体回滚，原状保留；
 * - 保留旧 ID → 主记录重定向（merge_redirects）与审计（merge_audit）；历史快照不改写；
 * - 不得丢报价/提报：依赖随机会一并迁移，锁定快照 JSON 原样保留；
 * - 正式路由未注入 createBackup（M6 备份未就绪）→ 明确阻断，不改正式数据。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { withIdempotency } from "./idempotency.js";
import { getCreator } from "./creator-service.js";
import type { CreatorDTO } from "../domain/types.js";

/** M6 备份能力（由 M6 注入；本模块不实现备份）。 */
export type CreateBackupFn = (db: Db, input: { destinationPath?: string }) => {
  path: string;
  manifest: unknown;
};

export interface MergeConflictItem {
  field: string;
  label: string;
  targetValue: unknown;
  sourceValue: unknown;
  chosen: "target" | "source" | null;
}

export interface ProjectRef {
  projectId: string;
  opportunityId: string;
  side: "target" | "source";
}

export interface MergePreviewDTO {
  targetCreatorId: string;
  sourceCreatorId: string;
  target: CreatorDTO;
  source: CreatorDTO;
  accounts: { target: number; source: number };
  contacts: number;
  projectRefs: ProjectRef[];
  conflicts: MergeConflictItem[];
}

export interface MergeResult {
  targetCreatorId: string;
  mergedSourceCreatorId: string;
  redirects: Record<string, string>;
}

const PROFILE_FIELDS: { field: string; label: string; get: (c: CreatorDTO) => unknown }[] = [
  { field: "displayName", label: "显示名", get: (c) => c.displayName },
  { field: "type", label: "类型", get: (c) => c.type },
  { field: "aliases", label: "别名", get: (c) => c.aliases },
  { field: "tags", label: "标签", get: (c) => c.tags },
  { field: "note", label: "备注", get: (c) => c.note },
  { field: "source", label: "来源", get: (c) => c.source },
];

export function previewMerge(
  db: Db,
  input: { sourceCreatorId: string; targetCreatorId: string },
): MergePreviewDTO {
  const source = getCreator(db, input.sourceCreatorId);
  const target = getCreator(db, input.targetCreatorId);
  if (!source) throw err.notFound("待合并达人不存在", { creatorId: input.sourceCreatorId });
  if (!target) throw err.notFound("主记录达人不存在", { creatorId: input.targetCreatorId });
  if (source.id === target.id) throw err.validation("不能合并同一个达人");

  const conflicts: MergeConflictItem[] = PROFILE_FIELDS.map(({ field, label, get }) => {
    const tv = get(target);
    const sv = get(source);
    const differ = JSON.stringify(tv ?? null) !== JSON.stringify(sv ?? null);
    const both =
      tv !== null && tv !== undefined && JSON.stringify(tv) !== "[]" &&
      sv !== null && sv !== undefined && JSON.stringify(sv) !== "[]";
    const chosen: "target" | "source" | null = differ && both ? null : "target";
    return {
      field,
      label,
      targetValue: tv,
      sourceValue: sv,
      chosen,
    };
  }).filter((c) => c.chosen === null || c.chosen === "target");

  const projectRefs: ProjectRef[] = [
    ...listOpportunityRefs(db, target.id, "target"),
    ...listOpportunityRefs(db, source.id, "source"),
  ];

  const contactRows = db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(contact_id, organization_id)) c FROM relationships
       WHERE creator_id IN (?, ?) AND active = 1`,
    )
    .get(target.id, source.id) as { c: number };

  return {
    targetCreatorId: target.id,
    sourceCreatorId: source.id,
    target,
    source,
    accounts: { target: target.accounts.length, source: source.accounts.length },
    contacts: contactRows.c,
    projectRefs,
    conflicts,
  };
}

function listOpportunityRefs(db: Db, creatorId: string, side: "target" | "source"): ProjectRef[] {
  const rows = db
    .prepare("SELECT id, project_id FROM opportunities WHERE creator_id = ? ORDER BY rowid")
    .all(creatorId) as { id: string; project_id: string }[];
  return rows.map((r) => ({ projectId: r.project_id, opportunityId: r.id, side }));
}

export interface MergeInput {
  sourceCreatorId: string;
  targetCreatorId: string;
  conflictChoices: { field: string; chosen: "target" | "source" }[];
  dataVersion?: number;
  idempotencyKey?: string;
  /** M6 注入；缺省 → 阻断（备份未就绪） */
  createBackup?: CreateBackupFn;
}

export function mergeCreators(db: Db, input: MergeInput): MergeResult {
  const source = getCreator(db, input.sourceCreatorId);
  const target = getCreator(db, input.targetCreatorId);
  if (!source) throw err.notFound("待合并达人不存在", { creatorId: input.sourceCreatorId });
  if (!target) throw err.notFound("主记录达人不存在", { creatorId: input.targetCreatorId });
  if (source.id === target.id) throw err.validation("不能合并同一个达人");

  // 备份未就绪 → 明确阻断，不写正式数据（I-06/M6 依赖）
  if (!input.createBackup) {
    throw err.state("备份能力就绪后才支持合并：当前未注入 createBackup，合并已阻断，正式数据未改动");
  }

  // 冲突未解决不得执行
  const preview = previewMerge(db, input);
  const chosenMap = new Map(input.conflictChoices.map((c) => [c.field, c.chosen]));
  const unresolved = preview.conflicts.filter((c) => {
    const chosen = chosenMap.get(c.field);
    return chosen !== "target" && chosen !== "source";
  });
  if (unresolved.length > 0) {
    throw err.validation("存在未解决的冲突字段，请逐项选择保留值", {
      unresolved: unresolved.map((u) => u.field),
    });
  }

  // 同项目双机会必须显式解决：opportunity:<oppId> = target|source
  const oppChoices = new Map(
    input.conflictChoices
      .filter((c) => c.field.startsWith("opportunity:"))
      .map((c) => [c.field.slice("opportunity:".length), c.chosen]),
  );
  const sameProjectPairs = findSameProjectPairs(db, source.id, target.id);
  for (const pair of sameProjectPairs) {
    if (!oppChoices.has(pair.sourceOppId)) {
      throw err.validation("同项目存在双机会，须指定保留哪一个", { pair });
    }
  }

  // 账号强身份冲突：同源账号 puid 已存在于主记录 → 阻止
  for (const sa of source.accounts) {
    if (!sa.platformUserId) continue;
    const clash = target.accounts.find(
      (ta) => ta.platform === sa.platform && ta.platformUserId === sa.platformUserId,
    );
    if (clash) {
      throw err.conflict("双方存在同平台同稳定ID账号，属同一账号，无需合并", {
        platform: sa.platform,
        platformUserId: sa.platformUserId,
      });
    }
  }

  return withIdempotency(db, input.idempotencyKey, () => {
    // 备份在事务外先完成；备份失败抛错即中止，不进入事务
    input.createBackup!(db, {});

    const tx = db.transaction(() => {
      // 1) 应用冲突字段选择到主记录
      for (const choice of input.conflictChoices) {
        if (!choice.field.startsWith("opportunity:")) {
          applyProfileChoice(db, target.id, choice.field, choice.chosen, source.id);
        }
      }

      // 2) 迁移账号
      db.prepare("UPDATE platform_accounts SET creator_id = ?, updated_at = ? WHERE creator_id = ?").run(
        target.id,
        nowIso(),
        source.id,
      );

      // 3) 迁移关系（联系人/机构关联）
      db.prepare("UPDATE relationships SET creator_id = ? WHERE creator_id = ?").run(
        target.id,
        source.id,
      );

      // 4) 迁移沟通记录的主体归属（机会归属另算）
      db.prepare("UPDATE interactions SET creator_id = ? WHERE creator_id = ?").run(
        target.id,
        source.id,
      );

      // 5) 机会：不同项目直接迁移；同项目双机会按选择合并依赖后删除败者
      const sourceOpps = db
        .prepare("SELECT id, project_id FROM opportunities WHERE creator_id = ?")
        .all(source.id) as { id: string; project_id: string }[];
      for (const opp of sourceOpps) {
        const targetOpp = db
          .prepare("SELECT id FROM opportunities WHERE project_id = ? AND creator_id = ?")
          .get(opp.project_id, target.id) as { id: string } | undefined;
        if (!targetOpp) {
          db.prepare("UPDATE opportunities SET creator_id = ?, updated_at = ? WHERE id = ?").run(
            target.id,
            nowIso(),
            opp.id,
          );
          continue;
        }
        const winner = oppChoices.get(opp.id) === "source" ? opp.id : targetOpp.id;
        const loser = winner === opp.id ? targetOpp.id : opp.id;
        moveOppDependents(db, loser, winner);
        db.prepare("DELETE FROM opportunities WHERE id = ?").run(loser);
      }

      // 6) 自定义字段值（creator 级）跟随主体
      db.prepare(
        `UPDATE custom_field_values SET entity_id = ?
         WHERE entity_id = ? AND field_id IN (SELECT id FROM custom_field_definitions WHERE entity_type = 'creator')`,
      ).run(target.id, source.id);

      // 7) 源主体归档保留（不删除，历史 FK 完整）；写重定向与审计
      db.prepare("UPDATE creators SET archived = 1, updated_at = ? WHERE id = ?").run(
        nowIso(),
        source.id,
      );
      db.prepare(
        `INSERT INTO merge_redirects (old_id, new_id, entity_type, merge_id, created_at)
         VALUES (?, ?, 'creator', ?, ?)`,
      ).run(source.id, target.id, newId("mg"), nowIso());
      db.prepare(
        `INSERT INTO merge_audit (id, source_creator_id, target_creator_id, conflict_choices, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        newId("mga"),
        source.id,
        target.id,
        JSON.stringify(input.conflictChoices),
        nowIso(),
      );
    });
    tx();

    return {
      targetCreatorId: target.id,
      mergedSourceCreatorId: source.id,
      redirects: { [source.id]: target.id },
    };
  });
}

function applyProfileChoice(
  db: Db,
  targetId: string,
  field: string,
  chosen: "target" | "source",
  sourceId: string,
): void {
  if (chosen === "target") return;
  const src = getCreator(db, sourceId)!;
  switch (field) {
    case "displayName":
      db.prepare("UPDATE creators SET display_name = ?, updated_at = ? WHERE id = ?").run(
        src.displayName,
        nowIso(),
        targetId,
      );
      break;
    case "type":
      db.prepare("UPDATE creators SET type = ?, updated_at = ? WHERE id = ?").run(
        src.type,
        nowIso(),
        targetId,
      );
      break;
    case "aliases":
      db.prepare("UPDATE creators SET aliases = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(src.aliases),
        nowIso(),
        targetId,
      );
      break;
    case "tags":
      db.prepare("UPDATE creators SET tags = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(src.tags),
        nowIso(),
        targetId,
      );
      break;
    case "note":
      db.prepare("UPDATE creators SET note = ?, updated_at = ? WHERE id = ?").run(
        src.note,
        nowIso(),
        targetId,
      );
      break;
    case "source":
      db.prepare("UPDATE creators SET source = ?, updated_at = ? WHERE id = ?").run(
        src.source,
        nowIso(),
        targetId,
      );
      break;
  }
}

/** 把败者机会的全部依赖（交付项/报价/沟通/动作/确认/提报条目）迁到胜者，快照 JSON 不改写。 */
function moveOppDependents(db: Db, loserId: string, winnerId: string): void {
  db.prepare("UPDATE deliverables SET opportunity_id = ?, updated_at = ? WHERE opportunity_id = ?").run(winnerId, nowIso(), loserId);
  db.prepare("UPDATE quote_revisions SET opportunity_id = ? WHERE opportunity_id = ?").run(winnerId, loserId);
  db.prepare("UPDATE interactions SET opportunity_id = ? WHERE opportunity_id = ?").run(winnerId, loserId);
  db.prepare("UPDATE next_actions SET opportunity_id = ?, updated_at = ? WHERE opportunity_id = ?").run(winnerId, nowIso(), loserId);
  db.prepare("UPDATE confirmations SET opportunity_id = ? WHERE opportunity_id = ?").run(winnerId, loserId);
  db.prepare("UPDATE submission_items SET opportunity_id = ?, updated_at = ? WHERE opportunity_id = ?").run(winnerId, nowIso(), loserId);
}

function findSameProjectPairs(
  db: Db,
  sourceId: string,
  targetId: string,
): { sourceOppId: string; targetOppId: string; projectId: string }[] {
  const rows = db
    .prepare(
      `SELECT s.id AS source_opp, t.id AS target_opp, s.project_id
       FROM opportunities s
       JOIN opportunities t ON t.project_id = s.project_id AND t.creator_id = ?
       WHERE s.creator_id = ?`,
    )
    .all(targetId, sourceId) as { source_opp: string; target_opp: string; project_id: string }[];
  return rows.map((r) => ({
    sourceOppId: r.source_opp,
    targetOppId: r.target_opp,
    projectId: r.project_id,
  }));
}

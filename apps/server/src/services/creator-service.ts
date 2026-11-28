/*
 * 达人主体服务（A-01/M-02/H-02/H-03）。
 * 主体与平台账号分离；昵称相同不自动合并；同平台稳定用户 ID 冲突报身份冲突；
 * 被引用记录默认归档，不级联删除历史。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { listAccounts, mapAccount, mapCreator, parseJson } from "../db/rows.js";
import type { CreatorDTO, PlatformAccountDTO, Platform, AssetStatus, CreatorType } from "../domain/types.js";

export interface NewAccountInput {
  platform: Platform;
  platformUserId?: string | null;
  profileUrl?: string | null;
  nickname: string;
  followers?: number | null;
  followersObservedAt?: string | null;
}

export interface CreateCreatorInput {
  displayName: string;
  type?: CreatorType | null;
  aliases?: string[];
  tags?: string[];
  note?: string | null;
  source?: string | null;
  assetStatus?: AssetStatus;
  accounts?: NewAccountInput[];
}

/** 检查同平台稳定 ID 是否已被其他主体占用；占用则抛身份冲突。 */
export function assertAccountIdentityFree(
  db: Db,
  platform: Platform,
  platformUserId: string | null | undefined,
  excludeCreatorId?: string,
): void {
  if (!platformUserId) return;
  const row = db
    .prepare("SELECT creator_id FROM platform_accounts WHERE platform = ? AND platform_user_id = ?")
    .get(platform, platformUserId) as { creator_id: string } | undefined;
  if (row && row.creator_id !== excludeCreatorId) {
    throw err.conflict(
      "该平台稳定用户 ID 已属于另一个达人主体，身份冲突，不得合并或覆盖",
      { platform, platformUserId, existingCreatorId: row.creator_id },
    );
  }
}

export function createCreator(db: Db, input: CreateCreatorInput): CreatorDTO {
  const displayName = (input.displayName ?? "").trim();
  if (!displayName) throw err.validation("达人显示名必填");

  const creatorId = newId("cr");
  const accounts = input.accounts ?? [];

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO creators (id, display_name, type, aliases, tags, note, source, asset_status, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      creatorId,
      displayName,
      input.type ?? null,
      JSON.stringify(input.aliases ?? []),
      JSON.stringify(input.tags ?? []),
      input.note ?? null,
      input.source ?? null,
      input.assetStatus ?? "library",
      nowIso(),
      nowIso(),
    );

    for (const acc of accounts) {
      assertAccountIdentityFree(db, acc.platform, acc.platformUserId, creatorId);
      const accountId = newId("ac");
      db.prepare(
        `INSERT INTO platform_accounts
          (id, creator_id, platform, platform_user_id, profile_url, nickname, followers, followers_observed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        accountId,
        creatorId,
        acc.platform,
        acc.platformUserId ?? null,
        acc.profileUrl ?? null,
        acc.nickname,
        acc.followers ?? null,
        acc.followersObservedAt ?? null,
        nowIso(),
        nowIso(),
      );
    }
  });
  tx();

  return getCreator(db, creatorId)!;
}

export function getCreator(db: Db, id: string): CreatorDTO | undefined {
  const row = db.prepare("SELECT * FROM creators WHERE id = ?").get(id) as
    | (CreatorRow & { accounts?: never })
    | undefined;
  if (!row) return undefined;
  return mapCreator(row, listAccounts(db, id));
}

type CreatorRow = import("../db/rows.js").CreatorRow;

export function listCreators(db: Db, opts: { includeArchived?: boolean } = {}): CreatorDTO[] {
  const sql = opts.includeArchived
    ? "SELECT * FROM creators ORDER BY rowid"
    : "SELECT * FROM creators WHERE archived = 0 ORDER BY rowid";
  const rows = db.prepare(sql).all() as CreatorRow[];
  return rows.map((r) => mapCreator(r, listAccounts(db, r.id)));
}

/** 新增平台账号（M3 资产编辑复用；身份冲突同样拦截）。 */
export function addAccount(db: Db, creatorId: string, input: NewAccountInput): PlatformAccountDTO {
  const creator = getCreator(db, creatorId);
  if (!creator) throw err.notFound("达人主体不存在", { creatorId });
  assertAccountIdentityFree(db, input.platform, input.platformUserId, creatorId);
  const accountId = newId("ac");
  db.prepare(
    `INSERT INTO platform_accounts
      (id, creator_id, platform, platform_user_id, profile_url, nickname, followers, followers_observed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    accountId,
    creatorId,
    input.platform,
    input.platformUserId ?? null,
    input.profileUrl ?? null,
    input.nickname,
    input.followers ?? null,
    input.followersObservedAt ?? null,
    nowIso(),
    nowIso(),
  );
  return {
    id: accountId,
    platform: input.platform,
    platformUserId: input.platformUserId ?? null,
    profileUrl: input.profileUrl ?? null,
    nickname: input.nickname,
    followers: input.followers ?? null,
    followersObservedAt: input.followersObservedAt ?? null,
  };
}

/** 归档达人（H-03）：不删除、不清历史；被引用时只归档。 */
export function archiveCreator(db: Db, creatorId: string): void {
  const creator = getCreator(db, creatorId);
  if (!creator) throw err.notFound("达人主体不存在", { creatorId });
  db.prepare("UPDATE creators SET archived = 1, updated_at = ? WHERE id = ?").run(nowIso(), creatorId);
}

export { parseJson };

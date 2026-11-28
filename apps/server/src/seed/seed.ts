/*
 * 一次性 seed：把 M1 fixture 的固定脱敏值加载进真实库。
 * - 与正式写入分离：只在 seed_meta 无 v1 标记时执行；可重复运行，不产生重复；
 * - fixture 仅作为固定值来源；纵向业务测试与正式路径不依赖 fixture；
 * - 金额由元换算为整数分；未知(null)原样保留。
 * 说明：本模块仅由 tsx（npm run seed）直接执行，不纳入 tsc 编译（见 tsconfig exclude）。
 */

import type { Db } from "../db/connection.js";
import { yuanToCents } from "../domain/money.js";
import { nowIso } from "../domain/ids.js";

export interface SeedResult {
  skipped: boolean;
  counts: Record<string, number>;
}

function alreadySeeded(db: Db): boolean {
  const row = db
    .prepare("SELECT value FROM seed_meta WHERE key = 'v1'")
    .get() as { value: string } | undefined;
  return Boolean(row);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export async function runSeed(db: Db): Promise<SeedResult> {
  if (alreadySeeded(db)) {
    return { skipped: true, counts: {} };
  }

  // 运行时动态读取 web fixture 固定值（类型导入运行时已擦除，无 @/ 运行时依赖）
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: Any = await import("../../../web/src/fixtures/index.ts");
  const fx: Any = mod.fixture;
  const organizations: Any[] = fx.organizations;
  const contacts: Any[] = fx.contacts;
  const creators: Any[] = fx.creators;
  const projects: Any[] = fx.projects;
  const opportunities: Any[] = fx.opportunities;
  const submissionBatches: Any[] = fx.submissionBatches;

  const counts: Record<string, number> = {
    organizations: 0,
    contacts: 0,
    creators: 0,
    projects: 0,
    opportunities: 0,
    batches: 0,
  };

  const tx = db.transaction(() => {
    // 机构
    const insOrg = db.prepare(
      "INSERT INTO organizations (id, name, type, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const o of organizations) {
      insOrg.run(o.id, o.name, o.type ?? null, o.note ?? null, nowIso(), nowIso());
      counts.organizations++;
    }

    // 联系人
    const insContact = db.prepare(
      `INSERT INTO contacts (id, name, role, wechat, phone, email, note, organization_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of contacts) {
      insContact.run(
        c.id,
        c.name,
        c.role ?? null,
        c.wechat ?? null,
        c.phone ?? null,
        c.email ?? null,
        c.note ?? null,
        c.organizationId ?? null,
        nowIso(),
        nowIso(),
      );
      counts.contacts++;
    }

    // 达人 + 账号 + 关系
    const insCreator = db.prepare(
      `INSERT INTO creators (id, display_name, type, aliases, tags, note, source, asset_status, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    );
    const insAccount = db.prepare(
      `INSERT INTO platform_accounts
        (id, creator_id, platform, platform_user_id, profile_url, nickname, followers, followers_observed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insRel = db.prepare(
      `INSERT INTO relationships (id, contact_id, organization_id, creator_id, role, channel, account_id, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const cr of creators) {
      insCreator.run(
        cr.id,
        cr.displayName,
        cr.type ?? null,
        JSON.stringify(cr.aliases ?? []),
        JSON.stringify(cr.tags ?? []),
        cr.note ?? null,
        cr.source ?? null,
        cr.assetStatus,
        nowIso(),
        nowIso(),
      );
      counts.creators++;
      for (const acc of cr.accounts) {
        insAccount.run(
          acc.id,
          cr.id,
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
      for (const contactId of cr.contactIds ?? []) {
        insRel.run(`rel_${cr.id}_${contactId}`, contactId, null, cr.id, "商务", null, null);
      }
      for (const orgId of cr.organizationIds ?? []) {
        insRel.run(`rel_${cr.id}_${orgId}`, null, orgId, cr.id, "归属", null, null);
      }
    }

    // 项目
    const insProject = db.prepare(
      `INSERT INTO projects
        (id, name, client, platforms, brief, total_budget_cents, per_creator_budget_min_cents,
         per_creator_budget_max_cents, target_creator_count, deadline, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of projects) {
      insProject.run(
        p.id,
        p.name,
        p.client ?? null,
        JSON.stringify(p.platforms ?? []),
        p.brief ?? null,
        yuanToCents(p.totalBudget ?? null),
        yuanToCents(p.perCreatorBudgetMin ?? null),
        yuanToCents(p.perCreatorBudgetMax ?? null),
        p.targetCreatorCount ?? null,
        p.deadline ?? null,
        p.status,
        nowIso(),
        nowIso(),
      );
      counts.projects++;
    }

    // 机会 + 交付项 + 报价 + 沟通 + 动作 + 确认
    const insOpp = db.prepare(
      `INSERT INTO opportunities
        (id, project_id, creator_id, primary_contact_id, communication_status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insDeliverable = db.prepare(
      `INSERT INTO deliverables
        (id, opportunity_id, account_id, content_type, quantity, intended_schedule, conditions, locked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    );
    const insQuote = db.prepare(
      `INSERT INTO quote_revisions
        (id, opportunity_id, revision_no, provider_name, provider_contact_id, pricing_mode,
         package_amount_cents, currency, tax_basis, valid_until, status, conditions, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?)`,
    );
    const insLine = db.prepare(
      `INSERT INTO quote_lines (id, quote_id, deliverable_id, quantity, unit_price_cents, line_amount_cents)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insScope = db.prepare("INSERT INTO quote_deliverables (quote_id, deliverable_id) VALUES (?, ?)");
    const insInteraction = db.prepare(
      `INSERT INTO interactions (id, creator_id, opportunity_id, contact_id, time, channel, summary, excerpt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insAction = db.prepare(
      `INSERT INTO next_actions (id, opportunity_id, text, due_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'todo', ?, ?)`,
    );
    const insConfirm = db.prepare(
      `INSERT INTO confirmations
        (id, opportunity_id, selected_quote_id, client_price_cents, client_basis, creator_basis,
         schedule, terms, status, snapshot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`,
    );
    const insConfirmScope = db.prepare(
      "INSERT INTO confirmation_deliverables (confirmation_id, deliverable_id) VALUES (?, ?)",
    );

    for (const op of opportunities) {
      insOpp.run(
        op.id,
        op.projectId,
        op.creatorId,
        op.primaryContactId ?? null,
        op.communicationStatus,
        op.note ?? null,
        nowIso(),
        nowIso(),
      );
      counts.opportunities++;
      for (const d of op.deliverables) {
        insDeliverable.run(
          d.id,
          op.id,
          d.accountId,
          d.contentType,
          d.quantity,
          d.intendedSchedule ?? null,
          d.conditions ?? null,
          nowIso(),
          nowIso(),
        );
      }
      for (const q of op.quotes) {
        insQuote.run(
          q.id,
          op.id,
          q.revisionNo,
          q.providerName,
          q.providerContactId ?? null,
          q.pricingMode,
          q.packageAmount != null ? yuanToCents(q.packageAmount) : null,
          q.taxBasis,
          q.validUntil ?? null,
          q.status,
          q.conditions ?? null,
          q.createdAt,
        );
        for (const line of q.lines ?? []) {
          insLine.run(
            `ql_${q.id}_${line.deliverableId}`,
            q.id,
            line.deliverableId,
            line.quantity,
            yuanToCents(line.unitPrice),
            yuanToCents(line.lineAmount),
          );
        }
        for (const did of q.deliverableIds) {
          insScope.run(q.id, did);
        }
      }
      for (const i of op.interactions ?? []) {
        insInteraction.run(
          i.id,
          op.creatorId,
          op.id,
          i.contactId ?? null,
          i.time,
          i.channel ?? null,
          i.summary,
          i.excerpt ?? null,
          nowIso(),
        );
      }
      if (op.nextAction) {
        insAction.run(
          op.nextAction.id,
          op.id,
          op.nextAction.text,
          op.nextAction.dueAt ?? null,
          op.nextAction.updatedAt ?? nowIso(),
          nowIso(),
        );
      }
      for (const cf of op.confirmations ?? []) {
        const creatorRow = creators.find((c: Any) => c.id === op.creatorId);
        const snapshot = {
          creatorDisplayName: creatorRow?.displayName ?? "",
          scope: cf.deliverableIds.map((did: string) => {
            const d = op.deliverables.find((x: Any) => x.id === did);
            return { deliverableId: did, contentType: d.contentType, quantity: d.quantity };
          }),
          selectedQuoteId: cf.selectedQuoteId,
          purchaseTotalCents: 0,
          clientPriceCents: yuanToCents(cf.clientPrice ?? null),
          taxBasis: "inclusive",
        };
        insConfirm.run(
          cf.id,
          op.id,
          cf.selectedQuoteId,
          yuanToCents(cf.clientPrice ?? null),
          cf.clientBasis ?? null,
          cf.creatorBasis ?? null,
          cf.schedule ?? null,
          cf.terms ?? null,
          JSON.stringify(snapshot),
          cf.createdAt,
        );
        for (const did of cf.deliverableIds) {
          insConfirmScope.run(cf.id, did);
        }
      }
    }

    // 提报批次 + 条目 + 逐项反馈（快照按锁定时刻直接固化）
    const insBatch = db.prepare(
      `INSERT INTO submission_batches (id, project_id, name, status, created_at, submitted_at, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    );
    const insItem = db.prepare(
      `INSERT INTO submission_items
        (id, batch_id, opportunity_id, client_price_cents, feedback, feedback_note, snapshot, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insItemScope = db.prepare(
      "INSERT INTO submission_item_deliverables (batch_id, item_id, deliverable_id) VALUES (?, ?, ?)",
    );
    const insFb = db.prepare(
      `INSERT INTO submission_item_feedback (id, item_id, deliverable_id, feedback, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const b of submissionBatches) {
      insBatch.run(b.id, b.projectId, b.name, b.status, b.createdAt, b.submittedAt ?? null);
      counts.batches++;
      for (const si of b.items) {
        // 锁定快照（B-02）：固定显示名/账号昵称/范围/对客值；客户名单导出据此取值，不能为 NULL
        const op = opportunities.find((o) => o.id === si.opportunityId);
        const creator = creators.find((c) => c.id === op?.creatorId);
        const scope = si.deliverableIds.map((did: string) => {
          const d = op?.deliverables.find((x: Any) => x.id === did);
          return { deliverableId: did, contentType: d?.contentType ?? "other", quantity: d?.quantity ?? 0 };
        });
        const accountNicknames: string[] = [];
        for (const did of si.deliverableIds) {
          const d = op?.deliverables.find((x: Any) => x.id === did);
          const acc = creator?.accounts.find((a: Any) => a.id === d?.accountId);
          if (acc && !accountNicknames.includes(acc.nickname)) accountNicknames.push(acc.nickname);
        }
        const itemSnapshot = {
          creatorDisplayName: creator?.displayName ?? "",
          accountNicknames,
          scope,
          clientPriceCents: yuanToCents(si.clientPrice ?? null),
        };
        insItem.run(
          si.id,
          b.id,
          si.opportunityId,
          yuanToCents(si.clientPrice ?? null),
          si.feedback,
          si.feedbackNote ?? null,
          JSON.stringify(itemSnapshot),
          nowIso(),
          nowIso(),
        );
        for (const did of si.deliverableIds) {
          insItemScope.run(b.id, si.id, did);
        }
        const perFb: Record<string, Any> = si.deliverableFeedback ?? {};
        for (const [did, fb] of Object.entries(perFb)) {
          insFb.run(`fb_${si.id}_${did}`, si.id, did, fb.feedback, fb.note ?? null, nowIso());
        }
      }
    }

    db.prepare("INSERT INTO seed_meta (key, value, applied_at) VALUES ('v1', 'done', ?)").run(nowIso());
  });
  tx();

  return { skipped: false, counts };
}

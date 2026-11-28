/*
 * T-03 联系人和机构关系（A-01/M-03/H-03）：
 * - 一个商务联系人代理多个达人（只建关系，不合并主体）；
 * - 同一达人可有本人/经纪/商务多个联系渠道；
 * - 关系变更：旧关系置失效但行保留，不删除历史沟通对象。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import { createCreator } from "../src/services/creator-service.js";
import {
  createContact,
  createOrganization,
  linkRelationship,
  deactivateRelationship,
  listRelationshipsByCreator,
  getCreatorDetail,
  promoteToLibrary,
} from "../src/services/contact-service.js";

describe("联系人 / 机构 / 关系", () => {
  it("一个商务代理 3 个达人：仅建立关系，主体数不合并", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const c1 = createCreator(db, { displayName: "林小夏" });
      const c2 = createCreator(db, { displayName: "山野的风" });
      const c3 = createCreator(db, { displayName: "橘子海" });
      const wang = createContact(db, { name: "王姐", role: "商务", wechat: "wangjie_demo" });

      linkRelationship(db, { creatorId: c1.id, contactId: wang.id, role: "商务" });
      linkRelationship(db, { creatorId: c2.id, contactId: wang.id, role: "商务" });
      linkRelationship(db, { creatorId: c3.id, contactId: wang.id, role: "商务" });

      const all = db.prepare("SELECT id FROM creators").all();
      expect(all.length).toBe(3); // 三个主体各自存在，未被合并

      for (const c of [c1, c2, c3]) {
        const rels = listRelationshipsByCreator(db, c.id, { activeOnly: true });
        expect(rels).toHaveLength(1);
        expect(rels[0].contactId).toBe(wang.id);
      }
    } finally {
      cleanup();
    }
  });

  it("同一达人可有本人 + 经纪 + 商务多个联系渠道", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const cr = createCreator(db, { displayName: "林小夏" });
      const self = createContact(db, { name: "林小夏", role: "本人", wechat: "self_demo" });
      const agent = createContact(db, { name: "小陈", role: "经纪", wechat: "agent_demo" });
      const biz = createContact(db, { name: "王姐", role: "商务", wechat: "biz_demo" });

      linkRelationship(db, { creatorId: cr.id, contactId: self.id, role: "本人" });
      linkRelationship(db, { creatorId: cr.id, contactId: agent.id, role: "经纪" });
      linkRelationship(db, { creatorId: cr.id, contactId: biz.id, role: "商务" });

      const rels = listRelationshipsByCreator(db, cr.id, { activeOnly: true });
      expect(rels).toHaveLength(3);
      const roles = new Set(rels.map((r) => r.role));
      expect(roles).toEqual(new Set(["本人", "商务", "经纪"]));
    } finally {
      cleanup();
    }
  });

  it("关系换商务：旧关系置失效并保留行，新关系生效，历史不丢", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const cr = createCreator(db, { displayName: "某达人" });
      const oldBiz = createContact(db, { name: "旧商务", role: "商务" });
      const newBiz = createContact(db, { name: "新商务", role: "商务" });

      const oldRel = linkRelationship(db, {
        creatorId: cr.id,
        contactId: oldBiz.id,
        role: "商务",
      });
      deactivateRelationship(db, oldRel.id);
      const newRel = linkRelationship(db, {
        creatorId: cr.id,
        contactId: newBiz.id,
        role: "商务",
      });

      const all = listRelationshipsByCreator(db, cr.id);
      expect(all).toHaveLength(2); // 两行都在
      const inactive = all.find((r) => r.id === oldRel.id)!;
      const active = all.find((r) => r.id === newRel.id)!;
      expect(inactive.active).toBe(false);
      expect(active.active).toBe(true);

      // 详情能同时看到失效旧关系与有效新关系
      const detail = getCreatorDetail(db, cr.id)!;
      expect(detail.contacts).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  it("机构可关联达人；临时达人提升入库仅改 asset_status，ID 与历史不变", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const cr = createCreator(db, { displayName: "外部达人", assetStatus: "temporary" });
      const org = createOrganization(db, { name: "星灿传媒", type: "MCN" });
      linkRelationship(db, { creatorId: cr.id, organizationId: org.id, role: "归属" });

      const before = getCreatorDetail(db, cr.id)!;
      expect(before.assetStatus).toBe("temporary");
      expect(before.contacts.some((c) => c.organization?.id === org.id)).toBe(true);

      const promoted = promoteToLibrary(db, cr.id);
      expect(promoted.assetStatus).toBe("library");
      expect(promoted.id).toBe(cr.id); // ID 不变

      const after = getCreatorDetail(db, cr.id)!;
      expect(after.assetStatus).toBe("library");
      expect(after.contacts.some((c) => c.organization?.id === org.id)).toBe(true); // 关系保留
    } finally {
      cleanup();
    }
  });
});

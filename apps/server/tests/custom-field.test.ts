/*
 * T-08 自定义字段（I-03）：
 * - 六类型可建、可改名、可停用（停用不删值）；
 * - 未知列可落成自定义字段；改类型遇不兼容旧值拒绝，不损坏旧值。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import {
  createDefinition,
  listDefinitions,
  renameDefinition,
  deactivateDefinition,
  changeDefinitionType,
  setFieldValue,
  listFieldValues,
} from "../src/services/custom-field-service.js";

describe("T-08 自定义字段", () => {
  it("六类型均可创建并写入读回（creator 对象）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const defs = [
        createDefinition(db, { entityType: "creator", displayName: "备注文本", fieldType: "text" }),
        createDefinition(db, { entityType: "creator", displayName: "评分", fieldType: "number" }),
        createDefinition(db, { entityType: "creator", displayName: "签约日", fieldType: "date" }),
        createDefinition(db, { entityType: "creator", displayName: "等级", fieldType: "single_select", options: ["S", "A", "B"] }),
        createDefinition(db, { entityType: "creator", displayName: "标签组", fieldType: "multi_select", options: ["美妆", "美食"] }),
        createDefinition(db, { entityType: "creator", displayName: "已签约", fieldType: "boolean" }),
      ];
      expect(defs).toHaveLength(6);

      const entityId = "cr_demo";
      setFieldValue(db, { fieldId: defs[0].id, entityId, value: "擅长旅行" });
      setFieldValue(db, { fieldId: defs[1].id, entityId, value: 9.5 });
      setFieldValue(db, { fieldId: defs[2].id, entityId, value: "2026-05-01" });
      setFieldValue(db, { fieldId: defs[3].id, entityId, value: "A" });
      setFieldValue(db, { fieldId: defs[4].id, entityId, value: ["美妆", "美食"] });
      setFieldValue(db, { fieldId: defs[5].id, entityId, value: true });

      const vals = listFieldValues(db, "creator", entityId);
      const byName = Object.fromEntries(vals.map((v) => [v.displayName, v.value]));
      expect(byName["备注文本"]).toBe("擅长旅行");
      expect(byName["评分"]).toBe(9.5);
      expect(byName["签约日"]).toBe("2026-05-01");
      expect(byName["等级"]).toBe("A");
      expect(byName["标签组"]).toEqual(["美妆", "美食"]);
      expect(byName["已签约"]).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("改名后旧值仍在，显示名更新", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const def = createDefinition(db, { entityType: "creator", displayName: "旧名", fieldType: "text" });
      setFieldValue(db, { fieldId: def.id, entityId: "e1", value: "保留的内容" });
      const renamed = renameDefinition(db, def.id, "新名");
      expect(renamed.displayName).toBe("新名");
      const vals = listFieldValues(db, "creator", "e1");
      expect(vals[0].displayName).toBe("新名");
      expect(vals[0].value).toBe("保留的内容");
    } finally {
      cleanup();
    }
  });

  it("停用不删值；停用后禁止写入新值", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const def = createDefinition(db, { entityType: "account", displayName: "历史字段", fieldType: "text" });
      setFieldValue(db, { fieldId: def.id, entityId: "ac1", value: "历史内容" });
      deactivateDefinition(db, def.id);

      const vals = listFieldValues(db, "account", "ac1");
      expect(vals).toHaveLength(1); // 旧值保留
      expect(vals[0].value).toBe("历史内容");
      expect(() => setFieldValue(db, { fieldId: def.id, entityId: "ac1", value: "新内容" })).toThrow();

      const active = listDefinitions(db, "account").filter((d) => d.active);
      expect(active).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it("改类型遇不兼容旧值整笔拒绝，旧值原样保留", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const def = createDefinition(db, { entityType: "creator", displayName: "自由备注", fieldType: "text" });
      setFieldValue(db, { fieldId: def.id, entityId: "e9", value: "无法变成数字的一段话" });
      expect(() => changeDefinitionType(db, def.id, "number")).toThrow(/损坏|兼容|类型/);
      // 旧值未被清空
      const row = db
        .prepare("SELECT value_text FROM custom_field_values WHERE field_id = ? AND entity_id = ?")
        .get(def.id, "e9") as { value_text: string };
      expect(row.value_text).toBe("无法变成数字的一段话");
      const after = listDefinitions(db, "creator").find((d) => d.id === def.id)!;
      expect(after.fieldType).toBe("text"); // 类型未变
    } finally {
      cleanup();
    }
  });

  it("仅限 creator/account/opportunity 三类对象", () => {
    const { db, cleanup } = freshTestDb();
    try {
      expect(() =>
        createDefinition(db, { entityType: "project" as never, displayName: "x", fieldType: "text" }),
      ).toThrow();
    } finally {
      cleanup();
    }
  });
});

/*
 * 自定义字段服务（I-03/T-08，M3 W1 所有）。
 * - 限达人主体 creator / 账号 account / 机会 opportunity 三类对象；
 * - 类型：text / number / date / single_select / multi_select / boolean；
 * - 字段定义可增、改显示名、停用（停用不删值，旧值保留在 custom_field_values）；
 * - 已使用字段改类型需迁移检查，不兼容旧值时拒绝，不直接损坏旧值；
 * - 不做公式、关联对象、脚本或通用表设计器。
 * 存储走 002 迁移表 custom_field_definitions / custom_field_values。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { parseJson } from "../db/rows.js";

export type CustomFieldEntity = "creator" | "account" | "opportunity";
export type CustomFieldType =
  | "text"
  | "number"
  | "date"
  | "single_select"
  | "multi_select"
  | "boolean";

export const CUSTOM_FIELD_ENTITIES: CustomFieldEntity[] = [
  "creator",
  "account",
  "opportunity",
];
export const CUSTOM_FIELD_TYPES: CustomFieldType[] = [
  "text",
  "number",
  "date",
  "single_select",
  "multi_select",
  "boolean",
];

export interface CustomFieldDefinitionDTO {
  id: string;
  entityType: CustomFieldEntity;
  displayName: string;
  fieldType: CustomFieldType;
  options: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomFieldValueDTO {
  fieldId: string;
  entityId: string;
  fieldType: CustomFieldType;
  displayName: string;
  /** 归一化后的值：text→string；number→number；date→YYYY-MM-DD；boolean→boolean；select→string|string[] */
  value: unknown;
}

interface DefinitionRow {
  id: string;
  entity_type: CustomFieldEntity;
  display_name: string;
  field_type: CustomFieldType;
  options: string;
  active: number;
  created_at: string;
  updated_at: string;
}

interface ValueRow {
  id: string;
  field_id: string;
  entity_id: string;
  value_text: string | null;
  value_number: number | null;
  value_date: string | null;
  value_boolean: number | null;
  value_json: string | null;
  updated_at: string;
}

function mapDefinition(r: DefinitionRow): CustomFieldDefinitionDTO {
  return {
    id: r.id,
    entityType: r.entity_type,
    displayName: r.display_name,
    fieldType: r.field_type,
    options: parseJson<string[]>(r.options) ?? [],
    active: r.active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/* ---------- 类型工具 ---------- */

/** 宽松解析日期：YYYY-MM-DD / YYYY/MM/DD / Excel 样式 2026.9.15 / 中文 2026年9月15日；失败返回 null。 */
export function parseFlexibleDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  if (!s) return null;
  // 纯数字可能是 Excel 序列日期（1900 起），这里不做序列换算，交给导入解析器；此处只认日历文本
  const m = s.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/);
  if (m) {
    const y = m[1];
    const mo = m[2].padStart(2, "0");
    const d = m[3].padStart(2, "0");
    const normalized = `${y}-${mo}-${d}`;
    const parsed = new Date(`${normalized}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === normalized
      ? normalized
      : null;
  }
  const dt = new Date(s);
  const isoDate = /^(\d{4}-\d{2}-\d{2})(?:T|\s)/.exec(s);
  if (isoDate && parseFlexibleDate(isoDate[1]) === null) return null;
  if (!Number.isNaN(dt.getTime()) && /\d{4}/.test(s)) return dt.toISOString().slice(0, 10);
  return null;
}

function normalizeValue(fieldType: CustomFieldType, value: unknown, options: string[]): unknown {
  switch (fieldType) {
    case "text":
      return value === null || value === undefined ? "" : String(value);
    case "number": {
      if (value === null || value === undefined || value === "") return null;
      const n = typeof value === "number" ? value : Number(String(value).replace(/[,，\s]/g, ""));
      if (!Number.isFinite(n)) throw err.validation("自定义数字字段必须是有限数字", { value });
      return n;
    }
    case "date": {
      const d = parseFlexibleDate(value);
      if (value !== null && value !== undefined && value !== "" && !d) {
        throw err.validation("自定义日期字段无法解析，已保留原值请人工修正", { value });
      }
      return d;
    }
    case "single_select": {
      if (value === null || value === undefined || value === "") return null;
      const v = String(value);
      if (options.length && !options.includes(v)) {
        throw err.validation("单选值不在选项内", { value: v, options });
      }
      return v;
    }
    case "multi_select": {
      const arr = Array.isArray(value) ? value : value === null || value === undefined || value === "" ? [] : [value];
      const cleaned = arr.map((x) => String(x));
      for (const v of cleaned) {
        if (options.length && !options.includes(v)) {
          throw err.validation("多选值存在选项外内容", { value: v, options });
        }
      }
      return cleaned;
    }
    case "boolean": {
      if (value === null || value === undefined || value === "") return null;
      if (typeof value === "boolean") return value;
      const s = String(value).trim().toLowerCase();
      if (["true", "1", "是", "y", "yes"].includes(s)) return true;
      if (["false", "0", "否", "n", "no"].includes(s)) return false;
      throw err.validation("布尔字段只能是 是/否 或 true/false", { value });
    }
  }
}

/* ---------- 定义 CRUD ---------- */

export function listDefinitions(db: Db, entityType?: CustomFieldEntity): CustomFieldDefinitionDTO[] {
  const rows = entityType
    ? (db
        .prepare("SELECT * FROM custom_field_definitions WHERE entity_type = ? ORDER BY rowid")
        .all(entityType) as DefinitionRow[])
    : (db.prepare("SELECT * FROM custom_field_definitions ORDER BY rowid").all() as DefinitionRow[]);
  return rows.map(mapDefinition);
}

export function getDefinition(db: Db, id: string): CustomFieldDefinitionDTO | undefined {
  const row = db.prepare("SELECT * FROM custom_field_definitions WHERE id = ?").get(id) as
    | DefinitionRow
    | undefined;
  return row ? mapDefinition(row) : undefined;
}

export interface CreateDefinitionInput {
  entityType: CustomFieldEntity;
  displayName: string;
  fieldType: CustomFieldType;
  options?: string[];
}

export function createDefinition(db: Db, input: CreateDefinitionInput): CustomFieldDefinitionDTO {
  if (!CUSTOM_FIELD_ENTITIES.includes(input.entityType)) {
    throw err.validation("自定义字段对象类型仅限 creator/account/opportunity", {
      entityType: input.entityType,
    });
  }
  if (!CUSTOM_FIELD_TYPES.includes(input.fieldType)) {
    throw err.validation("自定义字段类型非法", { fieldType: input.fieldType });
  }
  const displayName = (input.displayName ?? "").trim();
  if (!displayName) throw err.validation("字段显示名必填");
  const dup = db
    .prepare("SELECT id FROM custom_field_definitions WHERE entity_type = ? AND display_name = ?")
    .get(input.entityType, displayName) as { id: string } | undefined;
  if (dup) throw err.conflict("同一对象下字段显示名已存在", { entityType: input.entityType, displayName });

  const id = newId("cf");
  db.prepare(
    `INSERT INTO custom_field_definitions (id, entity_type, display_name, field_type, options, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(
    id,
    input.entityType,
    displayName,
    input.fieldType,
    JSON.stringify(input.options ?? []),
    nowIso(),
    nowIso(),
  );
  return getDefinition(db, id)!;
}

export function renameDefinition(
  db: Db,
  id: string,
  displayName: string,
): CustomFieldDefinitionDTO {
  const existing = getDefinition(db, id);
  if (!existing) throw err.notFound("自定义字段不存在", { fieldId: id });
  const name = (displayName ?? "").trim();
  if (!name) throw err.validation("字段显示名不能为空");
  const dup = db
    .prepare(
      "SELECT id FROM custom_field_definitions WHERE entity_type = ? AND display_name = ? AND id <> ?",
    )
    .get(existing.entityType, name, id) as { id: string } | undefined;
  if (dup) throw err.conflict("同一对象下字段显示名已存在", { displayName: name });
  db.prepare(
    "UPDATE custom_field_definitions SET display_name = ?, updated_at = ? WHERE id = ?",
  ).run(name, nowIso(), id);
  return getDefinition(db, id)!;
}

/** 停用：active=0，custom_field_values 旧值原样保留（T-08）。 */
export function deactivateDefinition(db: Db, id: string): CustomFieldDefinitionDTO {
  const existing = getDefinition(db, id);
  if (!existing) throw err.notFound("自定义字段不存在", { fieldId: id });
  db.prepare("UPDATE custom_field_definitions SET active = 0, updated_at = ? WHERE id = ?").run(
    nowIso(),
    id,
  );
  return getDefinition(db, id)!;
}

/**
 * 改类型迁移检查：已有值无法转换到新类型时整笔拒绝，不损坏旧值；
 * 可转换时把旧值归一化写入对应列。
 */
export function changeDefinitionType(
  db: Db,
  id: string,
  fieldType: CustomFieldType,
  options?: string[],
): CustomFieldDefinitionDTO {
  const existing = getDefinition(db, id);
  if (!existing) throw err.notFound("自定义字段不存在", { fieldId: id });
  if (!CUSTOM_FIELD_TYPES.includes(fieldType)) {
    throw err.validation("自定义字段类型非法", { fieldType });
  }
  if (fieldType === existing.fieldType) return existing;

  const values = db
    .prepare("SELECT * FROM custom_field_values WHERE field_id = ?")
    .all(id) as ValueRow[];
  const incompatible: string[] = [];
  for (const v of values) {
    const oldRaw = readStoredValue(existing.fieldType, v);
    if (oldRaw === null || oldRaw === "") continue;
    try {
      normalizeValue(fieldType, oldRaw, options ?? existing.options);
    } catch {
      incompatible.push(v.entity_id);
    }
  }
  if (incompatible.length > 0) {
    throw err.validation(
      `改类型会损坏 ${incompatible.length} 条旧值，请先清理或保留原类型`,
      { fieldId: id, fromType: existing.fieldType, toType: fieldType, incompatible },
    );
  }

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE custom_field_definitions SET field_type = ?, options = ?, updated_at = ? WHERE id = ?`,
    ).run(fieldType, JSON.stringify(options ?? existing.options), nowIso(), id);
    // 清空旧列，按新类型重写可转换值
    for (const v of values) {
      const oldRaw = readStoredValue(existing.fieldType, v);
      const normalized = normalizeValue(fieldType, oldRaw, options ?? existing.options);
      writeValueColumns(db, v.id, fieldType, normalized);
    }
  });
  tx();
  return getDefinition(db, id)!;
}

function readStoredValue(fieldType: CustomFieldType, v: ValueRow): unknown {
  switch (fieldType) {
    case "number":
      return v.value_number;
    case "date":
      return v.value_date;
    case "boolean":
      return v.value_boolean === null ? null : v.value_boolean === 1;
    case "multi_select":
      return parseJson<string[]>(v.value_json) ?? [];
    default:
      return v.value_text;
  }
}

function writeValueColumns(
  db: Db,
  valueRowId: string,
  fieldType: CustomFieldType,
  normalized: unknown,
): void {
  db.prepare(
    `UPDATE custom_field_values
       SET value_text = NULL, value_number = NULL, value_date = NULL, value_boolean = NULL, value_json = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(nowIso(), valueRowId);
  const set = db.prepare(
    `UPDATE custom_field_values SET
       value_text = ?, value_number = ?, value_date = ?, value_boolean = ?, value_json = ?, updated_at = ?
     WHERE id = ?`,
  );
  if (fieldType === "number") {
    set.run(null, (normalized as number) ?? null, null, null, null, nowIso(), valueRowId);
  } else if (fieldType === "date") {
    set.run(null, null, (normalized as string) ?? null, null, null, nowIso(), valueRowId);
  } else if (fieldType === "boolean") {
    set.run(null, null, null, normalized === null ? null : normalized ? 1 : 0, null, nowIso(), valueRowId);
  } else if (fieldType === "multi_select") {
    set.run(null, null, null, null, JSON.stringify(normalized ?? []), nowIso(), valueRowId);
  } else {
    set.run(normalized === null ? null : String(normalized), null, null, null, null, nowIso(), valueRowId);
  }
}

/* ---------- 值读写 ---------- */

export interface SetFieldValueInput {
  fieldId: string;
  entityId: string;
  value: unknown;
}

export function setFieldValue(db: Db, input: SetFieldValueInput): CustomFieldValueDTO {
  const def = getDefinition(db, input.fieldId);
  if (!def) throw err.notFound("自定义字段不存在", { fieldId: input.fieldId });
  if (!def.active) throw err.state("字段已停用，不能写入新值（旧值保留）", { fieldId: input.fieldId });
  const normalized = normalizeValue(def.fieldType, input.value, def.options);

  const existing = db
    .prepare("SELECT id FROM custom_field_values WHERE field_id = ? AND entity_id = ?")
    .get(input.fieldId, input.entityId) as { id: string } | undefined;

  const tx = db.transaction(() => {
    if (existing) {
      writeValueColumns(db, existing.id, def.fieldType, normalized);
    } else {
      const id = newId("cfv");
      const textLike = def.fieldType === "text" || def.fieldType === "single_select";
      db.prepare(
        `INSERT INTO custom_field_values (id, field_id, entity_id, value_text, value_number, value_date, value_boolean, value_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.fieldId,
        input.entityId,
        textLike ? (normalized === null ? null : String(normalized)) : null,
        def.fieldType === "number" ? (normalized as number) ?? null : null,
        def.fieldType === "date" ? (normalized as string) ?? null : null,
        def.fieldType === "boolean" ? (normalized === null ? null : normalized ? 1 : 0) : null,
        def.fieldType === "multi_select" ? JSON.stringify(normalized ?? []) : null,
        nowIso(),
      );
    }
  });
  tx();
  return getFieldValue(db, input.fieldId, input.entityId)!;
}

export function getFieldValue(
  db: Db,
  fieldId: string,
  entityId: string,
): CustomFieldValueDTO | undefined {
  const def = getDefinition(db, fieldId);
  if (!def) return undefined;
  const row = db
    .prepare("SELECT * FROM custom_field_values WHERE field_id = ? AND entity_id = ?")
    .get(fieldId, entityId) as ValueRow | undefined;
  if (!row) return undefined;
  return {
    fieldId,
    entityId,
    fieldType: def.fieldType,
    displayName: def.displayName,
    value: readStoredValue(def.fieldType, row),
  };
}

export function listFieldValues(db: Db, entityType: CustomFieldEntity, entityId: string): CustomFieldValueDTO[] {
  const rows = db
    .prepare(
      `SELECT v.*, d.field_type, d.display_name, d.entity_type
       FROM custom_field_values v
       JOIN custom_field_definitions d ON d.id = v.field_id
       WHERE d.entity_type = ? AND v.entity_id = ?
       ORDER BY d.rowid`,
    )
    .all(entityType, entityId) as (ValueRow & { field_type: CustomFieldType; display_name: string })[];
  return rows.map((r) => ({
    fieldId: r.field_id,
    entityId: r.entity_id,
    fieldType: r.field_type,
    displayName: r.display_name,
    value: readStoredValue(r.field_type, r),
  }));
}

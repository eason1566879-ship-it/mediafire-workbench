/*
 * W1（M3 达人资产 / 去重合并）专用路由。
 * 本文件仅由 M3 所有者写入；其它 Agent 只读，禁止修改。
 * 所有写操作必须经服务层（import/merge/contact/org/relationship/custom-field），禁止直接写库。
 * 路径约定（仅本文件可注册，不得与 w2/w3 冲突）：
 *   POST /creators/:id/merge/preview, POST /creators/:id/merge
 *   GET/POST /contacts, PUT/DELETE /contacts/:id
 *   GET/POST /organizations, PUT/DELETE /organizations/:id
 *   POST /relationships, DELETE /relationships/:id
 *   GET/POST /custom-fields, PUT /custom-fields/:id
 *   PUT /creators/:id, POST /creators/:id/accounts, POST /creators/:id/promote, GET /creators/:id/detail
 */
import { Router } from "express";
import { getFormalDb } from "../../db/runtime.js";
import {
  createContact,
  listContacts,
  updateContact,
  deleteContact,
  createOrganization,
  listOrganizations,
  updateOrganization,
  deleteOrganization,
  linkRelationship,
  deactivateRelationship,
  getCreatorDetail,
  promoteToLibrary,
  updateCreatorProfile,
} from "../../services/contact-service.js";
import { addAccount } from "../../services/creator-service.js";
import {
  listDefinitions,
  createDefinition,
  renameDefinition,
  deactivateDefinition,
  changeDefinitionType,
  type CustomFieldEntity,
} from "../../services/custom-field-service.js";
import { previewMerge, mergeCreators, type CreateBackupFn } from "../../services/merge-service.js";
import { createBackup as backupCore } from "../../services/backup-service.js";
import { AppError } from "../../domain/errors.js";

/**
 * 合并前置自动备份（M6 已就绪）：把 M6 createBackup 适配为合并服务期望的
 * {path, manifest} 形态；备份失败会在合并事务外抛错，从而中止且不写正式数据。
 */
const createBackupForMerge: CreateBackupFn = (db, input) => {
  const manifest = backupCore(db, { destinationPath: input.destinationPath, reason: "pre-merge" });
  return { path: manifest.path, manifest };
};


export function createW1Router(): Router {
  const router = Router();
  const db = () => getFormalDb();


  /* ---------- 联系人 ---------- */
  router.get("/contacts", (_req, res) => res.json(listContacts(db())));
  router.post("/contacts", (req, res, next) => {
    try {
      res.status(201).json(createContact(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.put("/contacts/:id", (req, res, next) => {
    try {
      res.json(updateContact(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.delete("/contacts/:id", (req, res, next) => {
    try {
      deleteContact(db(), req.params.id);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 机构 ---------- */
  router.get("/organizations", (_req, res) => res.json(listOrganizations(db())));
  router.post("/organizations", (req, res, next) => {
    try {
      res.status(201).json(createOrganization(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.put("/organizations/:id", (req, res, next) => {
    try {
      res.json(updateOrganization(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.delete("/organizations/:id", (req, res, next) => {
    try {
      deleteOrganization(db(), req.params.id);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 关系 ---------- */
  router.post("/relationships", (req, res, next) => {
    try {
      res.status(201).json(linkRelationship(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.delete("/relationships/:id", (req, res, next) => {
    try {
      res.json(deactivateRelationship(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 达人详情 / 资料 / 提升入库 / 账号 ---------- */
  router.get("/creators/:id/detail", (req, res, next) => {
    try {
      const detail = getCreatorDetail(db(), req.params.id);
      if (!detail) throw new AppError("NOT_FOUND", "达人不存在");
      res.json(detail);
    } catch (e) {
      next(e);
    }
  });
  router.put("/creators/:id", (req, res, next) => {
    try {
      res.json(updateCreatorProfile(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.post("/creators/:id/promote", (req, res, next) => {
    try {
      res.json(promoteToLibrary(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/creators/:id/accounts", (req, res, next) => {
    try {
      res.status(201).json(addAccount(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 自定义字段 ---------- */
  router.get("/custom-fields", (req, res) => {
    res.json(
      listDefinitions(db(), req.query.entityType as CustomFieldEntity | undefined),
    );
  });
  router.post("/custom-fields", (req, res, next) => {
    try {
      res.status(201).json(createDefinition(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.put("/custom-fields/:id", (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (body.active === false) {
        res.json(deactivateDefinition(db(), req.params.id));
        return;
      }
      if (body.fieldType) {
        res.json(changeDefinitionType(db(), req.params.id, body.fieldType, body.options));
        return;
      }
      res.json(renameDefinition(db(), req.params.id, body.displayName));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 人工合并（M6 备份已就绪：注入 createBackup，合并前自动备份） ---------- */
  router.post("/creators/:id/merge/preview", (req, res, next) => {
    try {
      res.json(
        previewMerge(db(), {
          targetCreatorId: req.params.id,
          sourceCreatorId: req.body?.sourceCreatorId,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  router.post("/creators/:id/merge", (req, res, next) => {
    try {
      // M6 备份已就绪：注入 createBackup；合并前自动备份，备份失败则中止、不写正式数据
      const result = mergeCreators(db(), {
        targetCreatorId: req.params.id,
        sourceCreatorId: req.body?.sourceCreatorId,
        conflictChoices: req.body?.conflictChoices ?? [],
        idempotencyKey: req.body?.idempotencyKey,
        createBackup: createBackupForMerge,
      });
      res.json(result);
    } catch (e) {
      next(e);
    }
  });


  return router;
}

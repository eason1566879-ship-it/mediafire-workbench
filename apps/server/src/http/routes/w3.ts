/*
 * W3（M5 报价 / 提报 / 确认 / 导出）专用路由。
 * 本文件仅由 M5 所有者写入；其它 Agent 只读，禁止修改。
 * 所有写操作必须经服务层（quote-lifecycle/batch-clone/export 及既有 quote/submission/confirmation），禁止直接写库。
 * 路径约定（仅本文件可注册，不得与 w1/w2/w6 冲突）：
 *   GET  /projects/:projectId/batches
 *   POST /quotes/:quoteId/status            撤回 / 标记过期
 *   POST /batches/:batchId/clone             旧批复制新草稿
 *   POST /exports/preview                   导出前预览列与行数
 *   POST /exports/client-list                客户提报名单（xlsx/csv）
 *   POST /exports/final-list                 最终合作名单 / 内部交接版（xlsx/csv）
 */
import { Router } from "express";
import { getFormalDb } from "../../db/runtime.js";
import { setQuoteStatus } from "../../services/quote-lifecycle-service.js";
import { cloneDraftBatch, listBatchesByProject } from "../../services/batch-clone-service.js";
import { previewExport, buildExport } from "../../services/export-service.js";
import { validateConfirmationReady } from "../../services/confirmation-guard.js";

export function createW3Router(): Router {
  const router = Router();
  const db = () => getFormalDb();

  /* ---------- 批次列表（只读） ---------- */
  router.get("/projects/:projectId/batches", (req, res, next) => {
    try {
      res.json(listBatchesByProject(db(), req.params.projectId));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 报价生命周期：撤回 / 标记过期 ---------- */
  router.post("/quotes/:quoteId/status", (req, res, next) => {
    try {
      res.json(setQuoteStatus(db(), req.params.quoteId, { status: req.body?.status }));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 旧批复制新草稿（不改写已锁定/已提报旧批） ---------- */
  router.post("/batches/:batchId/clone", (req, res, next) => {
    try {
      res.status(201).json(cloneDraftBatch(db(), req.params.batchId, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 正式确认前预检（缺账号/税口径/双方依据拒绝；只读） ---------- */
  router.post("/confirmations/validate", (req, res, next) => {
    try {
      res.json(validateConfirmationReady(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 导出预览（列 + 行数，不生成文件） ---------- */
  router.post("/exports/preview", (req, res, next) => {
    try {
      res.json(previewExport(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 客户提报名单（字段白名单，无联系方式/采购价/内部备注） ---------- */
  router.post("/exports/client-list", async (req, res, next) => {
    try {
      const result = await buildExport(db(), { kind: "client", ...(req.body ?? {}) });
      res.setHeader("Content-Type", result.contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      );
      res.send(result.buffer);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 最终合作名单（客户版）/ 内部交接版（显式含采购价、联系方式） ---------- */
  router.post("/exports/final-list", async (req, res, next) => {
    try {
      const result = await buildExport(db(), { kind: "final", ...(req.body ?? {}) });
      res.setHeader("Content-Type", result.contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      );
      res.send(result.buffer);
    } catch (e) {
      next(e);
    }
  });

  return router;
}

/*
 * HTTP 路由（M2 纵向 API）。
 * 边界约定：请求金额用“元”，服务内部用“整数分”；响应回传服务 DTO（分）。
 * 所有写操作必须经服务层，禁止路由直接写库。
 */

import { Router } from "express";
import { getFormalDb } from "../db/runtime.js";
import { createCreator, getCreator, listCreators } from "../services/creator-service.js";
import {
  createProject,
  getProject,
  listProjects,
  setProjectStatus,
} from "../services/project-service.js";
import {
  addToProject,
  getOpportunity,
  listOpportunities,
  setCommunicationStatus,
  addDeliverable,
} from "../services/opportunity-service.js";
import { saveRevision, listQuotes, getQuote } from "../services/quote-service.js";
import { recordInteraction, listInteractionsByOpportunity } from "../services/interaction-service.js";
import {
  setNextAction,
  completeAction,
  cancelAction,
  listActions,
} from "../services/action-service.js";
import {
  createDraftBatch,
  getBatch,
  lockBatch,
  markSubmitted,
  recordFeedback,
} from "../services/submission-service.js";
import {
  confirm,
  revokeConfirmation,
  getConfirmation,
  listConfirmations,
  currentValidSummary,
} from "../services/confirmation-service.js";
import { mountExtraRouters } from "./mount-extras.js";

export function createRouter(): Router {
  const router = Router();
  const db = () => getFormalDb();

  /* ---------- 达人 ---------- */
  router.post("/creators", (req, res, next) => {
    try {
      const dto = createCreator(db(), req.body ?? {});
      res.status(201).json(dto);
    } catch (e) {
      next(e);
    }
  });
  router.get("/creators", (_req, res, next) => {
    try {
      res.json(listCreators(db()));
    } catch (e) {
      next(e);
    }
  });
  router.get("/creators/:id", (req, res, next) => {
    try {
      const creator = getCreator(db(), req.params.id);
      if (!creator) return res.status(404).json({ error: "NOT_FOUND", message: "达人不存在" });
      res.json(creator);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 项目 ---------- */
  router.post("/projects", (req, res, next) => {
    try {
      res.status(201).json(createProject(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.get("/projects", (_req, res, next) => {
    try {
      res.json(listProjects(db()));
    } catch (e) {
      next(e);
    }
  });
  router.get("/projects/:id", (req, res, next) => {
    try {
      const project = getProject(db(), req.params.id);
      if (!project) return res.status(404).json({ error: "NOT_FOUND", message: "项目不存在" });
      res.json(project);
    } catch (e) {
      next(e);
    }
  });
  router.post("/projects/:id/status", (req, res, next) => {
    try {
      res.json(setProjectStatus(db(), req.params.id, req.body.status));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 加入项目 / 机会 ---------- */
  router.post("/projects/:id/opportunities", (req, res, next) => {
    try {
      const result = addToProject(db(), { projectId: req.params.id, ...(req.body ?? {}) });
      res.status(201).json(result);
    } catch (e) {
      next(e);
    }
  });
  router.get("/projects/:id/opportunities", (req, res, next) => {
    try {
      res.json(listOpportunities(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id", (req, res, next) => {
    try {
      const opp = getOpportunity(db(), req.params.id);
      if (!opp) return res.status(404).json({ error: "NOT_FOUND", message: "机会不存在" });
      res.json(opp);
    } catch (e) {
      next(e);
    }
  });
  router.post("/opportunities/:id/deliverables", (req, res, next) => {
    try {
      res.status(201).json(addDeliverable(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.post("/opportunities/:id/communication-status", (req, res, next) => {
    try {
      res.json(setCommunicationStatus(db(), req.params.id, req.body.status));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 报价 ---------- */
  router.post("/opportunities/:id/quotes", (req, res, next) => {
    try {
      res.status(201).json(saveRevision(db(), { opportunityId: req.params.id, ...(req.body ?? {}) }));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/quotes", (req, res, next) => {
    try {
      res.json(listQuotes(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.get("/quotes/:id", (req, res, next) => {
    try {
      const quote = getQuote(db(), req.params.id);
      if (!quote) return res.status(404).json({ error: "NOT_FOUND", message: "报价不存在" });
      res.json(quote);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 沟通 / 下一步 ---------- */
  router.post("/opportunities/:id/interactions", (req, res, next) => {
    try {
      res.status(201).json(recordInteraction(db(), { opportunityId: req.params.id, ...(req.body ?? {}) }));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/interactions", (req, res, next) => {
    try {
      res.json(listInteractionsByOpportunity(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/opportunities/:id/next-actions", (req, res, next) => {
    try {
      res.status(201).json(setNextAction(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/actions", (req, res, next) => {
    try {
      res.json(listActions(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/actions/:id/complete", (req, res, next) => {
    try {
      res.json(completeAction(db(), req.params.id, req.body?.next));
    } catch (e) {
      next(e);
    }
  });
  router.post("/actions/:id/cancel", (req, res, next) => {
    try {
      res.json(cancelAction(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 提报批次 ---------- */
  router.post("/batches", (req, res, next) => {
    try {
      res.status(201).json(createDraftBatch(db(), req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.get("/batches/:id", (req, res, next) => {
    try {
      const batch = getBatch(db(), req.params.id);
      if (!batch) return res.status(404).json({ error: "NOT_FOUND", message: "批次不存在" });
      res.json(batch);
    } catch (e) {
      next(e);
    }
  });
  router.post("/batches/:id/lock", (req, res, next) => {
    try {
      res.json(lockBatch(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/batches/:id/submit", (req, res, next) => {
    try {
      res.json(markSubmitted(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/batches/items/:id/feedback", (req, res, next) => {
    try {
      res.json(recordFeedback(db(), { itemId: req.params.id, ...(req.body ?? {}) }));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 确认合作 ---------- */
  router.post("/opportunities/:id/confirmations", (req, res, next) => {
    try {
      const summary = confirm(db(), { opportunityId: req.params.id, ...(req.body ?? {}) });
      res.status(201).json(summary);
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/confirmations", (req, res, next) => {
    try {
      res.json(listConfirmations(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.get("/confirmations/:id", (req, res, next) => {
    try {
      const cf = getConfirmation(db(), req.params.id);
      if (!cf) return res.status(404).json({ error: "NOT_FOUND", message: "确认不存在" });
      res.json(cf);
    } catch (e) {
      next(e);
    }
  });
  router.post("/confirmations/:id/revoke", (req, res, next) => {
    try {
      res.json(revokeConfirmation(db(), req.params.id, req.body?.reason ?? ""));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/valid-summary", (req, res, next) => {
    try {
      res.json(currentValidSummary(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  // W1/W2/W3 额外业务路由（路径互不重叠，见 mount-extras 与各子文件）
  mountExtraRouters(router);

  return router;
}

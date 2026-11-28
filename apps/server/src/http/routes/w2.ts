/*
 * W2（M4 项目建联 / 沟通 / 下一步 / 工作台）专用路由。
 * 本文件仅由 M4 所有者写入；其它 Agent 只读，禁止修改。
 * 所有写操作必须经服务层（project/opportunity/deliverable/interaction/action/lifecycle/workbench），禁止直接写库。
 * 路径约定（仅本文件可注册，不得与 w1/w3 冲突）：
 *   GET /workbench
 *   PUT/DELETE /deliverables/:id
 *   POST /opportunities/:id/close, POST /opportunities/:id/reopen
 *   POST /actions/:id/reschedule
 *   GET /creators/:id/interactions
 *   GET /projects/:id/overview
 *   PUT /projects/:id/profile
 *   GET /projects/:id/archive-preview
 *   POST /projects/:id/archive, POST /projects/:id/restore
 *   POST /projects/:id/external-creators
 *   GET /opportunities/:id/contacts
 * （临时达人提升入库由 W1 资产模块承担，不在本路由注册）
 */
import { Router } from "express";
import { getFormalDb } from "../../db/runtime.js";
import { getWorkbench, getProjectOverview } from "../../services/workbench-service.js";
import { updateDeliverable, deleteDeliverable } from "../../services/deliverable-service.js";
import {
  closeOpportunity,
  reopenOpportunity,
  rescheduleAction,
  addExternalCreatorToProject,
  updateProject,
  previewArchive,
  archiveProject,
  restoreProject,
  listCreatorContacts,
} from "../../services/opportunity-lifecycle-service.js";
import { listInteractionsByCreator, recordInteraction } from "../../services/interaction-service.js";
import { getOpportunity } from "../../services/opportunity-service.js";

export function createW2Router(): Router {
  const router = Router();
  const db = () => getFormalDb();

  /* ---------- 工作台聚合 ---------- */
  router.get("/workbench", (req, res, next) => {
    try {
      res.json(getWorkbench(db(), { projectId: (req.query.projectId as string) ?? null }));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 项目概览（头部计数 + 行级确认摘要） ---------- */
  router.get("/projects/:id/overview", (req, res, next) => {
    try {
      res.json(getProjectOverview(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 项目资料 / 归档 ---------- */
  router.put("/projects/:id/profile", (req, res, next) => {
    try {
      res.json(updateProject(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.get("/projects/:id/archive-preview", (req, res, next) => {
    try {
      res.json(previewArchive(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/projects/:id/archive", (req, res, next) => {
    try {
      res.json(archiveProject(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.post("/projects/:id/restore", (req, res, next) => {
    try {
      res.json(restoreProject(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 外部临时达人直接加入（提升入库由 W1 资产模块承担） ---------- */
  router.post("/projects/:id/external-creators", (req, res, next) => {
    try {
      const result = addExternalCreatorToProject(db(), {
        projectId: req.params.id,
        ...(req.body ?? {}),
      });
      res.status(201).json(result);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 交付项草稿编辑 / 删除 ---------- */
  router.put("/deliverables/:id", (req, res, next) => {
    try {
      res.json(updateDeliverable(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });
  router.delete("/deliverables/:id", (req, res, next) => {
    try {
      deleteDeliverable(db(), req.params.id);
      res.status(204).end();
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 机会关闭 / 重开 / 改期 ---------- */
  router.post("/opportunities/:id/close", (req, res, next) => {
    try {
      res.json(closeOpportunity(db(), req.params.id, req.body?.reason ?? ""));
    } catch (e) {
      next(e);
    }
  });
  router.post("/opportunities/:id/reopen", (req, res, next) => {
    try {
      res.json(reopenOpportunity(db(), req.params.id, req.body?.status, req.body?.note));
    } catch (e) {
      next(e);
    }
  });
  router.post("/actions/:id/reschedule", (req, res, next) => {
    try {
      res.json(rescheduleAction(db(), req.params.id, req.body ?? {}));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 沟通记录（由机会派生 creatorId，主路由同路径缺 creatorId） ---------- */
  router.post("/opportunities/:id/interactions-record", (req, res, next) => {
    try {
      const opp = getOpportunity(db(), req.params.id);
      if (!opp) return res.status(404).json({ error: "NOT_FOUND", message: "机会不存在" });
      const dto = recordInteraction(db(), {
        creatorId: opp.creatorId,
        opportunityId: opp.id,
        contactId: req.body?.contactId ?? null,
        channel: req.body?.channel ?? null,
        summary: req.body?.summary ?? "",
        excerpt: req.body?.excerpt ?? null,
        time: req.body?.time ?? null,
      });
      res.status(201).json(dto);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 只读：达人跨项目沟通历史 / 机会候选联系人 ---------- */
  router.get("/creators/:id/interactions", (req, res, next) => {
    try {
      res.json(listInteractionsByCreator(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });
  router.get("/opportunities/:id/contacts", (req, res, next) => {
    try {
      res.json(listCreatorContacts(db(), req.params.id));
    } catch (e) {
      next(e);
    }
  });

  return router;
}

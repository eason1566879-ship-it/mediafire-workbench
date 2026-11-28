/*
 * W7（M7 可选 AI）专用路由。
 * 本文件仅由 M7 所有者写入；其它 Agent 只读。
 * AI 默认关闭、完全可选；不能自动确认合作、不能发送消息；无密钥时只证明降级契约。
 * 边界：本路由器不注入 db、不调用任何写服务；AI 结果只回传草稿信封，不写库。
 * 路径约定（仅本文件可注册，统一前缀 /api）：
 *   GET  /ai/status            配置状态（密钥仅掩码）
 *   POST /ai/config            保存 / 清除配置（enabled/baseUrl/model/apiKey/clearKey）
 *   POST /ai/test-connection   仅用户主动触发的单次连接测试
 *   POST /ai/extract-brief     Brief 条件提取草稿（不自动保存）
 *   POST /ai/script            建联话术草稿（仅复制，不发送）
 *   POST /ai/summarize         粘贴沟通结构化草稿（不自动写沟通记录）
 *
 * AI 失败 / 降级以 200 + 信封 {status,errorCode,message} 返回，前端原位展示，不阻断页面；
 * 仅入参校验错误走统一 AppError（400）。
 */
import { Router } from "express";
import { listAiProfiles, loadConfig, saveAiProfile, saveConfig, setDefaultAiProfile, toStatus } from "../../services/ai-config-store.js";
import { testStructuredAi } from "../../services/ai-model.js";
import {
  extractBrief,
  generateScript,
  summarizeCommunication,
  testConnection,
} from "../../services/ai-service.js";

export function createW7Router(): Router {
  const router = Router();

  router.get("/settings/ai/profiles", (_req, res) => {
    res.json(listAiProfiles());
  });
  router.post("/settings/ai/profiles", (req, res, next) => {
    try { res.json(saveAiProfile(req.body ?? {})); } catch (error) { next(error); }
  });
  router.put("/settings/ai/profiles/:id/default", (req, res, next) => {
    try { res.json(setDefaultAiProfile(req.params.id)); } catch (error) { next(error); }
  });
  router.post("/settings/ai/profiles/:id/test", async (req, res, next) => {
    try { res.json(await testStructuredAi({profileId:req.params.id})); } catch (error) { next(error); }
  });

  /* ---------- 配置状态（密钥仅掩码，绝不回传原文） ---------- */
  router.get("/ai/status", (_req, res, next) => {
    try {
      res.json(toStatus(loadConfig()));
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 保存 / 清除配置 ---------- */
  router.post("/ai/config", (req, res, next) => {
    try {
      const status = saveConfig(req.body ?? {});
      res.json(status);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 连接测试（用户主动，单次请求；未配置返回降级信封，零请求） ---------- */
  router.post("/ai/test-connection", async (_req, res, next) => {
    try {
      const result = await testConnection();
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- Brief 条件提取草稿 ---------- */
  router.post("/ai/extract-brief", async (req, res, next) => {
    try {
      const result = await extractBrief({ briefText: req.body?.briefText ?? "" });
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 建联话术草稿（仅复制，不发送） ---------- */
  router.post("/ai/script", async (req, res, next) => {
    try {
      const result = await generateScript({
        mode: req.body?.mode,
        project: req.body?.project,
        creator: req.body?.creator,
      });
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 粘贴沟通结构化草稿（不自动写沟通记录） ---------- */
  router.post("/ai/summarize", async (req, res, next) => {
    try {
      const result = await summarizeCommunication({ rawText: req.body?.rawText ?? "" });
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  return router;
}

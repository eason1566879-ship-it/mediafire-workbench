import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRouter } from "./http/router.js";
import { AppError, ErrorCode } from "./domain/errors.js";
import {createRd1Router} from './http/routes/rd1.js';
import {dailyWorkspaceBackup,workspacePaths} from './services/rd1-storage.js';
import {getFormalDb} from './db/runtime.js';
import {DATA_DIR} from './config.js';

const app = express();

// 安全：仅允许本机前端开发来源（前端固定 5180）；生产同源不需要 CORS。
app.use(
  cors({
    origin: ["http://127.0.0.1:5180", "http://localhost:5180"],
  }),
);
app.use(express.json({ limit: "2mb" }));
app.use('/api',(req,res,next)=>{
  if(!['127.0.0.1','localhost','[::1]','::1'].includes(req.hostname))return res.status(403).json({error:{message:'仅允许本机访问'}});
  if(!['GET','HEAD','OPTIONS'].includes(req.method)){
    const origin=req.headers.origin;
    if(req.headers['sec-fetch-site']==='cross-site')return res.status(403).json({error:{message:'不允许跨站写入'}});
    if(origin){try{const url=new URL(origin);if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||![String(process.env.PORT??3100),'5180'].includes(url.port))return res.status(403).json({error:{message:'写入来源不被允许'}});}catch{return res.status(403).json({error:{message:'写入来源无效'}});}}
  }
  next();
});

// 健康检查
app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    app: "MediaFire",
    version: "1.2-RD1-PROJECT-PROGRESS-20261129",
    instanceId:process.env.CREATORDESK_INSTANCE_ID??null,
    preview:process.env.CREATORDESK_PREVIEW==='1',
    time: new Date().toISOString(),
  });
});

// M2 纵向业务 API（全部经服务层，禁止路由直写库）
app.use('/api/rd1',createRd1Router());
app.use('/api/custom-fields',(req,_res,next)=>{try{if(!['GET','HEAD','OPTIONS'].includes(req.method))dailyWorkspaceBackup(getFormalDb(),workspacePaths(DATA_DIR));next();}catch(e){next(e);}});
// Old mutation APIs are not a second write path into the new cooperation model.
app.use('/api',(req,res,next)=>{
  const profileRoute = /^\/settings\/ai\/profiles(?:\/[^/]+\/(?:default|test))?$/.test(req.path);
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!profileRoute&&!req.path.startsWith('/ai/')&&!req.path.startsWith('/custom-fields'))return res.status(409).json({error:'RD1_REQUIRED',message:'请使用新版工作台操作，旧写入入口已停用'});
  next();
});
app.use("/api", createRouter());

// 生产模式：托管前端构建产物（目录不存在时静态中间件自动跳过）。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(__dirname, "../../web/dist");
app.use(express.static(webDist));

// SPA 回退：非 /api 的 GET 请求返回 index.html。
app.get(/^(?!\/api\/).*/, (_req, res, next) => {
  res.sendFile(path.join(webDist, "index.html"), (err) => {
    if (err) next();
  });
});

// 统一错误处理：AppError → 对应状态码；未分类错误 500，不泄漏内部堆栈。
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.httpStatus).json({
      error: err.code,
      message: err.message,
      details: err.details ?? undefined,
    });
    return;
  }
  console.error("请求失败：内部错误（未记录业务内容）");
  res.status(500).json({ error: ErrorCode.INTERNAL, message: "服务器内部错误" });
});

export default app;

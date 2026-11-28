import { startProjectSheetRefresh } from './services/project-sheet-refresh.js';
import { dailyWorkspaceBackup, workspacePaths } from './services/rd1-storage.js';
import { DATA_DIR } from './config.js';
import app from "./app.js";
import {getFormalDb,closeFormalDb} from './db/runtime.js';
import {closeTagBrowser} from './services/xhs-browser.js';

// 安全底线：只监听本机回环地址，不开放局域网/公网。
const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 3100);
if(!['127.0.0.1','localhost','::1'].includes(HOST))throw new Error('本版本仅允许监听本机回环地址');
getFormalDb();
const stopProjectRefresh = startProjectSheetRefresh(getFormalDb, db => dailyWorkspaceBackup(db, workspacePaths(DATA_DIR)));

const server = app.listen(PORT, HOST, () => {
  console.log(`MediaFire 本地服务已启动：http://${HOST}:${PORT}`);
  console.log("按 Ctrl+C 停止服务。");
});

// 优雅退出
const shutdown = () => {
  const pendingSheetRefresh = stopProjectRefresh();
  server.close(async () => {
    await pendingSheetRefresh;
    try { await closeTagBrowser(); }
    catch { console.warn("专用打标浏览器仍在关闭，请在下次打标前检查窗口。"); }
    closeFormalDb();
    console.log("服务已停止。");
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

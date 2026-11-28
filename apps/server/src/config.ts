/*
 * 运行路径配置（母文档 L-01/L-02）：
 * 正式库默认在 data/creatordesk.sqlite；测试通过 CREATORDESK_DATA_DIR 或 openDatabase(path)
 * 传入独立临时库，与正式库严格分离。data/、*.sqlite*、backups/ 已被 .gitignore 排除。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根（apps/server/src/config.ts → 上三级） */
export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

/** 正式数据目录（与程序/构建文件分离） */
export const DATA_DIR = process.env.CREATORDESK_DATA_DIR
  ? path.resolve(process.env.CREATORDESK_DATA_DIR)
  : path.join(REPO_ROOT, "data");

/** 正式库路径 */
export const FORMAL_DB_PATH = path.join(DATA_DIR, "creatordesk.sqlite");

/** 备份目录（M6 正式使用，M2 仅约定位置） */
export const BACKUP_DIR = path.join(DATA_DIR, "backups");
export const ASSET_DIR = path.join(DATA_DIR, "assets");
export const STAGING_DIR = path.join(DATA_DIR, "staging");

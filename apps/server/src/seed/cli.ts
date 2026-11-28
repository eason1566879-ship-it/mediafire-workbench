/*
 * seed 命令行入口：npm run seed（在 apps/server 下）。
 * 幂等：已播种则跳过；不重复产生数据。
 */

import { openFormalDatabase } from "../db/connection.js";
import { FORMAL_DB_PATH } from "../config.js";
import { runSeed } from "./seed.js";

const db = openFormalDatabase(FORMAL_DB_PATH);
const result = await runSeed(db);
if (result.skipped) {
  console.log("seed 已执行过，跳过（不重复写入）。");
} else {
  console.log("seed 完成：", result.counts);
}
db.close();

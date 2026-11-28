/*
 * 额外业务路由统一挂载点（主控所有，禁止子 Agent 修改）。
 * 合并 W1/W2/W3 三个子路由器；三者路径互不重叠（见各文件头注释）。
 */
import type { Router } from "express";
import { createW1Router } from "./routes/w1.js";
import { createW2Router } from "./routes/w2.js";
import { createW3Router } from "./routes/w3.js";
import { createW6Router } from "./routes/w6.js";
import { createW7Router } from "./routes/w7.js";

export function mountExtraRouters(router: Router): void {
  router.use(createW1Router());
  router.use(createW2Router());
  router.use(createW3Router());
  router.use(createW6Router());
  router.use(createW7Router());
}

import { defineConfig } from "vitest/config";
import fs from "node:fs";
import path from "node:path";

// 源码采用 Node ESM 风格的 .js 扩展名导入（生产 node 运行需要）。
// Vitest/Vite 对显式 .js 精确匹配、不回退 .ts，这里前置解析钩子把本地相对 .js
// 直接解析到同名 .ts 的绝对路径；node 内置与第三方包原样放行。
const resolveJsToTs = {
  name: "resolve-local-js-to-ts",
  enforce: "pre" as const,
  resolveId(source: string, importer?: string) {
    if (importer && source.startsWith(".") && source.endsWith(".js")) {
      const tsPath = path.resolve(path.dirname(importer), source.slice(0, -3) + ".ts");
      if (fs.existsSync(tsPath)) return tsPath;
    }
    return null;
  },
};

export default defineConfig({
  plugins: [resolveJsToTs],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});

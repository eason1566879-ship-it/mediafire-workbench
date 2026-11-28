import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";

// CreatorDesk 前端开发服务器
// 开发模式：Vite 5173；/api 代理到本地后端 3100（M2 起接入）。
// 视觉样板（M1）使用隔离 fixture，不依赖后端。
export default defineConfig({
  plugins: [react(), tailwindcss(), tsconfigPaths()],
  server: {
    port: 5180,
    host: "127.0.0.1",
    open: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3100",
        changeOrigin: true,
      },
    },
  },
});

# MediaFire 媒介工作台

MediaFire 是一个在本机运行的达人资源与媒介项目工作台。可以连接飞书工作表、整理达人和供应商资料、跟踪项目提号与合作进展，也可以按需配置模型，使用 AI 对话和账号打标。

## 在 Windows 上运行

安装 Node.js 24 和 npm，在项目根目录执行以下命令。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
.\start-rd1.cmd
```

打开[本地工作台](http://127.0.0.1:4310)。首次运行会创建本机 SQLite 数据库。飞书来源、账号授权和模型服务可按需在本机设置。停止工作台时运行 `.\stop-rd1.cmd`。

## 开发与验证

前端位于 `apps/web`，使用 React 和 Vite。服务端位于 `apps/server`，使用 Express 和 SQLite。运行 `npm run dev:all` 可启动两个开发服务。运行 `npm run typecheck` 检查类型，运行 `npm test` 执行自动化测试。

## 许可

项目源代码采用 [MIT 许可证](LICENSE)。聊天消息使用的 DeepSeek 格式化模块保留了[上游许可与版权声明](apps/web/src/components/rd1/dsh/LICENSE)。

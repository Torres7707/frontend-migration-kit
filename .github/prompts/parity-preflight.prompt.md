---
name: parity-preflight
agent: agent
description: 一键执行提测前终检（React 18/Zustand 反模式扫描修复、第 3/2 层契约单测补齐与仓库外 Playwright 黑盒对拍脚手架 Option B）
---

请立即加载并严格遵循 `.github/skills/parity-preflight/SKILL.md` 执行提测前终检 5 步流水线：
1. 运行 `node .github/skills/migrate-core/scripts/parity.mjs preflight` 扫描 React 14→18 / Zustand 运行时反模式与无分支契约热点；
2. 派发独立 `runSubagent` 修复确认的 `HIGH`/`MEDIUM` 隐患并补齐核心第 3/2 层 Golden Input→Output 契约单测（定向单测 + 遵循仓库提交规范，遇 `STATUS: AUTH_BLOCKED` 立即熔断停机）；
3. 自动探测项目登录鉴权画像（Cookie / SSO / `localStorage` / `sessionStorage` / 代理前缀）写入 `.parity/e2e-auth-profile.json`，在仓库外 `../parity-e2e` 自动安装 `@playwright/test`（`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 复用本机 Chrome/Edge，零改业务仓库 `package.json`），生成 5~10 条 P0 用例并直接调用 `parity.mjs e2e-run` 全自动起停服务、采集/跨端口同步登录态、执行 `record → verify` 及最多 2 轮差异自动修复闭环。

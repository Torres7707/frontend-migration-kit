---
name: parity-preflight
agent: agent
description: "[VS Code Copilot Agent 入口] 一键执行多栈提测前终检（React / Vue 3 / Open-WC 反模式扫描修复、第 3/2 层契约单测补齐与仓库外 Playwright 黑盒对拍）"
argument-hint: [可选: --stack react|vue|openwc|all]
---

请立即加载并严格遵循 `.github/skills/parity-preflight/SKILL.md` 执行提测前终检 5 步流水线：
1. 先运行 `node .github/skills/migrate-core/scripts/parity.mjs dirty-check` 校验工作区干净（自动排除 `.parity/` 与 `.migrate/`），再运行 `node .github/skills/migrate-core/scripts/parity.mjs preflight [--stack react|vue|openwc|all]` 扫描 **React / Vue 3 / Open-WC** 三大技术栈运行时反模式与无分支契约热点；
2. 派发独立 `runSubagent` 修复确认的 `HIGH`/`MEDIUM` 隐患并补齐核心第 3/2 层 Golden Input→Output 契约单测（支持 `@web/test-runner` / `Jest` / `Vitest`，定向单测无空跑 + 遵循仓库提交规范，改变行为时核查 `.parity/allowed-diffs.md` 并触发定向 `parity.mjs recheck <模块名>`，遇 `STATUS: AUTH_BLOCKED` 立即熔断停机）；
3. 自动探测项目登录鉴权画像（可配合 `.parity/project-rules.json` 的 `authRoutePatterns`）写入 `.parity/e2e-auth-profile.json`，在仓库外 `../parity-e2e` 自动安装 `@playwright/test`（`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 复用本机 Chrome/Edge，零改业务仓库 `package.json`），生成 5~10 条 P0 用例并调用 `parity.mjs e2e-run`，按退出码 `0/1/2/3/4/5` 执行闭环（退出码 `1` 为非法 `--mode`/未知参数或布尔参数赋值/缺值、缺 E2E 模板、`@playwright/test` 自动安装失败等 CLI/安装/未分类错误，修正后重跑；退出码 `2` 中仅 `VERIFY_FAILED` 黑盒差异才派发 `preflight-e2e-fix.md` 最多自动修复 2 轮，安全/参数门禁拒绝先修正参数；退出码 `3` 含 `RECORD_FAILED` 与 golden 清单/新鲜度门禁失败；退出码 `4` `SERVER_FAILED` 手动启动服务后加 `--reuse-running` 重试；退出码 `5` 重新采集登录态）。

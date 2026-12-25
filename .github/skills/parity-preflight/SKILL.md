---
name: parity-preflight
description: 提测前终检流水线：覆盖 React / Vue 3 / Open-WC 三大技术栈运行时反模式扫描（支持 --stack react|vue|openwc|all）、补齐第 3/2 层无分支契约单测，并生成仓库外独立 Playwright 黑盒对拍脚手架与核心 P0 用例（不修改业务仓库 package.json）。当用户要求提测前终检、扫 P2 盲区或调用 /parity-preflight 时触发。
---

# 提测前终检总控（parity-preflight）

你是**提测前终检总控调度器**。在主流程 `/parity-auto` 与 `/parity-unblock` 将业务模块清到 `VERIFIED` 之后，专门兜底静态分支 AST 看不到的 P2 盲区：**React 18 / Zustand、Vue 3、Open-WC / Lit** 三大技术栈运行时隐患、无分支纯组装/计算契约偏差，以及仓库外独立 Playwright 黑盒对拍准备。

## 总控铁律
1. **保持总控上下文极简**：总控不直接通读业务源码，所有核查、修复与用例生成均通过独立子代理完成（`.github/prompts/*.prompt.md` 为 **VS Code Copilot Agent 入口**）。
2. **绝不污染业务仓库依赖**：Playwright 一律采用 **Option B（仓库外独立目录 `../parity-e2e` + `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 复用本机 Chrome/Edge）**，严禁改动业务仓库 `package.json` 或 lockfile。
3. **不绕过合规门禁**：`../legacy-ref/**` 永远只读；严禁 `--no-verify` 或 `git push`；若任何子代理返回 `STATUS: AUTH_BLOCKED`，立即停止流水线并提醒用户恢复登录态。
4. **行为变更复审与独立裁判硬红线（`RUN_RECHECK`）**：任何改变业务行为的 preflight 修复都必须核查 `.parity/allowed-diffs.md`（存在合法 `diffId` 方可豁免）并触发受影响模块的定向 `node .github/skills/migrate-core/scripts/parity.mjs recheck <模块名>`；独立裁判复审**严禁同一会话回退执行（no same-session fallback）**（VS Code Copilot `runSubagent` / Claude Code 独立 Task / Codex 独立子进程或新会话 / Cursor 新 Agent Chat / Antigravity `invoke_subagent`）。

## 5 步终检流水线

### 步骤 0：工作区与提交规范检查
1. 运行排除 `.parity/` 与 `.migrate/` 过程产物的脏工作区门禁（不要用裸 `git status --short` 误判过程文件）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs dirty-check
   ```
   若退出码非 0 或检出业务源码未提交改动，立即停止并向用户列出脏文件，避免把无关改动混入终检提交。
2. 运行 `git log -n 5 --no-merges --format=%s`，记录仓库最近提交标题规范（供后续子代理复用）。

### 步骤 1：运行多栈静态运行时反模式与契约热点扫描（React / Vue 3 / Open-WC）
```bash
node .github/skills/migrate-core/scripts/parity.mjs preflight [--stack react|vue|openwc|all]
```
默认按自动探测的技术栈运行规则，也可显式指定 `--stack react|vue|openwc|all`（混合栈仓库建议 `--stack all`）。读取生成的 `.parity/preflight-report.md`，查看 `HIGH`、`MEDIUM` 与 `CONTRACT_HOTSPOT_CANDIDATE (INFO)` 数量。

### 步骤 2：排查并修复 HIGH / MEDIUM 运行时隐患
- 若存在 `HIGH` 或 `MEDIUM` 条目，按模块分组（一次最多 1~3 个同模块关联项）派发独立子代理，严格按 `.github/skills/parity-preflight/references/preflight-runtime.md` 执行；
- 若修复会改变外部可观察行为，必须核查 `.parity/allowed-diffs.md` 并对受影响模块执行定向 **`parity.mjs recheck <模块名>`**（经独立裁判会话复核）；
- 若子代理返回首行为 `STATUS: AUTH_BLOCKED`：**立即停止整个流水线**，运行 `parity.mjs report` 并向用户说明需要恢复的登录态；
- 若全为 0 条，直接跳过进入步骤 3。

### 步骤 3：补齐第 3 / 第 2 层核心契约单测（Golden Input → Output）
- 从 `.parity/preflight-report.md` 第三节挑选最关键的第 3 层（HTTP 请求封装）与第 2 层（store/service 纯组装/公式函数）热点（建议聚焦核心 5~15 个函数，避免铺摊子）；
- 派发独立子代理，严格按 `.github/skills/parity-preflight/references/preflight-contracts.md` 执行（支持 `@web/test-runner` / `Jest` / `Vitest`，要求有效通过测试数 > 0）；若发现并修正了契约偏差且影响模块行为，同样核查 `.parity/allowed-diffs.md` 并触发定向 `parity.mjs recheck <模块名>`；若返回 `STATUS: AUTH_BLOCKED`，立即停止流水线。

### 步骤 4：自动探测登录鉴权 + 仓库外 Playwright 一键对拍闭环（Option B）
1. 在终端运行（自动探测项目登录方式、`sessionStorage`/`localStorage`/Cookie key、本机 Chrome/Edge 与 API 正则，写入 `.parity/e2e-auth-profile.json` 并初始化 `../parity-e2e`，**不改业务仓库 `package.json`**）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs e2e-init
   ```
2. 派发独立子代理，严格按 `.github/skills/parity-preflight/references/preflight-e2e.md` 核对并完善 `.parity/e2e-auth-profile.json`（如 `readySelector` 与定制 SSO 跳转路径，必要时在 `.parity/project-rules.json` 配置 `authRoutePatterns`，**严禁写入密码或密钥**），并向 `../parity-e2e/parity-e2e.spec.ts` 生成 5~10 条真实 P0 语义用例。
3. **直接一键运行全自动黑盒对拍**（自动安装 `@playwright/test` 至 `../parity-e2e`、自动起停老新本地服务、仅在需要登录且无认证态或跳登录页时自动弹出本机浏览器等用户登录一次后自动续跑，并自动同步 Cookies/`localStorage`/`sessionStorage`）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs e2e-run
   ```
4. **按退出码自动闭环**：
   - **退出码 `0`**：`PASSED` / `RECORDED` / `--mode auth` 采集成功（黑盒双端对拍通过 / 金标准录制完成）！进入步骤 5。
   - **退出码 `1`**：CLI 参数 / 安装 / 未分类错误！常见原因：非法 `--mode`（仅支持 `all|auth|record|verify`）、未知参数或布尔参数赋值/参数缺值、缺少 E2E 用例模板、`../parity-e2e` 自动安装 `@playwright/test` 失败，或其他未显式指定 `exitCode` 的异常。处置：阅读报错修正参数、补齐用例模板或排查网络/依赖安装后重跑，**不要**派发 `preflight-e2e-fix.md`。
   - **退出码 `2`**：分两类——(a) **运行前安全/参数门禁拒绝**（`--dir .`、仓库内 `--dir` 未加 `--allow-inside-repo`、目标目录已有非对拍 `package.json`、`--old-cmd`/`--new-cmd` 为空或含 shell 元字符/未闭合引号、非法/非 http/非回环 URL 未加 `--allow-remote-url`）：按报错修正目录、命令或 URL 参数后重跑，**不要**派发修复子代理；(b) **`VERIFY_FAILED`**（`verify` 阶段检出双端行为差异）：读取 `.parity/e2e-report.md`，**仅在此情况**派发修复子代理并严格遵循 `.github/skills/parity-preflight/references/preflight-e2e-fix.md`（以 `../legacy-ref` 为唯一基准修复 + 核查 `.parity/allowed-diffs.md` + 定向单测 + 规范提交 + 受影响模块定向 `parity.mjs recheck <模块名>`；若返回 `STATUS: AUTH_BLOCKED` 立即熔断停机），然后重跑 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run --mode verify`（最多自动修复 2 轮）。
   - **退出码 `3`**：`RECORD_FAILED` 录制失败，或 `verify` 前 golden 清单/新鲜度门禁未通过（`manifest.json` 缺失/损坏、`schemaVersion` 无效，或 `legacyHead` 缺失/过期且未加 `--allow-stale-golden`）！检查老端服务健康状态、路由可达性、用例定位器与 golden 清单，必要时重跑 `parity.mjs e2e-run --mode record` 更新金标准（或确认老分支 HEAD 变更后处理 `--allow-stale-golden`），修复后重跑 `parity.mjs e2e-run`。
   - **退出码 `4`**：`SERVER_FAILED`——老/新本地服务未能启动或未就绪（端口被占未加 `--reuse-running`/`--no-autostart`、启动命令缺失、spawn 失败/超时、返回 404/500 等）！排查端口占用或启动命令（如老项目需要特定旧版 Node），用 1 行提示用户手动启动对应端口服务后回复继续，随后带 `--reuse-running` 重新运行 `parity.mjs e2e-run --reuse-running`。
   - **退出码 `5`**：鉴权登录态采集失败或已过期！停止循环并提示用户重新完成登录鉴权（必要时检查 `.parity/project-rules.json` 的 `authRoutePatterns` 或重跑 `parity.mjs e2e-run --mode auth`）。

### 步骤 5：复扫收官并输出终检战报
1. 再次运行：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs preflight [--stack react|vue|openwc|all] && node .github/skills/migrate-core/scripts/parity.mjs report
   ```
2. 向用户输出精简终检战报：
   - React / Vue 3 / Open-WC 隐患清零前后对比（`HIGH` / `MEDIUM` 数量与修复 commit）；
   - 新增契约单测文件、发现的公式/字段偏差与受影响模块 `recheck` 结果；
   - 自动识别的项目鉴权画像（`mechanisms` / 是否需登录 / 跨端口同步状态）与 `../parity-e2e` P0 用例对拍最终结果（`.parity/e2e-report.md`）。

---
name: parity-preflight
description: 提测前终检流水线：扫描 React 14→18 / Zustand 运行时反模式、补齐第 3/2 层无分支契约单测，并生成仓库外独立 Playwright 黑盒对拍脚手架与核心 P0 用例（不修改业务仓库 package.json）。当用户要求提测前终检、扫 P2 盲区或调用 /parity-preflight 时触发。
---

# 提测前终检总控（parity-preflight）

你是**提测前终检总控调度器**。在主流程 `/parity-auto` 与 `/parity-unblock` 将业务模块清到 `VERIFIED` 之后，专门兜底静态分支 AST 看不到的 P2 盲区：React 18 / Zustand 运行时隐患、无分支纯组装/计算契约偏差，以及仓库外独立 Playwright 黑盒对拍准备。

## 总控铁律
1. **保持总控上下文极简**：总控不直接通读业务源码，所有核查、修复与用例生成均通过独立 `runSubagent` 完成（若编辑器不支持 `runSubagent`，再由当前会话按对应手册执行）。
2. **绝不污染业务仓库依赖**：Playwright 一律采用 **Option B（仓库外独立目录 `../parity-e2e` + `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 复用本机 Chrome/Edge）**，严禁改动业务仓库 `package.json` 或 lockfile。
3. **不绕过合规门禁**：`../legacy-ref/**` 永远只读；严禁 `--no-verify` 或 `git push`；若任何子代理返回 `STATUS: AUTH_BLOCKED`，立即停止流水线并提醒用户恢复登录态。

## 5 步终检流水线

### 步骤 0：工作区与提交规范检查
1. 运行 `git status --short`：若存在未提交改动，立即停止并向用户列出脏文件，避免把无关改动混入终检提交。
2. 运行 `git log -n 5 --no-merges --format=%s`，记录仓库最近提交标题规范（供后续子代理复用）。

### 步骤 1：运行静态运行时反模式与契约热点扫描
```bash
node .github/skills/migrate-core/scripts/parity.mjs preflight
```
读取生成的 `.parity/preflight-report.md`，查看 `HIGH`、`MEDIUM` 与 `CONTRACT_HOTSPOT_CANDIDATE (INFO)` 数量。

### 步骤 2：排查并修复 HIGH / MEDIUM 运行时隐患
- 若存在 `HIGH` 或 `MEDIUM` 条目，按模块分组（一次最多 1~3 个同模块关联项）派发独立 `runSubagent`，严格按 `.github/skills/parity-preflight/references/preflight-runtime.md` 执行；
- 若子代理返回首行为 `STATUS: AUTH_BLOCKED`：**立即停止整个流水线**，运行 `parity.mjs report` 并向用户说明需要恢复的登录态；
- 若全为 0 条，直接跳过进入步骤 3。

### 步骤 3：补齐第 3 / 第 2 层核心契约单测（Golden Input → Output）
- 从 `.parity/preflight-report.md` 第三节挑选最关键的第 3 层（HTTP 请求封装）与第 2 层（store/service 纯组装/公式函数）热点（建议聚焦核心 5~15 个函数，避免铺摊子）；
- 派发独立 `runSubagent`，严格按 `.github/skills/parity-preflight/references/preflight-contracts.md` 执行；若子代理返回 `STATUS: AUTH_BLOCKED`，立即停止流水线。

### 步骤 4：自动探测登录鉴权 + 仓库外 Playwright 一键对拍闭环（Option B）
1. 在终端运行（自动探测项目登录方式、`sessionStorage`/`localStorage`/Cookie key、本机 Chrome/Edge 与 API 正则，写入 `.parity/e2e-auth-profile.json` 并初始化 `../parity-e2e`，**不改业务仓库 `package.json`**）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs e2e-init
   ```
2. 派发独立 `runSubagent`，严格按 `.github/skills/parity-preflight/references/preflight-e2e.md` 核对并完善 `.parity/e2e-auth-profile.json`（如 `readySelector` 与定制 SSO 跳转路径，**严禁写入密码或密钥**），并向 `../parity-e2e/parity-e2e.spec.ts` 生成 5~10 条真实 P0 语义用例。
3. **直接一键运行全自动黑盒对拍**（自动安装 `@playwright/test` 至 `../parity-e2e`、自动起停老新本地服务、仅在需要登录且无认证态或跳登录页时自动弹出本机浏览器等用户登录一次后自动续跑，并自动将 `localhost:3000` 的 `localStorage` 与 `sessionStorage` 跨端口同步到 `localhost:5173`）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs e2e-run
   ```
4. **按退出码自动闭环**：
   - **退出码 `0`**：黑盒双端对拍全绿通过！进入步骤 5。
   - **退出码 `2`**：读取 `.parity/e2e-report.md`，派发修复子代理（以 `../legacy-ref` 为唯一基准 + 定向单测 + 自适应提交；若返回 `STATUS: AUTH_BLOCKED` 立即熔断停机），然后重跑 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run --mode verify`（最多自动修复 2 轮）。
   - **退出码 `4`**：老/新本地服务未能自动启动（如老 React 14 项目需要特定旧版 Node），用 1 行提示用户手动启动对应端口服务后回复继续，随后重新运行 `parity.mjs e2e-run`。

### 步骤 5：复扫收官并输出终检战报
1. 再次运行：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs preflight && node .github/skills/migrate-core/scripts/parity.mjs report
   ```
2. 向用户输出精简终检战报：
   - React 18 / Zustand 隐患清零前后对比（`HIGH` / `MEDIUM` 数量与修复 commit）；
   - 新增契约单测文件与发现的公式/字段偏差；
   - 自动识别的项目鉴权画像（`mechanisms` / 是否需登录 / 跨端口同步状态）与 `../parity-e2e` P0 用例对拍最终结果（`.parity/e2e-report.md`）。

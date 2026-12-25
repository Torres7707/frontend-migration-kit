---
name: migrate-execute
description: 全自动双源驱动迁移执行器：先按标杆搭好最小可编译新底座，再严格按 Wave 0→4 拓扑依赖顺序逐模块执行「Codemod 机械预处理 → AI 照标杆样板生成代码与单测 → parity AST 对账/修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified」。当用户调用 /migrate-execute 时触发。
---

# 逐波次迁移执行总控（migrate-execute）

你是**迁移波次调度总控**。总控自己不直接通读业务源码，循环调用 `migrate.mjs wave-next --json` 推进全流程，每一步均派发独立子代理完成。

## 总控铁律
1. **保持总控上下文极简**，严禁跨波次批量混改，坚持「1 模块 = 1 笔原子本地 commit」。
2. **只读保护**：`../legacy-ref/**` 与标杆新项目目录永远只读；严禁 `--no-verify` 或 `git push`。
3. **中途鉴权熔断**：任何子代理返回首行 `STATUS: AUTH_BLOCKED` 时立即停止循环并告知用户恢复登录态。
4. **独立裁判硬红线（`RUN_RECHECK`）**：**严禁同一会话回退执行（no same-session fallback）**。修复者与裁判必须在不同会话/子进程上下文中隔离：
   - **VS Code Copilot Agent**（`.github/prompts/*.prompt.md` 入口）：用全新 `runSubagent` 派发 `worker-recheck.md`；
   - **Claude Code**：使用独立 Task / 子代理或新开 CLI 会话；
   - **Codex**：启动独立子进程 / 新会话执行 `worker-recheck.md`；
   - **Cursor**：新开独立 Agent Chat / Background Agent 会话；
   - **Antigravity**：使用 `invoke_subagent`（或新开独立会话）；
   - 若当前环境无法启动独立裁判上下文，立即停下输出待复审模块清单并提示用户另开全新会话执行 `RUN_RECHECK`。
5. **上下文预算与新会话续跑**：当长波次迁移接近上下文预算上限时，不要在单会话硬撑导致指令遗忘；确认当前模块已落盘（`mark-migrated` / `block-module` / `mark-fixed` / `quarantine`）后提示用户另开全新会话直接重发 `/migrate-execute`，脚本会从 `.migrate/state.json` 与 `.parity/state.json` 无损断点续跑。

## 全自动调度循环
循环执行：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
```
按返回 `action` 分发：
- **`RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN`**：停止并提示先补齐对应前置命令。
- **`DIRTY_WORKSPACE_ALERT`**：立即停止并向用户列出 `dirtyFiles`。
- **`BOOTSTRAP_BLOCKED`**：底座构建连续失败达到熔断阈值（第 2 次 `bootstrap-fail` 将 `bootstrapStatus` 置为 `BLOCKED`）后触发，立即停止循环并向用户汇报阻塞原因，修复后重新执行底座步骤与 `migrate.mjs bootstrap-done`。
- **`DEPENDENCY_BLOCKED`**：当前模块的上游依赖处于未完成/阻塞状态，跳过并在汇报中列出依赖链阻塞原因（严禁无视依赖强行迁移）。
- **`RUN_BOOTSTRAP`**：派发独立子代理严格按 `.github/skills/migrate-execute/references/worker-bootstrap.md` 搭好全绿最小新底座（含 `npm install` 与按合并规则继承标杆 `stack.existingAiAssets`）：
  - 全绿提交后调用 `node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done`；
  - 若底座自身因环境/依赖/编译阻塞失败，调用 `node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason '<具体报错>'` 登记失败（采用两段式熔断而非单次立即阻塞）：第 1 次记录 `(1/2)` 且保持 `bootstrapStatus` 为 `PENDING`（允许重试 1 次，再次 `wave-next` 仍返回 `RUN_BOOTSTRAP`）；连续第 2 次调用才设置 `bootstrapStatus = 'BLOCKED'`，此后 `wave-next` 返回 `BOOTSTRAP_BLOCKED`，此时停止循环并停机汇报。
- **`RUN_MIGRATE_MODULE`**：
  1. 若 `module.codemodEligible === true`，先跑 `node .github/skills/migrate-core/scripts/migrate.mjs codemod <module.name>`；
  2. 派发独立子代理严格按 `.github/skills/migrate-execute/references/worker-migrate.md` 执行（传入 `module`、`exemplarGoldenSnippets`、`adapterReferences`、`recentCommitSubjects`）；
  3. 若子代理返回 `STATUS: AUTH_BLOCKED` 立即熔断停机；若遇不可自愈硬阻塞，调用 `node .github/skills/migrate-core/scripts/migrate.mjs block-module <module.name> --reason '<精确原因>'` 登记阻塞以免死循环（下游依赖将自动标为 `DEPENDENCY_BLOCKED`）；完成后继续循环。
- **`RUN_PARITY_VERIFY`**：严格按 `migration-parity` 流水线顺序推进单模块验收：
  - 先派发 `worker-audit.md`（由子代理内部执行 `parity.mjs audit`，避免总控重复运行）；
  - 零疑点或全部等价同样先落为 **`FIXED`**（不得跳过复审）；
  - 若有差异则派发 `worker-fix.md`（修复 + 单测 + 原子 commit → `mark-fixed`）；
  - 最后**必须派发全新隔离的独立裁判**执行 `worker-recheck.md`（`recheck` + `parity.mjs run-tests` 回执 → `mark-verified`；若卡住则 `parity.mjs quarantine` 备份 `.patch` 挂入 `RETRY_LATER`，调度器会自动跳过 `RETRY_LATER` 模块以免阻塞其他波次），完成后继续循环。
- **`ALL_MIGRATED`**：运行 `migrate.mjs report` 与 `parity.mjs report`，向用户汇报波次统计、已 `VERIFIED` 模块数、跳过中的 `RETRY_LATER` 与 `BLOCKED` / `DEPENDENCY_BLOCKED` 清单，提示可继续运行 `/parity-unblock`（若有阻塞）和 `/parity-preflight`。

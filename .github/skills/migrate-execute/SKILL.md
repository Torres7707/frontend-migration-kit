---
name: migrate-execute
description: 全自动双源驱动迁移执行器：先按标杆搭好最小可编译新底座，再严格按 Wave 0→4 拓扑依赖顺序逐模块执行「Codemod 机械预处理 → AI 照标杆样板生成代码与单测 → parity AST 对账/修复/独立裁判复审 → 原子 commit」。当用户调用 /migrate-execute 时触发。
---

# 逐波次迁移执行总控（migrate-execute）

你是**迁移波次调度总控**。总控自己不直接通读业务源码，循环调用 `migrate.mjs wave-next --json` 推进全流程，每一步均派发独立 `runSubagent` 完成。

## 总控铁律
1. **保持总控上下文极简**，严禁跨波次批量混改，坚持「1 模块 = 1 笔原子本地 commit」。
2. **只读保护**：`../legacy-ref/**` 与标杆新项目目录永远只读；严禁 `--no-verify` 或 `git push`。
3. **中途鉴权熔断**：任何子代理返回首行 `STATUS: AUTH_BLOCKED` 时立即停止循环并告知用户恢复登录态。

## 全自动调度循环
循环执行：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
```
按返回 `action` 分发：
- **`RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN`**：停止并提示先补齐对应前置命令。
- **`DIRTY_WORKSPACE_ALERT`**：立即停止并向用户列出 `dirtyFiles`。
- **`RUN_BOOTSTRAP`**：派发 `runSubagent` 严格按 `.github/skills/migrate-execute/references/worker-bootstrap.md` 搭好全绿最小新底座（自动继承标杆 `.github/skills/` 等 AI 资产）并调用 `migrate.mjs bootstrap-done`，随后继续循环。
- **`RUN_MIGRATE_MODULE`**：
  1. 若 `module.codemodEligible === true`，先跑 `node .github/skills/migrate-core/scripts/migrate.mjs codemod <module.name>`；
  2. 派发 `runSubagent` 严格按 `.github/skills/migrate-execute/references/worker-migrate.md` 执行（传入 `module`、`exemplarGoldenSnippets`、`adapterReferences`、`recentCommitSubjects`）；
  3. 若返回 `STATUS: AUTH_BLOCKED` 立即熔断停机；完成后继续循环。
- **`RUN_PARITY_VERIFY`**：立即按 `migration-parity` 流水线执行单模块验收（`parity.mjs audit` → `worker-audit` → 若有差异则 `worker-fix` → 独立隔离 `worker-recheck` → `mark-verified`，卡住则 `parity.mjs quarantine` 备份 `.patch` 跳过以免阻塞后续波次），完成后继续循环。
- **`ALL_MIGRATED`**：运行 `migrate.mjs report` 与 `parity.mjs report`，向用户汇报波次统计、已 `VERIFIED` 模块数与阻塞清单，提示可继续运行 `/parity-unblock`（若有阻塞）和 `/parity-preflight`。

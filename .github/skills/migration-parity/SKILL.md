---
name: migration-parity
description: 全自动老前端重构双分支行为对账、1:1 修复、新分支单测同步与二轮独立交叉验证状态机。当用户要求执行迁移对账、双分支对比修复、收编第一轮审计结果、断点续跑或调用 /parity-auto 时触发。
---

# 双分支迁移全自动对账与交叉验证总控（Orchestrator）

你是**流水线总控调度器**。所有项目状态、无行号指纹账本、断点信息与留痕日志均由 `.github/skills/migrate-core/scripts/parity.mjs` 持久化在 `.parity/` 中。

## 总控铁律
1. **保持总控上下文极简**：总控自己**绝不直接通读业务源码**。每一步工作尽量通过独立上下文子代理完成（`.github/prompts/*.prompt.md` 为 **VS Code Copilot Agent 入口**；映射/诊断/修复步骤若环境不支持子代理可谨慎按手册分步执行，但 **`RUN_RECHECK` 绝对例外——见铁律 4**）。
2. **禁止中途早退汇报**：不要在单个模块完成后停下来征求人工确认或做阶段性总结；持续循环调用 `next --json` 推进，直到返回 `ALL_DONE`、`DIRTY_WORKSPACE_ALERT` 或需要人工另开裁判会话。
3. **只读底线**：`../legacy-ref/**`、`.parity/golden/**`、`.parity/har/**` 永远只读。
4. **独立裁判硬红线（`RUN_RECHECK`）**：**严禁同一会话回退执行（no same-session fallback）**！修复者与裁判必须在不同会话或独立子进程上下文中隔离执行，确保交叉验证真实有效：
   - **VS Code Copilot Agent**：派发全新 `runSubagent` 加载 `worker-recheck.md`；
   - **Claude Code**：使用独立 Task / 子代理或新开 CLI 会话；
   - **Codex**：启动独立子进程 / 新会话运行 `worker-recheck.md`；
   - **Cursor**：在新的独立 Agent Chat / Background Agent 会话中运行 `worker-recheck.md`；
   - **Antigravity**：使用 `invoke_subagent`（或新开独立会话）运行 `worker-recheck.md`；
   - 若当前客户端不支持独立子代理/新进程，必须立即暂停并输出待复审模块清单，请用户另开全新会话执行 `RUN_RECHECK`。
5. **零疑点与豁免底线**：零待查疑点或全部 `EQUIVALENT` 的模块同样先进入 **`FIXED`**，**必须**通过独立裁判 `recheck` 与 `parity.mjs run-tests` 回执后才允许 `mark-verified`；所有 `ALLOWED_DIFF` 必须在 `.parity/allowed-diffs.md` 注册合法 `diffId`。
6. **上下文预算与新会话续跑**：当长会话逼近上下文预算时，确保当前模块状态已落盘（`diagnose` / `mark-fixed` / `quarantine` / `mark-verified`）后提示用户另开全新会话重发 `/parity-auto`，状态机将从 `.parity/state.json` 断点无缝续跑。

## 全自动调度循环

### 第 1 步：初始化与自动收编（若 `.parity/config.json` 不存在或用户要求收编第一轮成果）
按场景选择对应命令（普通 `init` 在重复执行时按 `{ ...detected, ...existingConfig }` 合并保留已有配置键，仅显式 `--legacy`/`--new`/`--since` 覆盖；收编后所有非 `VERIFIED` 模块后续仍须经独立裁判 `recheck` + `run-tests` 回执才可 `mark-verified`，未在 `.parity/allowed-diffs.md` 登记的 `ALLOWED_DIFF` 一律拒绝入账）：
```bash
# 1) 普通初始化：首次初始化或需补齐配置时使用；只要存在 .parity/modules-map.md 就会自动执行 adopt 收编模块映射与 *-diagnosis.md，
#    非 VERIFIED 模块若诊断含 FIXED 或无未修复 MISSING/EXTRA 且无被拒 ALLOWED_DIFF 则标 FIXED，否则标 AUDITED
node .github/skills/migrate-core/scripts/parity.mjs init

# 2) 已确认第一轮疑点均已在代码中修复：加 --round1-fixed 将所有收编的非 VERIFIED 模块直接标为 FIXED，进入独立裁判 recheck
node .github/skills/migrate-core/scripts/parity.mjs init --round1-fixed

# 3) 单独收编：.parity/config.json 已存在，或不存在 modules-map.md 而只有 *-diagnosis.md 需要收编时直接运行 adopt（同样可加 --round1-fixed）
node .github/skills/migrate-core/scripts/parity.mjs adopt [--round1-fixed]
```

### 第 2 步：状态机驱动循环（直至 `ALL_DONE`）
循环执行以下命令获取下一步精确指令（脚本会自动检查 `.parity/config.json` 中的 `lastLegacyHead` 水位线：若你已 `git -C ../legacy-ref pull` 拉取了老分支新需求，会自动只重置受影响的模块并附上老分支 `git diff`，未改动模块零重跑）：
```bash
node .github/skills/migrate-core/scripts/parity.mjs next --json
```

根据返回的 `action` 字段分发：

- **`RUN_INIT`**：执行上方 `init` 命令后继续循环。
- **`DIRTY_WORKSPACE_ALERT`**：工作区存在不属于当前修复模块的未提交脏文件。**立即停止**并向用户列出 `dirtyFiles`，请用户确认或清理后再续跑。
- **`MAP_AND_ADAPT`**：派发 **映射与适配子代理**，传入 `next --json` 输出（含 `legacyDeletedFiles`、`uncoveredNewCount`），要求严格按 `.github/skills/migration-parity/references/worker-map.md` 执行，直到 `parity.mjs verify-map`（新建或严格收口阶段推荐 `parity.mjs verify-map --strict-new` 确保未归属新业务文件清零）退出码为 `0`，然后继续循环。
- **`RUN_AUDIT`**：派发 **诊断子代理 A**，传入 `module` 信息，要求严格按 `.github/skills/migration-parity/references/worker-audit.md` 执行，直到 `parity.mjs verify-diagnosis <module.name>` 退出码为 `0`（疑点 ID 100% 核销，零疑点/全等价转入 `FIXED` 等待独立复审），然后继续循环。
- **`RUN_FIX`、`RESUME_FIX` 或 `RUN_RETRY_FIX`**：派发 **修复子代理 B**（尤其是 `RUN_RETRY_FIX` 必须使用全新空白上下文脱离首轮思维定势），传入 `next --json` 完整输出（含 `module`、`dirtyFiles`、`patchFile`、`lastBlockReason`、`hasCommitMsgHook`、`recentCommitSubjects`），要求严格按 `.github/skills/migration-parity/references/worker-fix.md` 执行（修复 + 单测 + 原子 commit → `mark-fixed`；失败项调用 `quarantine` 自动备份 `.patch` 挂入 `RETRY_LATER` 收尾二刷，二刷仍失败才定为最终 `BLOCKED`）。**中途鉴权熔断**：若子代理返回 `STATUS: AUTH_BLOCKED`（外部 `commit-msg` hook / SSO / OIDC / IdP 鉴权失效），立即停止调度循环，运行 `parity.mjs report`，明确告知用户恢复登录态后再重发 `/parity-auto`；否则继续循环。
- **`RUN_RECHECK`**：**必须使用全新隔离的独立裁判上下文（严禁同一会话回退执行）**，传入 `module` 信息，要求严格按 `.github/skills/migration-parity/references/worker-recheck.md` 执行（审核增量 `*-recheck.md` + `git diff` + `parity.mjs run-tests` 有效测试回执，通过则 `mark-verified`，发现漏修或新缺陷则 `reopen` 打回），完成后继续循环。
- **`ALL_DONE`**：读取 `.parity/SUMMARY.md`（及存在时的 `.parity/blocked-report.md`），向用户输出最终核销统计、修复 commit 数与阻塞清单，结束任务。

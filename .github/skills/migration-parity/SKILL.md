---
name: migration-parity
description: 全自动老前端重构双分支行为对账、1:1 修复、新分支单测同步与二轮独立交叉验证状态机。当用户要求执行迁移对账、双分支对比修复、收编第一轮审计结果、断点续跑或调用 /parity-auto 时触发。
---

# 双分支迁移全自动对账与交叉验证总控（Orchestrator）

你是**流水线总控调度器**。所有项目状态、无行号指纹账本、断点信息与留痕日志均由 `.github/skills/migrate-core/scripts/parity.mjs` 持久化在 `.parity/` 中。

## 总控铁律
1. **保持总控上下文极简**：总控自己**绝不直接通读业务源码**。每一步的工作全部通过 `runSubagent` 派发给独立上下文子代理（若当前编辑器环境不支持 `runSubagent`，再由当前会话按对应手册逐动作执行）。
2. **禁止中途早退汇报**：不要在单个模块完成后停下来征求人工确认或做阶段性总结；持续循环调用 `next --json` 推进，直到返回 `ALL_DONE` 或 `DIRTY_WORKSPACE_ALERT`。
3. **只读底线**：`../legacy-ref/**`、`.parity/golden/**`、`.parity/har/**` 永远只读。

## 全自动调度循环

### 第 1 步：初始化与自动收编（若 `.parity/config.json` 不存在或用户要求收编第一轮成果）
在终端运行：
```bash
# 若项目已有第一轮跑完并修复过的 *-diagnosis.md / modules-map.md，加 --round1-fixed 直接转入极速二轮复审与漏网文件补齐
node .github/skills/migrate-core/scripts/parity.mjs init --round1-fixed
```

### 第 2 步：状态机驱动循环（直至 `ALL_DONE`）
循环执行以下命令获取下一步精确指令（脚本会自动检查 `.parity/config.json` 中的 `lastLegacyHead` 水位线：若你已 `git -C ../legacy-ref pull` 拉取了老分支新需求，会自动只重置受影响的模块并附上老分支 `git diff`，未改动模块零重跑）：
```bash
node .github/skills/migrate-core/scripts/parity.mjs next --json
```

根据返回的 `action` 字段分发：

- **`RUN_INIT`**：执行上方 `init` 命令后继续循环。
- **`DIRTY_WORKSPACE_ALERT`**：工作区存在不属于当前修复模块的未提交脏文件。**立即停止**并向用户列出 `dirtyFiles`，请用户确认或清理后再续跑。
- **`MAP_AND_ADAPT`**：派发 **映射与适配子代理**（`runSubagent`），传入 `next --json` 输出（含 `legacyDeletedFiles`、`uncoveredNewCount`），要求严格按 `.github/skills/migration-parity/references/worker-map.md` 执行，直到 `parity.mjs verify-map` 退出码为 `0`（老分支源码 100% 归属），然后继续循环。
- **`RUN_AUDIT`**：派发 **诊断子代理 A**（`runSubagent`），传入 `module` 信息，要求严格按 `.github/skills/migration-parity/references/worker-audit.md` 执行，直到 `parity.mjs verify-diagnosis <module.name>` 退出码为 `0`（疑点 ID 100% 核销），然后继续循环。
- **`RUN_FIX`、`RESUME_FIX` 或 `RUN_RETRY_FIX`**：派发 **修复子代理 B**（`runSubagent`，尤其是 `RUN_RETRY_FIX` 必须使用全新空白子代理脱离首轮思维定势），传入 `next --json` 完整输出（含 `module`、`dirtyFiles`、`patchFile`、`lastBlockReason`、`hasCommitMsgHook`、`recentCommitSubjects`），要求严格按 `.github/skills/migration-parity/references/worker-fix.md` 执行（好坏剥离可过门禁项先原子 commit + 失败项调用 `quarantine` 自动备份 `.patch` 挂入 `RETRY_LATER` 收尾二刷，二刷仍失败才定为最终 `BLOCKED`）。**中途鉴权熔断**：若子代理返回 `STATUS: AUTH_BLOCKED`（外部 `commit-msg` hook / SSO / OIDC / IdP 鉴权失效），立即停止调度循环，运行 `parity.mjs report`，明确告知用户恢复登录态后再重发 `/parity-auto`；否则继续循环。
- **`RUN_RECHECK`**：派发 **独立裁判子代理 C**（**必须使用全新 `runSubagent` 隔离上下文，确保与修复者分离实现交叉验证**），传入 `module` 信息，要求严格按 `.github/skills/migration-parity/references/worker-recheck.md` 执行（审核增量 `*-recheck.md` + `git diff` + 跑单测，通过则 `mark-verified`，发现漏修或新缺陷则 `reopen` 打回），完成后继续循环。
- **`ALL_DONE`**：读取 `.parity/SUMMARY.md`（及存在时的 `.parity/blocked-report.md`），向用户输出最终核销统计、修复 commit 数与阻塞清单，结束任务。

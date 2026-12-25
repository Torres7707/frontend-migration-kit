---
name: parity-auto
agent: agent
description: "[VS Code Copilot Agent 入口] 一键启动或断点续跑双分支迁移全自动对账、1:1修复、单测同步与独立交叉验证流水线（基于 migration-parity Skill）"
argument-hint: [可选: 补充说明，如“首次运行并收编第一轮成果”或直接留空自动续跑]
---

请立即加载并严格遵循 `.github/skills/migration-parity/SKILL.md` 中的总控规程启动全自动状态机循环：
1. 按初始化与第一轮成果收编场景选择命令：若 `.parity/config.json` 尚未初始化，运行普通 `node .github/skills/migrate-core/scripts/parity.mjs init`（重复执行时按 `{ ...detected, ...existingConfig }` 合并保留已有配置键，仅显式 `--legacy`/`--new`/`--since` 覆盖；只要 `.parity/modules-map.md` 存在就会自动调用 `adopt` 收编模块映射与 `*-diagnosis.md`，将非 `VERIFIED` 模块按诊断内容标为 `FIXED` 或 `AUDITED`，无需 `--round1-fixed`）；若 `.parity/config.json` 已存在而只需收编 `modules-map.md`（或不存在 `modules-map.md` 仅有 `*-diagnosis.md`），直接运行 `node .github/skills/migrate-core/scripts/parity.mjs adopt`；**仅当确认第一轮疑点已在代码中修复完毕**、希望把所有非 `VERIFIED` 收编模块直接标为 `FIXED` 进入独立裁判 `recheck` 时，才使用 `node .github/skills/migrate-core/scripts/parity.mjs init --round1-fixed` 或 `node .github/skills/migrate-core/scripts/parity.mjs adopt --round1-fixed`（仍需独立裁判 `recheck` + `run-tests` 后方可 `mark-verified`，未在 `allowed-diffs.md` 登记的 `ALLOWED_DIFF` 仍被拒绝入账）；
2. 循环运行 `node .github/skills/migrate-core/scripts/parity.mjs next --json`，按返回的 `action` 与 `referenceDoc` 使用独立 `runSubagent` 持续推进 `3 → 2 → 1` 层级的映射、诊断、1:1 修复 + 单测 + 原子 commit → `mark-fixed` → 独立裁判 `recheck` → `mark-verified`（**`RUN_RECHECK` 严禁同一会话回退执行**），直至 `ALL_DONE` 输出 `.parity/SUMMARY.md` 复盘总结（或遇 `DIRTY_WORKSPACE_ALERT` 阻断）；
3. **上下文预算管理**：若长会话逼近上下文上限，在当前模块落盘后停下并提示用户另开全新会话重发 `/parity-auto` 从 `.parity/state.json` 断点无缝续跑。

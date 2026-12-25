---
name: parity-auto
agent: agent
description: 一键启动或断点续跑双分支迁移全自动对账、1:1修复、单测同步与独立交叉验证流水线（基于 migration-parity Skill）
argument-hint: [可选: 补充说明，如“首次运行并收编第一轮成果”或直接留空自动续跑]
---

请立即加载并严格遵循 `.github/skills/migration-parity/SKILL.md` 中的总控规程启动全自动状态机循环：
1. 若 `.parity/config.json` 尚未初始化（或当前项目存在第一轮遗留的 `.parity/modules-map.md` / `*-diagnosis.md` 尚未收编进 `.parity/state.json`），先运行 `node .github/skills/migrate-core/scripts/parity.mjs init --round1-fixed` 无缝收编第一轮成果；
2. 循环运行 `node .github/skills/migrate-core/scripts/parity.mjs next --json`，按返回的 `action` 与 `referenceDoc` 使用 `runSubagent`（独立隔离上下文）持续推进 `3 → 2 → 1` 层级的映射、诊断、1:1 修复+单测+原子 commit、以及独立裁判二轮交叉复审（`recheck`），不要在中途停下做阶段性汇报，直至 `ALL_DONE` 输出 `.parity/SUMMARY.md` 复盘总结（或遇 `DIRTY_WORKSPACE_ALERT` 阻断）。

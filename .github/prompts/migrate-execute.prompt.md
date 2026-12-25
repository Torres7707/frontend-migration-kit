---
name: migrate-execute
agent: agent
description: "[VS Code Copilot Agent 入口] 按标杆搭最小可编译新底座，并严格按 Wave 0→4 拓扑依赖逐模块自动迁移 + parity 独立交叉验证封板"
---

请立即加载并严格遵循 `.github/skills/migrate-execute/SKILL.md` 启动 `migrate.mjs wave-next --json` 调度循环，完成底座搭建（含 `npm install`）、Codemod 预处理、按标杆迁移与每模块「`worker-audit` → 修复 + 单测 + 原子 commit → `mark-fixed` → 独立裁判 `recheck` → `mark-verified`」闭环（支持 `BOOTSTRAP_BLOCKED` / `DEPENDENCY_BLOCKED` / 跳过 `RETRY_LATER`，遇 `STATUS: AUTH_BLOCKED` 立即熔断停机，`RUN_RECHECK` 严禁同一会话回退执行）。

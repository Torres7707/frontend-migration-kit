---
name: migrate-execute
agent: agent
description: 按标杆搭最小可编译新底座，并严格按 Wave 0→4 拓扑依赖逐模块自动迁移 + parity 独立交叉验证封板
---

请立即加载并严格遵循 `.github/skills/migrate-execute/SKILL.md` 启动 `migrate.mjs wave-next --json` 调度循环，完成底座搭建、Codemod 预处理、按标杆迁移与每模块 `parity.mjs` 独立复审闭环（遇 `STATUS: AUTH_BLOCKED` 立即熔断停机）。

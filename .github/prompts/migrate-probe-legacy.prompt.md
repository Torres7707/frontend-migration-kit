---
name: migrate-probe-legacy
agent: agent
description: "[VS Code Copilot Agent 入口] 只读探测待升级重构老项目（React/Vue/Open-WC），生成 import 依赖 DAG、Wave 0→4 波次、循环依赖与鉴权画像"
argument-hint: [老项目路径，默认 ../legacy-ref]
---

请立即加载并遵循 `.github/skills/migrate-probe-legacy/SKILL.md` 执行老项目探测与拓扑分析，输出 `.migrate/legacy-profile.json` 与 `.migrate/legacy-summary.md`。

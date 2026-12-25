---
name: parity-unblock
agent: agent
description: "[VS Code Copilot Agent 入口] 一键全自动清理所有 BLOCKED 模块（自动过滤已 VERIFIED 记录、先排环境与共性底座、再按补丁快清到复杂攻坚逐个封板）"
---

请立即加载并严格遵循 `.github/skills/parity-unblock/SKILL.md` 中的清障流程：
1. 先运行 `node .github/skills/migrate-core/scripts/parity.mjs unblock-plan --json` 自动去重并生成实时清障队列；
2. 派发独立 `runSubagent` 完成环境/hook 鉴权预检与共性底座清理（严禁 `--no-verify`）；
3. 按「补丁快清 → 共享单测受累 → 复杂硬骨头」队列逐个自动解封、按仓库提交规范本地 commit（严禁 `git push`）并经全新隔离的独立裁判 `worker-recheck.md` 交叉复审封板（严禁同一会话回退），最后输出 `.parity/SUMMARY.md` 战报。

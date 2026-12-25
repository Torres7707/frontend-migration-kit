---
name: migrate-plan
description: 比对标杆新项目画像与老项目依赖 DAG 画像，生成不可违背的双源迁移蓝图合同（依赖替换、高风险老包一次性拍板、公共组件复用映射、策略选择与 Wave 0→4 迁移顺序）。当用户调用 /migrate-plan 时触发。
---

# 双源比对与迁移蓝图规划器（migrate-plan）

## 执行步骤
1. 运行蓝图生成命令（默认 `strict-parity` 1:1 等价模式 + `auto` 策略判定；若产品明确允许新需求变更可传 `--mode spec-guided`）：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs plan --mode strict-parity --strategy auto
   ```
2. 读取 `.migrate/migration-blueprint.md` 与 `.migrate/migration-blueprint.json`。
3. 重点核查并向用户**一次性集中确认**以下 3 项（避免迁移途中反复停下问）：
   - `riskyLegacyPackages`：标杆新项目未安装的高风险/独有老依赖（保留兼容 / 替换为哪家 / 移除）；
   - `cycles`：若存在循环依赖，确认先拆哪个公共接口/常量文件；
   - `componentReuseMap`：标为 **`REUSE_CANDIDATE`** 的高频公共组件**必须先完成 `props` / `events` / `slots` 契约核验**；仅当 `contractVerified === true` 时才标记为 **`REUSE_EXEMPLAR_COMPONENT`** 强制复用，否则归入 `MIGRATE_IN_WAVE_3` 自主迁移。
4. 将用户拍板结果写入 `.migrate/migration-blueprint.json`（及任何获准行为变更写入 `.parity/allowed-diffs.md`），提示下一步直接发 `/migrate-execute` 开始自动搭底座与逐波次迁移。

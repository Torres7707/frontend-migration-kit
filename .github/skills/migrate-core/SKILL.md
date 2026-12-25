---
name: migrate-core
description: 前端双源驱动全生命周期升级重构套件总入口（React / Vue / Open Web Components）。串联标杆新项目探测、老项目依赖 DAG 探测、双源迁移蓝图、Wave 0→4 逐波次迁移与 parity 验收闭环。
---

# frontend-migration-kit 总览（migrate-core）

核心公式：**`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

## 前置条件：TypeScript 与 `PARITY_TS_PATH`
- 本套件 `.github/` 脚本保持 100% 零第三方运行时依赖，AST 解析按需加载业务项目的 `typescript`；
- 请先在目标新项目执行 `npm install`（确保 `node_modules/typescript` 可用），或设置环境变量 `PARITY_TS_PATH=<typescript 模块路径>`（切勿将个人本机绝对路径写入仓库文件）。

## 完整 6 阶段流水线
1. **`/migrate-probe-exemplar`**：只读探测已知标杆新项目（支持主标杆 + 补充范本），学技术栈、自定义基类/私有组件标签前缀、单测框架、可继承 AI Skills（`stack.existingAiAssets`）与 Golden 写法样板（`goldenSnippets` / `extraSnippets`）→ `.migrate/exemplar-profile.json`
2. **`/migrate-probe-legacy`**：只读探测待迁移老项目 `../legacy-ref`，建静态依赖图 DAG、识别循环依赖与公共组件、切出 Wave 0→4 波次（可选动刀前先录老分支 P0 E2E 金标准）→ `.migrate/legacy-profile.json`
3. **`/migrate-plan`**：双源比对生成不可违背的迁移蓝图合同（依赖替换、高风险老包一次性拍板、组件复用映射与 `REUSE_CANDIDATE` 契约校验、并行/原地策略）→ `.migrate/migration-blueprint.md`
4. **`/migrate-execute`**：按标杆搭最小可编译新底座（`typecheckCmd + test + build` 全绿）→ Wave 0→4 逐模块走「Codemod 机械预处理 → AI 照样板生成代码与单测 → `parity.mjs` AST 对账 → 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified」
5. **`/parity-unblock`**：一键清零剩余 `BLOCKED` / `RETRY_LATER` 模块（鉴权熔断、定向单测防连坐）
6. **`/parity-preflight`**：多栈运行时反模式体检（React / Vue 3 / Open-WC，支持 `--stack react|vue|openwc|all`）+ 契约单测 + 仓库外 Playwright `e2e-run` 一键黑盒验收

*(如项目已重构完毕只需做双分支对账修复，可直接跳过 1~4，运行 `/parity-auto`。)*

## 底层双 CLI
- 迁移编排：`node .github/skills/migrate-core/scripts/migrate.mjs`
- 行为对账与黑盒终检：`node .github/skills/migrate-core/scripts/parity.mjs`

## 技术栈适配器参考手册
- React：`references/adapters-react.md`
- Vue：`references/adapters-vue.md`
- Open Web Components：`references/adapters-openwc.md`

# CHANGELOG

## [v1.0.0] - 2026-12-25 — 双源驱动前端升级重构全生命周期套件首发

从 `copilot-migration-parity`（`v2.5.1`）演进扩展为独立开源仓库 `frontend-migration-kit`，保留原仓库继续服务存量对账项目，并在本仓库构建覆盖 **React / Vue / Open Web Components**（重点支持 **`Vue → Open-WC`** 与 **`React → Open-WC`**）的零依赖模块化套件。

### 新增能力
1. **模块化零依赖引擎（`.github/skills/migrate-core/scripts/lib/`）**：
   - `fs-git.mjs`：跨平台工具、`.vue`/`.js`/`.jsx`/`.ts`/`.tsx` 统一文件遍历、TS 按需解析与提交规范探测；
   - `vue-sfc.mjs`：零依赖 `.vue` SFC `<script>`/`<template>`/`<style>` 拆块器、Vuex 状态动作提取与 4 条 Vue 3 运行时体检规则；
   - `openwc-ast.mjs`：Open-WC / Lit `html\`...\`` 模板条件提取、`CustomEvent` 副作用识别、定制基类/标签前缀探测与 5 条 Open-WC/Lit 运行时体检规则；
   - `stack-detect.mjs`：自动识别 React / Vue / Open-WC / Vanilla、状态/路由/样式、`@web/test-runner` / Vitest / Jest 及可继承 AI 资产；
   - `dep-graph.mjs`：静态 `import/require` 依赖 DAG 构建、Tarjan 循环依赖检测、公共复用组件识别与 `Wave 0 → 4` 可编译拓扑排序；
   - `exemplar-prober.mjs` / `legacy-prober.mjs` / `blueprint.mjs` / `codemod.mjs`：双源只读探测（支持主标杆 + 补充范本、严格跳过 `.env*`）、迁移蓝图合同生成与纯逻辑模块 CJS→ESM 确定性搬运。
2. **新增 4 个前置与迁移 Skill（配齐斜杠入口与适配手册）**：
   - `/migrate-probe-exemplar`：学习标杆新项目的定制基类、私有标签前缀、单测与现有 Skills，挑选 Golden Few-Shot 写法样板；
   - `/migrate-probe-legacy`：探测待迁移老项目业务规模、DAG 波次、循环依赖与鉴权信号；
   - `/migrate-plan`：双源比对输出依赖替换表、高风险老包拍板清单与公共组件复用映射；
   - `/migrate-execute`：搭最小全绿新底座并按 `Wave 0 → 4` 逐模块迁移，自动桥接 `parity.mjs` 执行独立交叉复审封板。
3. **打包并升级 3 个存量验证 Skill（统一至 `migrate-core/scripts/parity.mjs`）**：
   - `/parity-auto`：新增 `.vue` SFC、Vuex、Open-WC `html\`...\`` 与 `CustomEvent` 双向 AST 对账，支持 `@web/test-runner`；
   - `/parity-unblock`：保留实时去重清障、断点恢复、定向单测防连坐与中途鉴权熔断；
   - `/parity-preflight`：升级支持 `--stack react|vue|openwc|all` 多栈运行时体检 + 仓库外 Playwright 一键 `e2e-run`（含鉴权画像探测与跨端口 `localStorage`/`sessionStorage` 同步）。

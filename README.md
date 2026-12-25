# frontend-migration-kit

双源驱动、零外部第三方依赖的**前端升级重构全生命周期 Agent Skills 套件**，原生覆盖 **React / Vue / Open Web Components（含基于 `open-wc` / Lit 定制的企业内部框架）**，重点打磨 **`Vue → Open-WC`** 与 **`React → Open-WC`** 两条迁移动线。

> **核心公式：`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

本仓库整合升级自 `copilot-migration-parity`（`v2.5.1`），把原本的「事后双分支对账、清障与黑盒验收」打包进后半段内核，并在前半段补齐 **标杆探测 → 老项目依赖 DAG 探测 → 双源迁移蓝图 → Wave 0→4 逐波次迁移与 Codemod** 全链路。

---

## 为什么采用“双源驱动（标杆范本 × 老业务基准）”？

1. **解决定制框架“AI 不懂规范”痛点**：公开大模型不知道你公司基于 Open Web Components 封装了什么基类、私有组件标签前缀、鉴权拦截器或 `@web/test-runner` 单测约定。`probe-exemplar` 先只读学习你做过的标杆新项目（支持主标杆 + 多个补充范本），自动提取写法样板并继承标杆已有的 `.github/skills/`。
2. **解决从 0 迁移“顺序乱、全盘红”痛点**：`probe-legacy` 扫全库 `import/require` 建静态依赖 DAG，检出循环依赖与高频公共组件，自动切成可编译拓扑波次（`Wave 0 常量工具 → Wave 1 HTTP/鉴权 → Wave 2 状态/服务 → Wave 3 公共组件 → Wave 4 页面/路由`）。
3. **解决“迁完半年才发现漏逻辑”痛点**：每迁完 1 个模块，立刻桥接 `parity.mjs` 执行 **AST 双向对账（含 `.vue` `<template>` 的 `v-if`/`v-show`、Vuex、React `connect()`、Open-WC `html\`...\`` 与 `CustomEvent`）→ 修复 → 独立裁判交叉复审 → 原子 commit**；收官前再用 `parity-preflight` 扫多栈运行时反模式并运行仓库外 Playwright 黑盒对拍。

---

## 6 步全生命周期使用指南

将本仓库的 `.github/`（及可选 `.parity/allowed-diffs.example.md`、`.vscode/settings.migration.example.json`）复制到你的**目标新项目根目录**，把老项目只读挂载到隔壁 `../legacy-ref`：

```bash
git worktree add ../legacy-ref <老项目分支名>
```

然后在支持 Agent Skills 的编辑器（VS Code Copilot Agent / Claude Code / Cursor 等）按顺序发送：

| 步骤 | 命令 | 作用 |
| --- | --- | --- |
| **1** | `/migrate-probe-exemplar` | 只读探测已知标杆新项目（主标杆 + 可选补充范本），学技术栈、Open-WC 自定义基类/标签前缀、单测框架、可继承 Skills 与 Golden 样板 → `.migrate/exemplar-profile.json` |
| **2** | `/migrate-probe-legacy` | 只读探测 `../legacy-ref`，建依赖 DAG、切 Wave 0→4 波次、标循环依赖与鉴权信号（可选动刀前先录老分支 P0 黑盒金标准） → `.migrate/legacy-summary.md` |
| **3** | `/migrate-plan` | 双源比对生成蓝图合同（依赖替换、高风险老包一次性拍板、高频公共组件复用映射、并行/原地策略） → `.migrate/migration-blueprint.md` |
| **4** | `/migrate-execute` | 搭最小全绿新底座 → Wave 0→4 逐模块「Codemod 预处理 → AI 按标杆生成代码与单测 → `parity.mjs` AST 对账/修复/独立裁判复审 → 原子 commit」 |
| **5** | `/parity-unblock` | 集中清零剩余 `BLOCKED` / `RETRY_LATER` 模块（断点续跑、鉴权熔断、定向单测防连坐） |
| **6** | `/parity-preflight` | 多栈运行时反模式体检（React / Vue 3 / Open-WC）+ 第 3/2 层契约单测 + **仓库外 Playwright `e2e-run` 一键黑盒对拍**（自动探测项目登录态并跨端口同步 Cookies/`localStorage`/`sessionStorage`，零改动业务仓库 `package.json`） |

> **已有重构完的老项目只想做对账修复？** 直接跳过 1~4，发 `/parity-auto` 即可独立运行双分支对账与交叉验证状态机。

---

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `.github/skills/migrate-core/scripts/migrate.mjs` | 双源探测、蓝图生成、Codemod 与 Wave 0→4 调度 CLI |
| `.github/skills/migrate-core/scripts/parity.mjs` | 多栈 AST 对账、状态机、清障、Preflight 与一键 Playwright `e2e-run` CLI |
| `.github/skills/migrate-core/scripts/parity-e2e.spec.ts` | 仓库外 Playwright 双端同源 HAR 回放与跨端口认证同步模板 |
| `.github/skills/migrate-core/scripts/lib/` | 9 个零外部依赖模块：`fs-git` / `vue-sfc` / `openwc-ast` / `stack-detect` / `dep-graph` / `exemplar-prober` / `legacy-prober` / `blueprint` / `codemod` |
| `.github/skills/migrate-core/references/adapters-{react,vue,openwc}.md` | 三大技术栈迁移映射与踩坑手册（零硬编码公司内部细节） |
| `.github/skills/migrate-probe-exemplar/` | 标杆新项目探测器 Skill + `/migrate-probe-exemplar` |
| `.github/skills/migrate-probe-legacy/` | 老项目业务与依赖 DAG 探测器 Skill + `/migrate-probe-legacy` |
| `.github/skills/migrate-plan/` | 双源迁移蓝图规划器 Skill + `/migrate-plan` |
| `.github/skills/migrate-execute/` | 底座搭建与 Wave 0→4 迁移执行器 Skill + `/migrate-execute` |
| `.github/skills/migration-parity/` | AST 对账、1:1 修复、单测同步与独立裁判复审 Skill + `/parity-auto` |
| `.github/skills/parity-unblock/` | 阻塞模块一键清障 Skill + `/parity-unblock` |
| `.github/skills/parity-preflight/` | 多栈提测前终检与一键 Playwright 对拍 Skill + `/parity-preflight` |
| `.vscode/settings.migration.example.json` | 推荐免值守配置（放行 `migrate.mjs`/`parity.mjs`/`web-test-runner`/`vitest related`/`jest`） |

---

## 核心 CLI 速查

### `migrate.mjs`（`node .github/skills/migrate-core/scripts/migrate.mjs`）
| 子命令 | 说明 |
| --- | --- |
| `probe-exemplar --dir <path> [--extra <p2>] [--json]` | 只读探测标杆新项目及补充范本，输出 `.migrate/exemplar-profile.json` 与 `exemplar-playbook.md` |
| `probe-legacy [--dir ../legacy-ref] [--json]` | 只读探测老项目、建全库 import DAG 与 Wave 0→4 波次 |
| `plan [--mode strict-parity\|spec-guided] [--strategy auto\|parallel-branch\|in-place] [--json]` | 双源比对生成 `.migrate/migration-blueprint.json` 与 `.md` |
| `bootstrap-done` | 校验底座工作区干净，登记 `DONE` 并自动桥接生成 `.parity/config.json` 与 `modules.json` |
| `codemod <module> [--force]` | 对纯 JS/TS 非 UI 模块执行确定性 CJS→ESM 机械转换 |
| `wave-next [--json]` | 按 Wave 0→4 与 `parity` 桥接状态调度下一步动作 |
| `start-migrate <mod>` / `mark-migrated <mod> [--new-paths a,b]` | 登记模块迁移起止并同步路径至 `.parity/modules.json` |
| `status` / `report` | 查看波次看板 / 生成 `.migrate/SUMMARY.md` |

### `parity.mjs`（`node .github/skills/migrate-core/scripts/parity.mjs`）
| 子命令 | 说明 |
| --- | --- |
| `init [--round1-fixed]` / `adopt` / `verify-map [--strict-new]` | 初始化/收编与老分支文件 100% 覆盖门禁 |
| `next [--json]` / `status` / `audit <mod>` / `diagnose` / `verify-diagnosis <mod>` | 状态机调度与多栈（React/Vue/Open-WC）双向 AST 核查 |
| `start-fix` / `mark-fixed` / `recheck` / `mark-verified [--ack-new ...]` / `reopen` | 修复、4 级 diff 极速复审与独立裁判封板 |
| `quarantine [--permanent\|--auth-blocked]` / `restore-patch` / `retry` / `unblock-plan` | 无损补丁备份隔离、鉴权熔断与实时清障计划 |
| `sync-legacy [--from <rev>]` | 老分支新增需求一键增量追平（含已删文件 diff 保留） |
| `preflight [--module <mod>] [--stack react\|vue\|openwc\|all] [--json]` | 多栈运行时反模式扫描（React 18/Zustand、Vue 3、Open-WC/Lit）与契约热点识别 |
| `e2e-init` / `e2e-run [--mode all\|auth\|record\|verify]` | 自动探测鉴权画像、在仓库外 `../parity-e2e` 自动安装并一键跑通 Playwright 双端黑盒对拍 |
| `report` | 生成 `.parity/SUMMARY.md` 量化复盘报告 |

---

## 三大技术栈原生支持矩阵

| 能力 | React | Vue (2/3) | Open Web Components (Lit/定制) |
| --- | --- | --- | --- |
| 模板与分支 AST 扫描 | JSX `&&` / `??` / 三元 | `.vue` `<template>` `v-if` / `v-else-if` / `v-show` | `html\`...\`` `when()` / `?attr=${...}` / `&&` / `??` |
| 状态/事件副作用提取 | Redux `dispatch` & `connect()` | Vuex `$store.dispatch/commit` / `mapActions` | `dispatchEvent(new CustomEvent(...))` |
| 运行时 `preflight` 体检 | 5 条 React 18 / Zustand 规则 | 4 条 Vue 3 响应性/清理/废弃 API 规则 | 5 条 Open-WC/Lit 规则（`updated` 死循环、监听泄漏、`composed` 等） |
| 定向单测识别 | Jest / Vitest | Vitest / Jest | `@web/test-runner` + `@open-wc/testing` |

---

## 跨编辑器兼容
底层全部基于开放标准 `SKILL.md` + 零依赖 Node ESM CLI：
- **VS Code Copilot**：开箱即用（`.github/skills/` + `.github/prompts/*.prompt.md`）；
- **Claude Code / Cursor / Antigravity / Codex**：直接加载对应 `.github/skills/<name>/SKILL.md` 执行即可，无需改动脚本。

## 安全与合规设计
- 全程**不读取或输出任何 `.env*` 明文密钥值**；
- 严禁 `--no-verify` 跳过仓库 `commit-msg` hook，严禁自动 `git push`；
- Playwright 严格运行在业务仓库外的独立目录 `../parity-e2e`，不污染业务仓库依赖。

## License

[MIT](./LICENSE)

# frontend-migration-kit
双源驱动、零外部第三方运行时依赖的**前端升级重构全生命周期 Agent Skills 套件**：让 AI 把老分支的业务逻辑 1:1 迁进新分支，并自动对账「漏了哪些逻辑、多写了哪些逻辑」。

> **核心公式：`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

原生覆盖 **React / Vue / Open Web Components（含基于 `open-wc` / Lit 定制的团队内部框架）**，重点打磨 **`Vue → Open-WC`** 与 **`React → Open-WC`** 两条迁移动线；整合升级自 `copilot-migration-parity`（`v2.5.1`），以 MIT 开源（见文末 License）。

**5 分钟判断适不适合你**：复制到业务项目的只有 `.github/`（以及可选的 `.vscode/settings.migration.example.json`、`.parity/allowed-diffs.example.md`），脚本 **100% 零第三方运行时依赖**；套件仓库根目录的 `package.json`（含 `typescript`）**仅供开发与自测本套件使用**。本套件在示例项目 `shop-app`（同一仓库老分支 `legacy`：React 16 + Redux + Webpack 4 → 新分支 `main`：React 18 + TS + Vite）上完成了 **6 个模块全部迁完并封板**的实跑走查（下文标「实跑走查已验证」）；Windows、Vue / Open-WC 实栈迁移、各家编辑器界面点击路径、`e2e-run` 录放与登录全链路、`/parity-unblock` 真实清障、`preflight` HIGH/MEDIUM 修复流程等**未在本次验证**，均逐条标注（完整清单见「参考区 → 本文档的验证状态」）。按源码与单测核对的行为标「按源码/单测核对」。

| 适合（什么时候用它） | 不适合 / 它不替你做什么（边界） |
| --- | --- |
| 有明确新栈标杆、要把老项目业务逻辑 1:1 迁过去的团队 | **不写业务代码**：代码与单测由 AI 助手写，本套件只负责探测、调度、对账、留痕 |
| 希望写法学新栈、老逻辑（含疑似老 bug）默认原样保留的团队 | **不做产品决策**：老分支里看起来像 bug 的行为默认 1:1 保留；要改必须走 `.parity/allowed-diffs.md` 登记 `diffId` |
| 愿意另开独立会话做交叉复审、追求可核验证据的团队 | **不替你启动服务、不替你登录**：黑盒对拍要求你自己能起老 / 新两个服务并完成登录 |
| 只做本地原子提交、严格遵守仓库门禁的团队 | **不替你 push、不替你跳过仓库门禁**：只做本地原子 commit，严禁 `git push`、严禁 `--no-verify` |
| 愿意一次性拍板依赖替换与高风险老包的负责人 | **不替你拍板高风险老包**：蓝图里列出的 `riskyLegacyPackages` 需要你一次性确认换成什么 |
**读者导航**：
- 第一次接触、想 3 分钟看到蓝图 → [3 分钟体验路径](#3-分钟体验路径)
- 准备完整迁移一个项目 → [全生命周期主线（步骤 0~8）](#全生命周期主线步骤-08) → [完整示例（`shop-app` 实跑）](#完整示例同一个仓库的老分支--新分支)
- 项目已经重构完、只想对账修差 → [已有重构完的项目：直接跑对账（`/parity-auto`）](#已有重构完的项目直接跑对账parity-auto)
- 查术语、目录、CLI 参数、报错、验证边界 → [常见卡点与报错对照表](#常见卡点与报错对照表) 与 [参考区](#参考区)

---
## 为什么需要它（双源驱动）
直接把老代码丢给 AI「翻译成新栈」，它最容易顺手「优化」——把老分支里看起来像 bug 的判断改掉、漏掉鉴权头、擅自加超时兜底。本套件采用**双源驱动**，把「写法」与「业务逻辑」拆开：
- **写法跟新栈，业务逻辑跟老代码**：**写法**学标杆新项目，**业务逻辑**以老分支为唯一标准答案。
- **自动对账，抓漏逻辑 / 多逻辑**：每个模块迁完立刻做 AST 双向对账，产出「老有新无（疑似漏逻辑）」「新有老无（疑似擅自新增）」的疑点清单，逐条核销后才允许封板。
- **独立裁判交叉复审**：修复者不能自己盖章，必须由**另一个会话 / 子代理**复审通过才能 `mark-verified`。
- **全程留痕**：每个模块的疑点、修复 commit、单测回执都落在 `.parity/` 里，最后生成量化复盘报告。
为什么偏偏是「标杆范本 × 老业务基准」这三个组合，对应三个具体痛点：

1. **解决定制框架「AI 不懂规范」痛点**：公开大模型不知道团队基于 Open Web Components 封装了什么基类、私有组件标签前缀、鉴权拦截器或 `@web/test-runner` 单测约定。`probe-exemplar` 先只读学习你做过的标杆新项目（支持主标杆 + `--extra` 多个补充范本），自动提取 7 类角色（http / auth / store / router / unitTest / page / component）的 Golden 写法样板 `goldenSnippets`（8~320 行、均值近 80 行）、`extraSnippets` 与 `customBaseClasses` / `customElementTagPrefix`，并继承标杆已有的 `.github/skills/` 等 AI 资产（`stack.existingAiAssets`）。
2. **解决从 0 迁移「顺序乱、全盘红」痛点**：`probe-legacy` 扫全库 `import` / `require`（TS AST 优先，无 `typescript` 时回退扫描；支持 `@/`、`~/` 与 tsconfig `paths` 别名）建静态依赖 DAG，用 Tarjan 强连通分量检出循环依赖与高频公共组件，自动切成可编译拓扑波次（`Wave 0 常量工具 → Wave 1 HTTP/鉴权 → Wave 2 状态/服务 → Wave 3 公共组件 → Wave 4 页面/路由`）。
3. **解决「迁完半年才发现漏逻辑」痛点**：每迁完 1 个模块，立刻桥接 `parity.mjs` 执行 **AST 双向对账（含 `.vue` `<template>` 的 `v-if` / `v-show`、Vuex `StoreDispatch`、Vue `ComponentEvent`、React `connect()`、Open-WC `html` 模板与 `CustomEvent`）→ 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified**；收官前再用 `parity-preflight` 扫多栈运行时反模式并运行仓库外 Playwright 黑盒对拍。
你和 AI、两个 CLI 怎么分工：

| 角色 | 负责什么 |
| --- | --- |
| **你** | 准备老 / 新两个代码目录；装套件并提交；拍板蓝图里的风险老包；**另开一个独立会话当裁判**；最后看报告 |
| **AI 助手** | 读 `.github/skills/*/SKILL.md` 指令，写业务代码与单测，按差异报告逐条修复 |
| **`migrate.mjs`** | 探测标杆与老项目、生成迁移蓝图、切波次、告诉你「下一步该干什么」（13 个子命令） |
| **`parity.mjs`** | AST 对账、状态机、疑点核销、单测回执、清障、提测前终检、黑盒对拍（24 个子命令） |
```mermaid
flowchart TD
    EX["标杆新项目（只读）"] --> P["双源探测 probe-exemplar / probe-legacy"]
    LG["老项目只读参考 ../legacy-ref"] --> P
    P --> BP["迁移蓝图 migration-blueprint.md（拍板风险老包）"] --> BS["新底座 bootstrap（typecheck + test + build 全绿）"] --> W["Wave 0→4 逐模块迁移（Codemod + AI 写码）"] --> PV["AST 对账与修复 mark-fixed"] --> IJ["独立裁判 recheck / mark-verified"]
    IJ -->|"reopen 打回"| PV
    IJ -->|"全部 VERIFIED"| END["unblock 清障 / preflight 终检 / 仓库外黑盒 e2e"]
```
---
## 3 分钟体验路径
目标：不改老代码、不开始大规模迁移，只跑通 **clone 套件 → 装进新项目 → 双源探测 → 看到 `.migrate/migration-blueprint.md`（含波次划分与高风险老包 `riskyLegacyPackages`）**。本节命令与输出来自 `shop-app` 实跑走查（`shop-app` 标「实跑走查已验证」；用独立标杆 `../exemplar-app` 探测未在本次验证）。完整 `.gitignore`、Vitest 范围限定、跨仓库 worktree 与步骤 4~8 见下方主线。
### 快 1：clone 套件并准备目录
```bash
node --version && git --version
git clone <本仓库地址> frontend-migration-kit
cd shop-app && git checkout main && cd ..
git -C ./shop-app worktree add ../legacy-ref legacy
```
- **应该看到**：打印 Node / git 版本（本次走查 Node v26 / npm 11 已验证；最低 Node 版本未在本次验证）；`shop-app/`、`../legacy-ref/`、`frontend-migration-kit/` 同级并排。全新空目录的新项目先在里面执行 `git init`。
- **出错怎么办**：`node` / `git` 找不到 → 先安装；`destination path ... already exists` → 已 clone 过直接用；`invalid reference: legacy` → 用 `git -C ./shop-app branch -a` 查真实分支名。
### 快 2：把套件复制进 `shop-app` 并提交
在 `shop-app/` 根目录执行（与主线步骤 2 相同）：
```bash
cd shop-app && mkdir -p .github .vscode .parity && cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json && cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md
npm install
```
同时把主线步骤 2 的 `.gitignore` 代码块追加进 `.gitignore`（至少忽略 `node_modules/`、`dist/` 和 `.migrate` / `.parity` 过程产物），然后：
```bash
git add .gitignore .github .vscode .parity/allowed-diffs.example.md
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: install frontend-migration-kit skills'
```
- **应该看到**：`guard-commit` 打印 `✅ 提交前守卫通过：暂存区与工作区均未出现内部名称清单文件，可以安全提交。`；提交后 `git status --short` 为空（探测后新增的三份 `.migrate/*.md` 报告可后续补提交，不提交也不影响运行）。
- **出错怎么办**：`guard-commit` 退出码 `2` → `git reset HEAD -- <清单文件>` 移除并停止本次提交；退出码 `3`（git 不可用等守卫失败）→ 修复 git 环境后重跑，严禁跳过。AST 扫描需要 `typescript`：确保业务项目 `npm install` 后有本地 `node_modules/typescript`，装在别处时设置 `PARITY_TS_PATH=<typescript 模块路径>`（不要把个人绝对路径写进仓库文件）。单测若扫到套件的 `parity-e2e.spec.ts` 报 `@playwright/test` 找不到，按步骤 2 限定 `test.include`。
### 快 3：双源探测
在 `shop-app/` 执行（有人工模式 stderr 清单提示；示例用目标项目自身 `--dir .` 当标杆为实跑已验证）：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs probe-exemplar --dir .
node .github/skills/migrate-core/scripts/migrate.mjs probe-legacy --dir ../legacy-ref
```
- **应该看到**：stderr 先打印 `🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json` 及新增条目提示（不会出现在 `.migrate/` 产物或 `--json` stdout 中）；stdout 打印 `✅ 标杆新项目探测完成 -> .migrate/exemplar-profile.json & .migrate/exemplar-playbook.md` 与 `✅ 老项目探测与依赖 DAG 生成完成 -> .migrate/legacy-profile.json & .migrate/legacy-summary.md`（`shop-app` 为 `技术栈: react | 文件: 6 | 模块: 6 | 循环依赖: 0`）。
- **出错怎么办**：`未找到...目录` → `--dir` 路径不存在；`技术栈: vanilla | 文件: 0` → `--dir` 指错层级或指到了 `src`（读不到 `package.json`），老项目推荐指仓库根 `../legacy-ref`。
### 快 4：生成并打开蓝图
```bash
node .github/skills/migrate-core/scripts/migrate.mjs plan --mode strict-parity --strategy auto
```
- **应该看到**：`✅ 双源迁移蓝图已生成 -> .migrate/migration-blueprint.md`，下方一行 `路线: react -> react | 策略: parallel-branch | 波次模块: 6 | 风险老包: 5`（`shop-app` 实跑值）。打开 `.migrate/migration-blueprint.md` 查看 Wave 0→4 波次、依赖替换表、`PATH_CONFLICT` 路径冲突与 `riskyLegacyPackages` 高风险老包——**换成什么新包由你一次性拍板，工具不替你决定**。
- **出错怎么办**：`--mode` 只支持 `strict-parity` / `spec-guided`，`--strategy` 支持 `auto` / `parallel-branch` / `in-place`（`auto` 在跨栈或合适场景解析为 `parallel-branch`）；未知参数报 `未知参数: --...` 并以退出码 `1` 退出（按源码/单测核对）。两个 CLI 都没有 `--help`，**不带参数运行**可打印全部子命令（退出码 `0`）。

---
## 全生命周期主线（步骤 0~8）
把上面「6 步 AI 指令」和「8 步手工 CLI」合成一条主线：每一步既可以由你在 AI 助手里发 `/slash` 指令（推荐，AI 按子代理手册写码与对账），也可以按对应步骤手工跑 CLI 调度。
约定示例项目 `shop-app`：同一个 Git 仓库两条分支——老分支 `legacy`（React 16 + Redux + Webpack 4）、新分支 `main`（React 18 + TS + Vite）。后续命令除特别说明外都在目标新项目根目录 `shop-app/` 执行。

| 阶段 | 在 AI 助手里发 | 对应主线 / 手工 CLI | 作用与关键产物 |
| --- | --- | --- | --- |
| 1 | `/migrate-probe-exemplar` | 步骤 3 `probe-exemplar --dir <标杆> [--extra <p2>]` | 只读探测主标杆与补充范本：技术栈、Open-WC 自定义基类/标签前缀、单测框架、可继承 AI 资产 `stack.existingAiAssets` 与 `goldenSnippets` / `extraSnippets` → `.migrate/exemplar-profile.json`、`exemplar-playbook.md` |
| 2 | `/migrate-probe-legacy` | 步骤 3 `probe-legacy --dir ../legacy-ref` | 只读探测老项目，建依赖 DAG、切 Wave 0→4 波次、标循环依赖与鉴权信号 → `.migrate/legacy-summary.md`；可选在动刀前用 `e2e-run --mode record` 先录老分支 P0 黑盒金标准（录放全链路未在本次验证） |
| 3 | `/migrate-plan` | 步骤 3 `plan --mode strict-parity --strategy auto` | 双源比对生成蓝图合同（依赖替换、`riskyLegacyPackages` 一次性拍板、高频公共组件 `REUSE_CANDIDATE` 契约核验、并行/原地策略）→ `.migrate/migration-blueprint.md` |
| 4 | `/migrate-execute` | 步骤 4~7 `bootstrap-done` + `wave-next` / `start-migrate` / `mark-migrated` + `parity.mjs` 对账链 | 搭最小全绿新底座 → Wave 0→4 逐模块「Codemod 预处理 → AI 按标杆写代码与单测 → AST 对账 → 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified」 |
| 5 | `/parity-unblock` | 步骤 8 `unblock-plan --json` + `retry` / `quarantine` / `restore-patch` | 集中清零剩余 `BLOCKED` / `RETRY_LATER` 模块（断点续跑、鉴权熔断、定向单测防连坐）——真实清障流程未在本次验证 |
| 6 | `/parity-preflight` | 步骤 8 `preflight [--stack ...]` + `e2e-init` / `e2e-run` | 多栈运行时反模式体检（`--stack react\|vue\|openwc\|all`）+ 第 3/2 层契约单测 + 仓库外 Playwright 一键黑盒对拍 |
| 支线 | `/parity-auto` | 见「已有重构完的项目」一节 | 跳过 1~4 的探测与波次迁移，直接独立运行双分支对账与交叉验证状态机 |
上述 `/slash` 命令加载方式：**VS Code Copilot Agent** 读 `.github/prompts/<name>.prompt.md`（如 `parity-auto.prompt.md`）；**Claude Code / Codex / Cursor / Antigravity** 直接读 `.github/skills/<name>/SKILL.md`（对账对应 `migration-parity`）。**各家助手界面里点哪里加载 prompt / skill 的具体路径未在本次验证**（本次走查直接用命令行调 CLI 验证）。
两条贯穿全程的机制（按源码与技能手册核对）：
- **AI 资产继承与复用契约**：`worker-bootstrap` 合并标杆 `stack.existingAiAssets` 时不覆盖套件自带 skills，而把标杆 `copilot-instructions.md` 内容追加到 `## Inherited Exemplar Conventions` 小节下（保留原红线段落）。蓝图对高频公共组件只给 `REUSE_CANDIDATE`（`contractVerified: false`）候选；AI 核对标杆组件 `props` / `events` / `slots` 契约后把 `contractVerified` 置为 `true` 并重新 `plan`，`decision` 才变为 `REUSE_EXEMPLAR_COMPONENT`；名字子串撞车或仅在模板里使用的外部标签不会误配，无法复用则 `MIGRATE_IN_WAVE_3`。
- **断点续跑与鉴权熔断**：迁移与对账状态持久化在 `.migrate/state.json` 与 `.parity/state.json`。上下文紧张时，先落盘当前模块状态（`mark-migrated` / `block-module` / `mark-fixed` / `quarantine`），再开新会话重发 `/migrate-execute` 即可续跑。`RETRY_LATER` 会被波次循环跳过，交由 `/parity-unblock` 或 `parity.mjs retry` 恢复；任何环节（含仓库 `commit-msg` hook 鉴权失败）遇到鉴权阻塞都立即熔断，输出 `STATUS: AUTH_BLOCKED` 并停止（`quarantine --auth-blocked` 记为 `RETRY_LATER` 且不计入普通隔离次数），交给人恢复登录。
### 步骤 0：前置准备
**做什么**：确认本机环境，把本套件仓库 clone 到目标项目同级目录，想清楚 AI 助手怎么加载套件指令。 **在哪执行**：版本号检查与 clone 在任意目录；查子命令的 CLI **必须在已装好套件的项目根目录**（或本套件仓库根目录）执行，否则会报 `Error: Cannot find module '.../.github/skills/migrate-core/scripts/migrate.mjs'`。
```bash
node --version   # 本次走查在 Node v26 / npm 11 上验证；最低支持版本未在本次验证
git --version
git clone <本仓库地址> frontend-migration-kit
# 已装好套件后，不带参数打印完整子命令列表（已验证）：
node .github/skills/migrate-core/scripts/migrate.mjs && node .github/skills/migrate-core/scripts/parity.mjs
```
- **应该看到**：两个版本号正常打印；`frontend-migration-kit/` 目录出现在当前目录。
- **看到别的说明**：`node` / `git` 找不到 → 先安装；`fatal: destination path 'frontend-migration-kit' already exists` → 已 clone 过直接用。两个 CLI **没有 `--help`**（会报 `未知参数: --help` 并以退出码 `1` 退出，按源码核对）；不带参数运行打印用法列表并以退出码 `0` 退出。
- **TypeScript 与开发依赖边界**：本套件仓库根 `package.json` 只用于自测；复制到业务仓库的 `.github/` 保持 100% 零第三方运行时依赖。AST 对账与扫描依赖目标项目的 `typescript`：先在目标新项目执行 `npm install`；若 `typescript` 装在别处，运行 CLI 前设 `PARITY_TS_PATH=<typescript 模块路径>`（查找顺序：`PARITY_TS_PATH` → 目标 cwd `package.json` 解析 → 附加目录 → 脚本自身依赖；找不到报 exit 1，按源码核对）。切勿把个人绝对路径写进仓库文件。
### 步骤 1：准备老代码和新代码
**做什么**：把新分支检出成目标新项目，把老分支挂成**同级**的只读参考目录。 **在哪执行**：仓库所在目录（示例里的 `workspace/`）。目录与仓库内外位置关系如下（`../parity-e2e` 与 `~/.frontend-migration-kit` 都在业务仓库之外，`~` 即你的主目录 `<homedir>`）：
```text
workspace/
├── shop-app/        # 目标新项目（main 分支）—— 后面所有命令都在这里执行
├── legacy-ref/      # 老分支只读参考目录（legacy 分支的 worktree）
├── exemplar-app/    # 可选：标杆新项目
├── frontend-migration-kit/  # 本套件 clone（复制 .github/ 的来源）
└── parity-e2e/      # e2e-init 默认创建的仓库外黑盒对拍目录（../parity-e2e）
~/.frontend-migration-kit/   # 业务仓库之外的内部名称清单目录（与 workspace 同级或任意非 git 目录）
```
```mermaid
flowchart LR
    subgraph WS["workspace/（同级目录）"]
        T["shop-app/（目标新项目 main）"]
        K["frontend-migration-kit/（套件 clone）"]
        E["exemplar-app/（可选标杆）"]
    end
    L["../legacy-ref/（老分支只读 worktree）"]
    PE["../parity-e2e/（仓库外黑盒对拍）"]
    NT["~/.frontend-migration-kit/（仓库外清单）"]
    K -->|"复制 .github/"| T
    E -->|"只读探测"| T
    L -->|"只读探测与 diff"| T
    T -->|"e2e-init / e2e-run"| PE
    T -.->|"探测生成清单，绝不入库"| NT
```
**命令**（同一仓库两条分支，实跑走查已验证）：
```bash
cd shop-app && git checkout main && cd ..  # 新分支：React 18 + TS + Vite 起步骨架
git -C ./shop-app worktree add ../legacy-ref legacy  # 老分支同级只读目录（工具默认路径）
```
跨仓库 / 全新仓库写法（6 步指南要求；按源码/单测核对路径约束）：
```bash
# 跨仓库：abs-legacy-ref 建议与目标同级；等价于 git -C <老项目仓库路径> worktree add ../legacy-ref <老项目分支名>
git -C <old-repo> worktree add <abs-legacy-ref> <老项目分支名>
# 同仓库也可写 git -C <目标新项目> worktree add ../legacy-ref <老分支名>；全新空目录先初始化：
git init
```
- **应该看到**：`Preparing worktree ... HEAD is now at ... legacy`；`ls` 能看到 `shop-app/` 与 `legacy-ref/` 并排。
- **看到别的说明**：
  - `fatal: invalid reference: legacy` → 老分支名不是 `legacy`，用 `git -C ./shop-app branch -a` 查真实分支名。
  - `../legacy-ref` 已存在 → 换个目录名，并在后续命令里用 `--dir` 显式指过去。
  - **还没有新分支**：在 `shop-app/` 里 `git checkout -b main` 从老分支拉一条新分支，再把骨架改成新栈（能跑通 `npm install` + `npx tsc --noEmit` + 单测 + `npm run build` 的最小骨架即可）。
  - **为什么老代码要另开目录**：工具要求老代码在**目标新项目之外**的独立目录且**只读**，放在同级还能避免老分支的 `node_modules` / 构建产物污染新项目；**不要**在目标新项目内部 `git worktree add` 老分支。
- **标杆从哪来**：标杆最好是**已经用新栈写过真实业务**的项目（示例里放 `../exemplar-app`）。暂时没有时可先拿目标新项目自己当标杆（`--dir .`）——已验证：命令能跑通，但 `goldenSnippets` 为空，`.migrate/exemplar-playbook.md` 会写「未自动匹配到样板文件，请人工指定」，需手工补写法样板。
### 步骤 2：把套件装进目标新项目
**做什么**：复制套件、补 `.gitignore`、**提交套件**，并把单测范围限定到业务源码。 **在哪执行**：目标新项目根目录（`shop-app/`）。
**命令**（实跑走查已验证）：
```bash
cd shop-app && mkdir -p .github .vscode .parity && cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json && cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md
cat >> .gitignore <<'EOF'
node_modules/
dist/
.migrate/tmp-*
.migrate/dependency-dag.json
.migrate/*-profile.json
.migrate/migration-blueprint.json
.migrate/state.json
.migrate/history.jsonl
.parity/*-audit.md
.parity/*-diagnosis.md
.parity/*-recheck.md
.parity/e2e-report.md
.parity/preflight-report.md
.parity/e2e-auth-profile.json
.parity/tmp-*
.parity/snapshots/
.parity/diagnosis/
.parity/quarantine/
.parity/har/
.parity/golden/
.parity/auth.json
.parity/auth-session.json
.neutrality-terms.local.json
neutrality-terms.json
neutrality-terms.state.json
EOF
# 显式 add（严禁 git add . / git add -A）后必须先跑 guard-commit；白名单模板建议入库
git add .gitignore .github .vscode .parity/allowed-diffs.example.md
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: install frontend-migration-kit skills'
```
上面的 `.gitignore` 只忽略过程产物，**保留了 `.parity/allowed-diffs.md`、`.parity/SUMMARY.md`、`.parity/config.json` 等需要入库或交接的文件**。图省事也可以直接忽略 `.migrate/` 和 `.parity/` 整目录（`bootstrap-done` 也会为 `.migrate/` 与 `.parity/` 自动补各自的 `.gitignore` 忽略过程文件，按源码核对），但那样 `.parity/allowed-diffs.md`（白名单差异）不会进版本管理，团队协作时不建议。另外 `.vscode/settings.migration.example.json` 复制成 `.vscode/settings.json` 后是推荐的免值守配置（放行 `migrate.mjs` / `parity.mjs` / `web-test-runner` / `vitest related` / `jest` 等白名单命令）。
- **应该看到**：`git status --short` 输出为空（工作区干净）。
- **看到别的说明**：
  - 还有 `?? .github/...`、`?? .vscode/settings.json` → 套件没提交。探测完成之后 `wave-next` 会报 `DIRTY_WORKSPACE_ALERT`（探测之前它先返回 `RUN_PROBE_EXEMPLAR`，见步骤 5）。
  - 还有 `?? .parity/allowed-diffs.example.md` → `git add` 漏了它，补上后重跑。
  - 还有 `?? node_modules/...`、`?? dist/...` → `.gitignore` 没写或没生效。
  - 探测跑完多出 `?? .migrate/exemplar-playbook.md`、`?? .migrate/legacy-summary.md`、`?? .migrate/migration-blueprint.md` → 建议一并显式 `git add` 提交便于交接；不提交也不影响工具运行（脏文件门禁会跳过 `.migrate/` 与 `.parity/`，按源码核对）。
  - `guard-commit` 退出码 `2`（命中内部名称清单文件）→ 立即执行 `git reset HEAD -- <清单文件>` 移除并**停止本次提交**；退出码 `3`（守卫自身失败，如 git 不可用）按 fail-closed 同样停止提交。
**别忘了把单测范围限定到业务源码**（已验证的坑）：套件自带的 `.github/skills/migrate-core/scripts/parity-e2e.spec.ts` 会被测试框架扫到，它依赖业务项目没装的 `@playwright/test`，整个测试套件直接变红：
```text
 ❯ .github/skills/migrate-core/scripts/parity-e2e.spec.ts (0 test)
 FAIL  .github/skills/migrate-core/scripts/parity-e2e.spec.ts
Error: Failed to load url @playwright/test (resolved id: @playwright/test)
```
改法（Vite / Vitest 为例，改完 `npx vitest run` 应恢复全绿）：
```ts
// vite.config.ts
test: { environment: 'jsdom', globals: true, include: ['src/**/*.{test,spec}.{ts,tsx}'] }
```
### 步骤 3：探测标杆与老项目，生成迁移蓝图
**做什么**：让工具读标杆学写法、读老项目建依赖 DAG，并生成双源迁移蓝图。 **在哪执行**：目标新项目根目录。
**命令**：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs probe-exemplar --dir ../exemplar-app
node .github/skills/migrate-core/scripts/migrate.mjs probe-legacy --dir ../legacy-ref
node .github/skills/migrate-core/scripts/migrate.mjs plan --mode strict-parity --strategy auto
```
**应该看到**（真实输出节选）：`probe-exemplar` / `probe-legacy` 会先往 **`stderr`** 输出本机内部名称清单提示（出现在 `✅ ...` 的 `stdout` 之前），随后再往 **`stdout`** 输出探测结果。以下 `stderr` 节选自临时目录中同名最小 `shop-app` / `legacy-ref` 实测，`stdout` 节选自 6 模块走查：
```text
# probe-exemplar --dir .（stderr 在前，stdout 在后）
🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json
   新增 1 条，当前共 1 条（仅保存在本机、仓库之外，绝不上传）
   条目（仅显示在本机终端，请勿复制到任何提交、报告或日志）：
     - shop-app
   可随时手动编辑该文件增删条目；再次探测只做并集，不会覆盖或恢复你删除的条目。
✅ 标杆新项目探测完成 -> .migrate/exemplar-profile.json & .migrate/exemplar-playbook.md
   技术栈: react | 构建: vite | 单测: vitest | 标签前缀: 无
# probe-legacy --dir ../legacy-ref（与标杆同名时新增 0 条，不打印条目列表；不同名时如 legacy-shop-app 会打印新增条目）
🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json
   新增 0 条，当前共 1 条（仅保存在本机、仓库之外，绝不上传）
   可随时手动编辑该文件增删条目；再次探测只做并集，不会覆盖或恢复你删除的条目。
✅ 老项目探测与依赖 DAG 生成完成 -> .migrate/legacy-profile.json & .migrate/legacy-summary.md
   技术栈: react | 文件: 6 | 模块: 6 | 循环依赖: 0
# plan --mode strict-parity --strategy auto
✅ 双源迁移蓝图已生成 -> .migrate/migration-blueprint.md
   路线: react -> react | 策略: parallel-branch | 波次模块: 6 | 风险老包: 5
```
清单 `stderr` 提示分两种模式（**不要混淆**，均已实跑验证）：
- **不带 `--json` 的人工模式**（本步骤使用的模式）**不是**只报数量：清单位于主目录下时打印缩写路径（`~/.frontend-migration-kit/neutrality-terms.json`）；若 `FMK_NEUTRALITY_HOME` 指向主目录之外（且在所有 git 仓库之外），首行仅打印文件名与说明（`🧾 本地内部名称清单：neutrality-terms.json（目录在本机、仓库之外；未打印绝对路径，默认位于 <homedir>/.frontend-migration-kit，可用 FMK_NEUTRALITY_HOME 指定）`），不打印绝对路径。首次生成或有新增条目时会打印条目清单及「请勿复制到任何提交、报告或日志」提示，以及手动编辑指引；再次探测若新增 `0` 条则不打印条目列表。
- **带 `--json` 的模式**才只报数量，不打印条目与路径（同样走 `stderr`，stdout 为纯 JSON）：`🧾 本地内部名称清单已更新（新增 N 条，共 M 条，仅保存在本机、仓库之外）`。`.migrate/` 产物、`history.jsonl` 与 `--json` 输出均不包含清单路径或内部域名条目（按单测核对）。
**看到别的说明**：
- `❌ 未找到标杆新项目目录: ../exemplar-app` / `❌ 未找到老项目目录: ../nope` → `--dir` 指向的目录不存在，检查路径（已验证）。没有独立标杆时把第一条命令换成 `probe-exemplar --dir .`。
- `技术栈: vanilla | 文件: 0 | 模块: 0` → 目录存在但里面没有源码或 `--dir` 指错层级。老项目**推荐指到仓库根** `../legacy-ref`（能读到 `package.json`，技术栈识别正确）；指到 `../legacy-ref/src` 也能探测成功，但读不到 `package.json`，技术栈会退化成 `vanilla`（已验证）。
- `FMK_NEUTRALITY_HOME` 指向任何 git 仓库工作树内（含 symlink 解析后的真实路径）→ 探测以退出码 `2` 直接失败且不创建目录、不写入任何文件（主目录内报错：`❌ 内部名称清单目录（~/...）位于 git 仓库工作树内，清单目录不得位于任何 git 仓库工作树内，为保证清单永不上传，已拒绝生成。请将 FMK_NEUTRALITY_HOME 移出所有 git 仓库工作树后重试。`；位于主目录外时前缀为 `❌ FMK_NEUTRALITY_HOME 指向的目录位于 git 仓库工作树内……`，绝不打印本机绝对路径），请将该环境变量改到所有 git 仓库之外后重试。
- `.migrate/exemplar-playbook.md` 里写「未自动匹配到样板文件」→ 标杆是空骨架，见步骤 1 的说明。
- 上面「应该看到」的输出节选来自 `--dir .`（目标新项目自身当标杆）；**用 `../exemplar-app` 这个推荐姿势未在本次验证**。
打开 `.migrate/migration-blueprint.md`：**`riskyLegacyPackages` 需要你一次性拍板**（换成什么新包、还是保留）。蓝图还会列出依赖映射（如 `redux` → `@reduxjs/toolkit`、`react-router-dom` / `vue-router` 按目标栈映射、`moment` → `dayjs`、`enzyme` / `@vue/test-utils` → `@web/test-runner`、`webpack` → `vite`）、`PATH_CONFLICT`（同名 `.jsx` 与 `.tsx` 映射到同一目标路径）与 `componentReuseMap`（按源码与单测核对）。重新 `plan` 会保留已 `contractVerified: true` 的条目，并把从老分支消失的模块归档到 `state.json` 的 `orphanedModules`。
### 步骤 4：搭好新底座并登记
**做什么**：让新项目骨架达到「类型检查 + 单测 + 构建全绿」并提交，然后告诉工具底座完成（可在蓝图后直接执行，无需先跑 `wave-next`，按集成测试核对）。 **在哪执行**：目标新项目根目录。
**命令**（`shop-app` 实跑走查已验证）：
```bash
npm install && npx tsc --noEmit
npx vitest run && npm run build
git add package.json package-lock.json tsconfig.json vite.config.ts index.html src
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: bootstrap new stack skeleton'
node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done
```
**应该看到**：
```text
✅ 新底座已登记 DONE，并已自动桥接生成 .parity/config.json 与 .parity/modules.json！
```
`bootstrap-done` 会自动桥接：为 `.migrate/` 和 `.parity/` 补 `.gitignore`（若不存在）；生成 `.parity/config.json`（写入 `lastLegacyHead` 与探测到的 `unitTest`，**保留**你预先手写的已有配置项，按单测核对）、`.parity/project-rules.json`（默认 `adapted: false` 与默认 `authRoutePatterns`）并合并 `.parity/modules.json`（不凭空插入尚不存在的 `newPaths` 幻影模块）。
**看到别的说明**：
```text
❌ 底座仍有未提交文件，请先提交全绿底座后再调用 bootstrap-done:
   -  M vite.config.ts
   ?? dist/index.html
   ?? src/smoke.test.ts
```
（退出码 2）→ 底座没提交干净：把改动和新增文件显式 `git add` + commit 后重跑；`dist/` 忘了忽略就先补 `.gitignore`。
- 底座实在搭不起来：`node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason '<原因>'` 登记失败（未在本次走查触发，**按源码/单测核对**）：**第 1 次失败只累加 `bootstrapFailCount`（1/2），状态保持 `PENDING` 继续重试；第 2 次失败才置 `bootstrapStatus = 'BLOCKED'`**（输出 `⚠️ 底座失败已记录 (N/2) | 状态: ... | 原因: ...`），此后 `wave-next` 返回 `BOOTSTRAP_BLOCKED`。`block-module <mod> --reason '<原因>'` 则把指定模块直接标为 `BLOCKED` 并记录原因，避免卡死波次循环。
- `guard-commit` 退出码 `2`（命中清单文件）→ 执行 `git reset HEAD -- <清单文件>` 移除并停止提交；退出码 `3`（守卫自身失败）同样停止提交。
### 步骤 5：迁移第一个模块
**做什么**：按波次顺序领一个模块，能机械搬运的先搬，剩下交给 AI 写代码与单测。 **在哪执行**：目标新项目根目录。
迁移顺序严格沿依赖 DAG 的 5 个波次推进（跨波次依赖会把下游模块抬升到更高 `effectiveWave`，见 `dep-graph.mjs`）：
```mermaid
flowchart LR
    W0["Wave 0 常量/工具（Layer 3）"] --> W1["Wave 1 HTTP/鉴权（Layer 3）"] --> W2["Wave 2 状态/服务（Layer 2）"] --> W3["Wave 3 公共组件（Layer 1）"] --> W4["Wave 4 页面/路由（Layer 1）"]
```
**命令**（实跑走查已验证）：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs status  # 波次看板
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json  # 现在该干什么
node .github/skills/migrate-core/scripts/migrate.mjs start-migrate constants-api  # 换成返回的 module.name
node .github/skills/migrate-core/scripts/migrate.mjs codemod constants-api  # 可选：Wave 0 纯逻辑 CJS→ESM
# AI 对照老实现与标杆写代码/单测；显式 add → guard-commit（退出 2/3 均停止）→ 本地原子 commit：
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
node .github/skills/migrate-core/scripts/migrate.mjs mark-migrated constants-api
```
`worker-migrate` 标准动作（AI 执行 `/migrate-execute` 时自动遵循）：`start-migrate` → 读 `adapterReferences`、`goldenSnippets` / `extraSnippets` 与模块 `signals` → 检查 `REUSE_CANDIDATE` 组件契约 → 按 `module.oldPaths` 1:1 迁移逻辑与单测（禁用 `skip`、禁 mock 被测函数本身、要求通过数 > 0）→ 跑 `typecheckCmd`、定向单测与 `build` 全绿 → 显式 `git add` + `guard-commit` + 遵循 `recentCommitSubjects` 风格的**本地原子 commit（1 模块 = 1 笔原子本地 commit）** → `mark-migrated [--new-paths a,b]`（或失败用 `block-module --reason`）。`wave-next` 返回的 `RUN_MIGRATE_MODULE` 还会带 `exemplarExtraSnippets`、`hasCommitMsgHook`、`recentCommitSubjects` 等字段（按源码核对）。
**应该看到**（真实输出节选）：
```text
🚧 [constants-api] 已标记为 MIGRATING (Wave 0)
✅ [constants-api] Codemod 预处理完成: 自动搬运 1 个纯逻辑文件 | 跳过已存在 0 个 | 需 AI 语义迁移 0 个
✅ [constants-api] 已标记为 MIGRATED，并已同步至 .parity/modules.json，下一步进入 parity 校验！
```
`wave-next --json` 会明确告诉你下一步是什么，并带上 `referenceDoc`（该读哪份子代理手册）。已验证会出现的 `action`（按流程顺序）：

| `action` | 含义 | 怎么办 |
| --- | --- | --- |
| `RUN_PROBE_EXEMPLAR` | 还没探测标杆（**探测门禁优先于脏工作区门禁**，所以装完套件第一次跑就是它） | 回步骤 3 跑 `probe-exemplar` |
| `RUN_PROBE_LEGACY` | 标杆探测完了，老项目还没探测 | 回步骤 3 跑 `probe-legacy` |
| `RUN_PLAN` | 两侧都探测完了，蓝图还没生成 | 回步骤 3 跑 `plan` |
| `DIRTY_WORKSPACE_ALERT` | 工作区有未提交 / 未忽略文件 | 提交或补 `.gitignore` 后重跑 |
| `RUN_BOOTSTRAP` | 底座还没登记 | 回步骤 4 搭底座 + `bootstrap-done` |
| `RUN_MIGRATE_MODULE` | 领一个模块迁移 | 上面的 `start-migrate` 流程 |
| `RUN_PARITY_VERIFY` | 模块迁完了，该对账 | 步骤 6 |
| `ALL_MIGRATED` | 全部模块迁完并封板 | 步骤 7 出报告 |
（另有两个异常态：`BOOTSTRAP_BLOCKED` 底座两次失败登记了 `BLOCKED`、`DEPENDENCY_BLOCKED` 上游模块没封板。）
**看到别的说明**：
- `❌ Module "store-cart" is not eligible for codemod (requires codemodEligible === true && wave === 0).`（退出码 1，按源码核对末尾句号）→ **正常**：`codemod` 只服务 `codemodEligible === true` 且 `wave === 0`（`effectiveWave === 0` 且无 UI 语法、无框架 import，含 `lit-element`/`lit-html`/`react-dom`/`next`/`nuxt` 也算框架代码）的纯逻辑模块，只转换安全顶层 CJS→ESM（`__dirname` / `require.resolve` / 混用 `exports` 等不安全模式跳过留给 AI），`--force` 覆盖已存在文件、`--dry-run` 只预览。不合格模块直接由 AI 写。
- `❌ DEPENDENCY_BLOCKED: 模块 [pages-cartpage] 的前置依赖尚未 VERIFIED: comp-cartitem`（退出码 2，已验证）→ **正常**：上游模块哪怕已 `MIGRATED` / `FIXED` 但未独立封板 `VERIFIED` 都会拦住下游，按 `wave-next` 顺序来。若模块处于 `BLOCKED` 或 `RETRY_LATER`，`wave-next` 会跳过它继续调度其他可跑模块；若无模块可跑则返回 `DEPENDENCY_BLOCKED`。
- `DIRTY_WORKSPACE_ALERT` → 工作区有未提交 / 未忽略的文件，先提交或补 `.gitignore`（探测没做完之前不会报这个，而是报 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN`）。
- 由 `/migrate-execute` 自动跑对账时：收到 `RUN_PARITY_VERIFY` 会依次派发 `worker-audit` →（有差异时）`worker-fix` → **全新隔离会话的** `worker-recheck`；卡死时才用 `parity.mjs quarantine` 隔离（`quarantine` 真实场景未在本次验证）。
### 步骤 6：对账 → 修复 → 独立裁判封板
**做什么**：让工具比对新旧两边，读差异报告逐条修复，再由**另一个会话**复审封板。每个模块的固定节奏是：**修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified**。 **在哪执行**：目标新项目根目录（`recheck` / `mark-verified` 必须在**独立会话**里跑）。
```mermaid
flowchart TD
    A["audit 生成疑点清单（四种判定：MISSING / EXTRA / EQUIVALENT / ALLOWED_DIFF 带 DIFF-编号）"] --> D["diagnose 写入 JSON/JSONL（evidence 不少于 3 字符）"] --> V{"verify-diagnosis 100% ID 覆盖"}
    V -->|"MISSING + EXTRA 为 0（含零疑点 audit）"| F0["直接 FIXED（仍需独立裁判）"]
    V -->|"存在 MISSING / EXTRA"| SF["start-fix 记录基线 HEAD"]
    SF --> FX["AI 修复 + 单测 + guard-commit + 原子 commit"] --> RT1["run-tests 写回执（passed 大于 0）"] --> MF["mark-fixed 标记 FIXED"]
    F0 --> J0["开启独立裁判会话（严禁同一会话回退）"]
    MF --> J0
    subgraph J["独立裁判会话（严禁同一会话回退）"]
        RC["recheck 生成复审单（指纹免审）"] --> RT2["run-tests 重新留回执（中间零新 commit）"] --> MV{"mark-verified 校验快照与回执 HEAD"}
        MV -->|"通过"| OK["VERIFIED 封板"]
        MV -->|"不通过"| RO["reopen 打回 REOPENED"]
    end
    RO -->|"第 1 或第 2 次打回：回到修复链"| SF
    RO -->|"第 3 次打回：永久隔离"| BL["quarantine --permanent → BLOCKED"]
```
> 注：上图中 `ALLOWED_DIFF` 的编号在源码里要求是 `DIFF-<数字>`（如 `DIFF-001`）；零疑点 `audit` 与 `MISSING + EXTRA === 0` 的 `verify-diagnosis` 都直接进入 `FIXED`（`needsCodeFix: false`，无需 `start-fix` / `mark-fixed`），但同样必须经过独立裁判 `RUN_RECHECK` 才能封板 `VERIFIED`。
**命令**（修复侧，实跑走查已验证）：
```bash
node .github/skills/migrate-core/scripts/parity.mjs audit utils-request
# 逐条判定后登记；输入是 JSON 数组（或 JSONL），按 id/fp 对应疑点：
# [{ "id": "DEC-OLD-1", "verdict": "MISSING", "evidence": "老 request.js:10 判断 token，新实现没有", "plan": "补回 token 判断" }]
# verdict 四选一；ALLOWED_DIFF 须带已登记 DIFF-<数字> diffId（AD-001 拒绝）；evidence≥3 字符，plan 可省。
# 完整格式见 worker-audit.md 步骤 2；verify-diagnosis 漏任一 ID 即退出 2。
node .github/skills/migrate-core/scripts/parity.mjs diagnose utils-request --input .parity/tmp-diagnosis-batch.json
node .github/skills/migrate-core/scripts/parity.mjs verify-diagnosis utils-request
node .github/skills/migrate-core/scripts/parity.mjs start-fix utils-request
# AI 按老分支 1:1 修复 + 单测 + 显式 add + 本地原子 commit，再留定向单测回执：
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
node .github/skills/migrate-core/scripts/parity.mjs run-tests utils-request --cmd 'npx vitest related --run src/utils/request.tsx src/utils/request.test.ts'
node .github/skills/migrate-core/scripts/parity.mjs mark-fixed utils-request
```
AI 执行细则（按 `worker-audit` / `worker-fix` 手册核对）：`audit` 按 API 次数差（3 次调用对 1 次会产 2 条剩余疑点并带 `countDiff`）、URL 去重、两遍常量解析等规则出疑点；判疑点时每批 10~15 条写入 `.parity/tmp-diagnosis-batch.json` 调 `diagnose --input`（格式错误、未知 ID/指纹、`evidence` 过短、未登记或模块不匹配的 `ALLOWED_DIFF` 都以退出码 `2` 拒绝），行号附近读 35~40 行上下文，并核对 query/body、事件 `detail`/`bubbles`/`composed`；`verify-diagnosis` 前先删除临时 JSON 文件。`diagnose` 按 `fp` 匹配即使行号漂移后 `id` 变了也能对上。修复侧遵循「好坏剥离先落袋」：先把通过的子集原子 commit，卡死的部分才 `quarantine` 隔离（`quarantine` 只回滚本模块及同目录关联测试文件、不动无关测试，恢复前先用 `.patch` 与未跟踪备份落盘；`restore-patch` 遇未跟踪同名文件冲突不带 `--force` 时退出码 `3`，补丁冲突可 `--3way` 或手工解冲突，以上未在本次走查触发、按源码/单测核对）。
**命令**（裁判侧，**另开一个独立会话 / 子代理**，严禁同一会话回退）：
```bash
node .github/skills/migrate-core/scripts/parity.mjs recheck utils-request
node .github/skills/migrate-core/scripts/parity.mjs run-tests utils-request --cmd 'npx vitest related --run src/utils/request.tsx src/utils/request.test.ts'
node .github/skills/migrate-core/scripts/parity.mjs mark-verified utils-request
```
`worker-recheck` 从四个维度复核：零新增回归与 `diffId` 合法性、残余疑点逐项核对、`git diff` 盲区（含截断文件补读）以及单测回执 + `config.typecheckCmd`。`recheck` 利用指纹账本跳过已 `EQUIVALENT` / `ALLOWED_DIFF` 且指纹未变的项，并标出 `newlyIntroduced` 新引入异常。
**应该看到**（真实输出节选；首行零疑点提示与末行完整版见下方说明）：
```text
✅ 对账清单已生成: .parity/utils-request-audit.md
   总活跃疑点: 3 | 已增量保存: 0 | 剩余待判: 3
✅ [utils-request] 100% 疑点 ID 核销校验通过 -> .parity/utils-request-diagnosis.md
✅ [utils-request] 测试通过 (3 passed)，回执已写入 .parity/snapshots/utils-request-test-receipt.json
✅ [utils-request] 已标记为 FIXED（最新 commit: 95bb68f），下一步将由独立裁判执行 recheck 交叉复审。
✅ 极速二轮复审单已生成: .parity/utils-request-recheck.md
🎉 [utils-request] 已通过独立交叉验证，正式封板 VERIFIED！
```
补充真实输出变体（按源码/走查核对）：零疑点 `audit` 打印 `✅ [constants-api] 零待查疑点（自动匹配 X + 账本免审 Y），已标记为 FIXED 等待独立裁判 RUN_RECHECK 复审封板。`；若 `mark-fixed` 相对 `baseHeadBeforeFix` 无新增代码提交，则打印 `最新 commit: 无新增代码提交`；`mark-verified` 完整成功行为 `🎉 [utils-request] 已通过独立交叉验证，正式封板 VERIFIED！（复盘报告已同步更新至 .parity/SUMMARY.md）`（见完整示例）。
报告里「老有新无 / 新有老无」的条目长这样：
```text
## 三、老有新无 弹窗/Storage/全局副作用（待核查 1 条）
- [ ] [EFF-OLD-1] `utils/request.js:5` (request): `[Storage] window.localStorage.getItem('token')`
## 六、老分支未匹配业务条件（疑似漏逻辑）（待核查 1 条）
- [ ] [DEC-OLD-1] `utils/request.js:10` (request): `[ternary] token`
## 七、新分支多出业务条件（疑似擅自新增逻辑）（待核查 1 条）
- [ ] [DEC-NEW-1] `utils/request.tsx:11` (request): `[ternary] options.data`
```
**看到别的说明**：
- `audit` 直接报零待查疑点并已标记 `FIXED` → **正常**：零疑点模块也要过独立裁判，不能自己盖章。
- `recheck` 输出末尾带 `⚠️ 修复 diff 已截断，待补读文件: ...`（diff 超过 24000 字符截断，按源码核对）→ 裁判**必须**把列出的文件逐个 `git diff` / `git show` 补读完再裁决。
- `recheck` 复审单「新引入异常」`newlyIntroduced` 大于 0 → `mark-verified` 必须显式加 `--ack-new '<不少于 3 字符的理由>'` 确认知情放行，否则退出码 `2`；`--diff-id` 传了未在 `allowed-diffs.md` 登记的编号同样退出码 `2`（按源码与单测核对）。
- `mark-verified` 报缺少单测回执 → **仅当** `.parity/config.json` 配置了 `unitTest.framework` 且不等于 `'none'` 时才校验回执（源码 `parity.mjs` 条件判断，未配置或为 `none` 时不强制，但强烈推荐始终跑）：先跑 `run-tests`（带 `--cmd` 或 `--`），且实际通过测试数必须 > 0。
- `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=... (期望 ...)」→ `recheck` / `run-tests` 之后又有了新 commit，快照或回执的 `head` 与当前 HEAD 不一致（工作区脏或状态不是 `FIXED` 也会以退出码 `2` 拒绝）。**正确顺序是：`recheck` → `run-tests` → `mark-verified`，中间不要再插任何提交**；插了就重跑一遍这两条。
- `run-tests` 报用法错误（退出码 `1`）→ **必须带命令参数**，脚本**不会**自动读 `.parity/config.json` 里的 `unitTest.runCmd`：
  ```text
  ❌ 用法: parity.mjs run-tests <module> --cmd '<command>' 或 parity.mjs run-tests <module> -- <argv...>
  ```
  `--cmd` 不走 shell，含 `; & | ^ ( ) < > % !`、`$(`、反引号或换行会被拒绝（退出码 `1`，提示「shell 元字符」，POSIX 与 Windows cmd 元字符均拦）；需要复杂命令就写个脚本文件，再用 `-- <argv...>` 传参（透传 argv 不走 `--cmd` 字符串正则检查）。`run-tests` 支持解析 Jest / Vitest / Web Test Runner / Node test / Mocha 的通过数；测试进程非零退出会透传其退出码，`passedCount === 0` 退出码 `2`（以上元字符与退出码行为按源码与单测核对，缺参数的用法报错已实跑验证）。
  ⚠️ 本文档所有命令里的 `<模块名>`、`<文件...>`、`<typescript 模块路径>` 都是**占位符**，必须换成真实值——`<` `>` 本身就在被拒绝的元字符里，照抄会被脚本直接拒掉。
- 裁判发现问题就打回：`node .github/skills/migrate-core/scripts/parity.mjs reopen <模块名> --reason '<精确到 文件:行号 的偏差>'`（本次走查真实用过一次，见完整示例）。第 1、2 次打回进入 `REOPENED` 等待重修；**第 3 次打回（`reopenAttempts > 2`）自动调用 `quarantine --permanent` 转为 `BLOCKED`**（`permanentBlocked: true`，按源码与单测核对）。非鉴权 `quarantine` 本身第 1 次隔离进 `RETRY_LATER`、第 2 次或 `--permanent` 进 `BLOCKED`，并记录 `.parity/blocked-report.md`。
**报告不是全部**：AST 只看分支 / API / 副作用 / 事件。纯配置、常量类差异（例如新代码多写了一个 `timeout: 30000`）**不会**被 `audit` 抓到——本次走查里这个差异最终是在修复阶段读 `git diff` 时按老分支删掉的。所以修复与复审阶段必须真的读 diff。
**独立裁判硬红线**：`recheck` 与 `mark-verified` 必须由**与修复者不同的独立会话或子代理**执行，**严禁同一会话回退**（各家客户端的隔离方式见「参考区 → 跨编辑器兼容与独立裁判协议」）。当前环境开不了独立会话时，就停在这里，把待复审模块清单交给人，另开全新会话完成 `RUN_RECHECK`——**绝不允许在同一会话里自行 `mark-verified`**。
### 步骤 7：循环到全部完成
**做什么**：回到 `wave-next`，重复步骤 5~6，直到全部模块封板，然后校验文件映射并出报告。 **在哪执行**：目标新项目根目录。
**命令**：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json    # 回到这一步，重复步骤 5~6
# ……直到看到 ALL_MIGRATED ……
node .github/skills/migrate-core/scripts/migrate.mjs report
node .github/skills/migrate-core/scripts/parity.mjs verify-map && node .github/skills/migrate-core/scripts/parity.mjs verify-map --strict-new
node .github/skills/migrate-core/scripts/parity.mjs next --json && node .github/skills/migrate-core/scripts/parity.mjs report && node .github/skills/migrate-core/scripts/parity.mjs dirty-check
```
**应该看到**（真实输出节选；`migrate.mjs report` 打印 `✅ 迁移总览报告已生成: .migrate/SUMMARY.md`，按源码核对）：
```text
{ "action": "ALL_MIGRATED", "totalModules": 6, "summaryReport": ".migrate/SUMMARY.md",
  "message": "🎉 全部波次迁移与对账均已推进完毕！下一步可运行 /parity-unblock（如有阻塞）与 /parity-preflight 提测前终检。" }
✅ 模块映射校验通过: 老分支 6/6 (100%) 文件已全部覆盖，共 6 个模块。
{ "action": "ALL_DONE", "totalModules": 6, "verifiedCount": 6, "blockedModules": [],
  "summaryReport": ".parity/SUMMARY.md", "message": "🎉 全项目流水线执行完毕！..." }
✅ 工作区干净（已忽略 .parity/ 与 .migrate/）。
```
`parity.mjs next` 调度顺序为 `RUN_INIT` → `RESUME_FIX` → `DIRTY_WORKSPACE_ALERT` → `MAP_AND_ADAPT` → Layer 3→2→1 的 `RUN_RECHECK`（`FIXED`）→ `RUN_FIX`（`REOPENED`/`FIXING`/`AUDITED`）→ `RUN_AUDIT`（`AUDITING`/`PENDING`）→ `RUN_RETRY_FIX`（`RETRY_LATER`）→ `ALL_DONE`（写入 `.parity/SUMMARY.md` 并推进 `lastLegacyHead` 水位线，`--dry-run` 不落盘）。`next` 还会自动检查老分支 `lastLegacyHead` 水位变化：老仓库有新提交时拉取并把受影响模块重置附上新 diff（老分支增量追平也可手工 `sync-legacy [--from <rev>]`，未在本次验证）。`parity.mjs status` 默认只读不改文件，`--apply` 才会写入上游同步 / 自动推进老阻塞状态（按源码与单测核对）。
**看到别的说明**：
- `wave-next` 一直返回 `RUN_BOOTSTRAP` → 底座还没登记 `bootstrap-done`（回步骤 4）。
- `parity next --json` 一直停在 `"action": "MAP_AND_ADAPT"` → **两种情况**：迁移中途属**正常**（波次循环里用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进，不要等 `parity next`）；全部模块 `VERIFIED` 之后还停在这里，说明 `.parity/project-rules.json` 的 `"adapted"` 仍是 `false`——补完项目规则并置为 `true` 才会 `ALL_DONE`（本次走查是手工改的）。项目规则键含 `apiUrlRegex`、`httpCalleeRegex`、`uiFeedbackCalleeRegex`、`stripUrlPrefixes`、`authRoutePatterns`（默认只含 `/login`、`/signin`、`/oauth`、`/callback`、`/auth/callback`、`/sso`，团队自定义登录路由须自行加入 `authRoutePatterns`，默认规则不会误伤 `/payment/callback` 或自定义 SSO 入口，按单测核对）。
- `verify-map` 报 `老分支文件覆盖率未达 100% (1/6)` → 老文件还没全部归入模块或 `deprecatedOldFiles`；迁移中途属正常，收官时必须 100%。`--strict-new` 会把未归属新文件也升为硬门禁（否则仅 ⚠️ 警告通过）。
- `dirty-check` 报脏文件（退出码 `2`）→ 先提交（或补 `.gitignore`）再继续；它同样会先跑清单守卫（命中清单退出码 `2`，非 git 目录 / git 失败退出码 `3`）。
### 步骤 8：收尾（清障 / 提测前终检 / 黑盒对拍）
**做什么**：处理剩余阻塞模块、做提测前反模式体检与契约单测、跑双端黑盒对拍。 **在哪执行**：目标新项目根目录。
**命令**：
```bash
node .github/skills/migrate-core/scripts/parity.mjs unblock-plan --json
node .github/skills/migrate-core/scripts/parity.mjs preflight && node .github/skills/migrate-core/scripts/parity.mjs preflight --stack react
node .github/skills/migrate-core/scripts/parity.mjs e2e-init && node .github/skills/migrate-core/scripts/parity.mjs e2e-run
```
**应该看到**（真实输出节选；API 正则末尾按源码 `deriveE2eApiRegex` 更正为 ASCII 右括号 `)`，默认派生值为 `(\/api\/|\/v\d+\/)`，若配置了 `devProxyPrefixes` 或 `authEndpoints` 会合并进非捕获分组）：
```text
✅ 提测前终检完成（扫描 6 个文件）-> .parity/preflight-report.md
   HIGH: 0 | MEDIUM: 0 | 契约单测热点: 3
✅ 仓库外 Playwright 独立对拍目录已就绪: ../parity-e2e（业务仓库 package.json 零改动）
   鉴权画像: token-storage (needsAuth=true) | 浏览器: chrome | API正则: (\/api\/|\/v\d+\/)
```
**1）`/parity-unblock` 清障流（`unblock-plan` 已实跑返回 0 阻塞；完整清障流未在本次验证，按手册/源码核对）**：
`unblock-plan --json` 生成 `.parity/blocked-report.md`，按优先级归队：`ENV_OR_HOOK_WITH_PATCH`（环境或 `commit-msg` hook 鉴权/401 报错——`access token`/`oidc`/`401` 会归入此类，而 `SyntaxError: Unexpected token` 或代码行号 `:401:12` 不会误判，按单测核对）→ `SHARED_TEST_OR_TYPE`（共享测试/类型问题）→ `DEEP_LOGIC`（深层逻辑，每层按 Layer 3→2→1），并附带 `hasCommitMsgHook`、`recentCommitSubjects`。执行顺序：

1. 先处理 `dirtyWorkspaceAlert` / `resumeAction: RESUME_FIX` 以及 `inProgress` 中已是 `FIXED` / `REOPENED` 的模块（这些**不要** `restore-patch`，直接续修或进独立裁判）。
2. 共享预检（`unblock-shared.md`）：不修改仓库 hook 的前提下检查 hook 鉴权，运行 `config.typecheckCmd` 与**一次**完整 `unitTest.runCmd` 基线收集 `KNOWN_UNRELATED_FAILURES`，一次性修好共享测试 setup / 类型。
3. 按队列逐模块 `retry <name>`（或批量 `retry --all-blocked [--exclude a,b]`，重置为 `RETRY_LATER`）→ `unblock-module` 定向修复 → 全新独立裁判 `worker-recheck`（打回重修 1 次仍不过则 `quarantine --permanent`）。全部清零后再跑一次完整单测基线并执行 `parity.mjs report`；任何环节鉴权失败立即停止、跑 `report` 并提示用户恢复登录。
**2）`/parity-preflight` 提测前终检（`preflight` 扫描已实跑，结果 0 HIGH / 0 MEDIUM；修复 HIGH/MEDIUM 流程未在本次验证，按手册/源码核对）**：
`preflight` 无论发现多少问题都**以退出码 `0` 结束**，报告与 `--json` 输出都会把 token / cookie / 密码等敏感值替换为 `[REDACTED]`。除 HIGH / MEDIUM 外还输出 `CONTRACT_HOTSPOT_CANDIDATE (INFO)`（从 `.vue` 纯函数、Pinia options/setup store 等提取的纯逻辑函数）。规则计数：React 5 条、Vue 4 条、Open-WC 5 条（明细见参考区矩阵）；`--stack` 支持逗号组合（如 `vue,openwc`）或 `react|vue|openwc|all`（`vanilla` 跑 React 规则）。Open-WC 只有 `createRenderRoot() { return this; }` 才算 Light DOM（`return this.foo` 不算），从而避免误报作用域查询规则。完整 5 步流程：

0. `dirty-check` 确认干净 + `git log -n 5 --no-merges --format=%s` 了解近期提交风格。
1. `preflight [--stack react|vue|openwc|all]` 扫描。
2. 按批修 1~3 条 HIGH / MEDIUM：先查 `.parity/allowed-diffs.md` 是否属于合法差异，修完由独立裁判会话对对应模块跑 `parity.mjs recheck <mod>`。
3. 针对第 3 / 2 层的 `CONTRACT_HOTSPOT_CANDIDATE` 挑 5~15 个纯函数写 **Golden Input → Output 契约单测**（输入取自老分支行为基准）。
4. `e2e-init`（默认建到仓库外 `../parity-e2e`）→ 人工核对 `.parity/e2e-auth-profile.json`（补 `readySelector`、`authRoutes` 等，**绝不写密码**）→ 在 `../parity-e2e/parity-e2e.spec.ts` 中用 5~10 条 P0 语义用例替换示例测试（优先 `getByRole` / `getByLabel` / `getByText` / `getByPlaceholder`，`caseName` 用唯一 kebab-case，`rootSelector` 保持稳定，**保留所有辅助函数不删**）→ 循环 `e2e-run`：退出码 `2` 派 `preflight-e2e-fix.md` 自动修最多 2 轮；退出码 `5` 可跑 `e2e-run --mode auth` 重新采集登录态。
5. 复跑 `preflight && node .github/skills/migrate-core/scripts/parity.mjs report` 收尾。
**3）仓库外黑盒对拍机制与 `e2e-run` 边界（`e2e-init` 边界已按单测核对，`record` / `verify` / 登录采集全链路未在本次验证）**：
- `e2e-init` 默认把 Playwright 工程建在业务仓库外的 `../parity-e2e`：业务 `package.json` 与 lockfile **零改动**；安装时带 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 和 `--ignore-scripts --no-audit --no-fund`，优先复用本机 Chrome / Edge（扫 PATH 可执行文件，支持 `PARITY_BROWSER_PATH` 指定离线浏览器，无网环境可用 `--no-install`）。生成的 `package.json` 带 `"$parityE2e": true`、`"version": "1.1.0"`，scripts（`install`/`auth`/`codegen`/`record`/`verify`/`verify:headed`）全部调用 `node run-e2e.mjs <name>`，不含 POSIX 环境变量前缀与单引号，Windows 下用带引号 verbatim 参数处理 `.cmd`。
- 目录与 URL 安全门禁：`e2e-init --dir .` **永远拒绝**（退出码 `2`，加 `--allow-inside-repo` 也不行）；`--dir` 指向业务仓库内部（含父目录是 symlink 指回仓库的情况）不加 `--allow-inside-repo` 也拒绝（退出码 `2`）；目录已有非对拍 `package.json`（无 `$parityE2e: true` 且 name 非 `parity-e2e-runner`）时即使 `--force` 也拒绝覆盖（退出码 `2`）。已有合法对拍文件不加 `--force` 时跳过重写并保留手改内容；`.parity/e2e-auth-profile.json` 重跑默认深合并保留手动字段与未知键，`--refresh-auth-profile` 才重置。远端非回环 URL（非 `localhost`/`127.0.0.1`/`[::1]`）或非 http 协议 URL 不加 `--allow-remote-url` 一律退出码 `2`。
- 黑盒比对与录制安全：冻结 `Date` / `Math.random` / `crypto.randomUUID`；比对出站 API（`outboundApis`）、`storage` 与 `ariaTree`（优先 `ariaSnapshot`，Shadow DOM 回退），支持可选视觉截图对比与 `PARITY_SEMANTIC_HEADERS` / `storageAllowlist`；不依赖 `networkidle`。跨端口同步 Cookies / `localStorage`（跨源 remap）/ `sessionStorage`（init script 注入）与 `auth-old.json` / `auth-new.json` 登录态（`auth-capture.mjs` 写文件权限 `0o600`）。`record` 默认拦截 `POST/PUT/PATCH/DELETE`（拦截日志含 `PARITY_WRITE_BLOCKED_IN_RECORD`），只有显式 `--allow-real-writes` 或 `PARITY_ALLOW_REAL_WRITES=1`（或画像 `allowRealWrites: true`）才放真实写请求。
- 脱敏 fail-closed：HAR、报告、终端输出中的 `Authorization` / `Cookie` / `Set-Cookie` / `x-auth-token` / `x-csrf-token` 及 URL-encoded、multipart（含嵌套 multipart，最多 8 层）里的密码字段一律脱敏为 `[REDACTED]`；HAR 损坏、缺闭合边界、缺空行分隔或嵌套超限时抛 `PARITY_HAR_REDACTION_FAILED` 并**删除未脱敏 HAR 文件**（按单测核对）。
- **服务复用与重试**：目标端口已在跑且返回 2xx/3xx 时，未加 `--reuse-running` 或 `--no-autostart` 不会静默复用陈旧服务，而是报 `PORT_ALREADY_IN_USE` 退出码 `4`；`--no-autostart` 下服务未起（`SERVER_NOT_RUNNING`）或 404/500 未就绪同样退出码 `4`。`verify` 前强制校验 `golden/manifest.json` 存在且 `manifest.legacyHead` 与各用例 `legacyHead` 非空并等于当前老分支 HEAD，否则退出码 `3`（`--allow-stale-golden` 可豁免）。`verify` 遇到 `PARITY_AUTH_EXPIRED` 会自动重采 `new` 端认证态并**只重试一次 `verify`（绝不重跑 `record`）**；`--allow-real-writes` 的 `record` 遇到登录态失效则直接报 `AUTH_FAILED`（退出码 `5`），不重试也不触发重采。
**看到别的说明**：`e2e-run` 退出码 4（`SERVER_FAILED`）→ 老 / 新服务没起来，报告 `.parity/e2e-report.md` 里会写明原因：
```text
[SERVER_EXITED_EARLY] 老分支服务 进程在端口就绪前提前退出 (code=127, signal=none)。
sh: webpack-dev-server: command not found
提示：若老分支需要特定旧版 Node 环境，请手动启动 老分支服务 至 http://localhost:3000 后加 --reuse-running 重试。
```
按提示手动起服务，再 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run --reuse-running` 重试。命令可执行文件不存在（`ENOENT` / `SERVER_SPAWN_ERROR`）会立即中止并以退出码 `4` 结束（不会抛未处理 `error` 事件崩溃）。
**`e2e-run` 完整退出码对照（已按源码 `cmdE2eRun` 与单测核对）**：

| 退出码 | 含义（`status` / 场景） |
| --- | --- |
| `0` | 成功：`PASSED`（verify / all 通过）、`RECORDED`（record 完成）或 `--mode auth` 采集成功 |
| `1` | CLI / 安装类错误：非法 `--mode`（报 `❌ 无效的 --mode: <m>（仅支持 all\|auth\|record\|verify）`）、未知参数 `--...`、自动安装 `@playwright/test` 失败等未单列 `exitCode` 的错误 |
| `2` | `VERIFY_FAILED`（黑盒比对不一致）；以及参数/安全门禁拒绝：`--dir .`、仓库内 `--dir` 未授权、`--old-cmd`/`--new-cmd` 含 shell 元字符、非回环/非 http URL 未加 `--allow-remote-url` |
| `3` | `RECORD_FAILED`（录制阶段非登录态失败）；golden 新鲜度门禁失败（`manifest.json` 缺失、`manifest.legacyHead` 或用例 `legacyHead` 为 `null` 或与当前老分支 HEAD 不一致且未加 `--allow-stale-golden`） |
| `4` | `SERVER_FAILED`：服务 404/500 未就绪、启动超时、`START_CMD_MISSING`、`SERVER_NOT_RUNNING`（`--no-autostart`）、`PORT_ALREADY_IN_USE`、`SERVER_SPAWN_ERROR` / `ENOENT` / 进程提前退出 |
| `5` | `AUTH_FAILED`：登录态采集失败，或 `PARITY_AUTH_EXPIRED` 重采重试后仍失败（含 `--allow-real-writes` 下 record 鉴权失效不重试） |
`--json` 模式下 `e2e-run` 在 stdout 输出结构化结果（如 `"status": "RECORDED"` / `"PASSED"`），历史动作写入 `.parity/history.jsonl`（`E2E_RECORDED` / `E2E_VERIFY_PASSED` / `E2E_VERIFY_FAILED` / `E2E_RECORD_FAILED` / `E2E_SERVER_FAILED` / `E2E_AUTH_FAILED`）。

---
## 完整示例：同一个仓库的老分支 → 新分支
下面是一次真实走查的完整链路（示例项目 `shop-app`，6 个模块全部封板，**实跑走查已验证**；其中标「按源码核对」的补充说明除外）。命令与输出都是实际结果节选，你把分支名换成自己的即可。`.gitignore` 与主线步骤 2 完全相同（此处不再重复 26 行代码块，直接用步骤 2 的精细版本）。
```bash
# 同仓库准备新分支与老分支，再装套件：
cd shop-app && git checkout main && cd ..            # 新分支：Vite + React 18 + TS + Vitest 骨架
git -C ./shop-app worktree add ../legacy-ref legacy && cd shop-app  # 老分支：React 16 + Redux + Webpack 4
mkdir -p .github .vscode .parity && cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json && cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md
# .gitignore 用步骤 2 精细版本（保留 allowed-diffs.md / SUMMARY.md / config.json）
git add .gitignore .github .vscode .parity/allowed-diffs.example.md
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: install frontend-migration-kit skills'
```
装完套件第一次问「现在该干什么」，它先要你探测标杆（**探测门禁优先于脏工作区门禁**）：
```text
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "RUN_PROBE_EXEMPLAR",
  "message": "尚未探测标杆新项目，请先运行 /migrate-probe-exemplar 或 migrate.mjs probe-exemplar --dir <标杆目录>。" }
```
依次执行步骤 3 的 `probe-exemplar --dir .`、`probe-legacy --dir ../legacy-ref` 与 `plan --mode strict-parity --strategy auto`；三条命令的真实 stdout/stderr 输出（含内部名称清单提示）见步骤 3，本例结果仍为 **6 个模块、5 个风险老包**。
如果这时工作区还脏（套件没提交、`node_modules/` 没忽略），`wave-next` 才会报脏文件：
```text
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "DIRTY_WORKSPACE_ALERT",
  "dirtyFiles": [ "?? .github/copilot-instructions.md", "?? .vscode/settings.json", "?? node_modules/.bin/tsc" ] }
```
提交干净之后，它就让你去搭底座：
```text
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "RUN_BOOTSTRAP", "route": "react -> react", "strategy": "parallel-branch", "exemplarDir": ".",
  "referenceDoc": ".github/skills/migrate-execute/references/worker-bootstrap.md",
  "message": "请按标杆画像搭好最小可编译新底座（typecheck + test + build 全绿）并调用 migrate.mjs bootstrap-done。" }
```
`.migrate/legacy-summary.md` 里能看到波次是怎么切出来的：
```text
- 当前技术栈：**react** (^16.14.0) | 构建：`webpack` | 状态库：`redux` | 路由：`none`
- 规模统计：**6** 个源码文件，聚合为 **6** 个模块，检出 **0** 处循环依赖
- 鉴权信号：`token-storage`（需登录：`是`）
## 拓扑波次分布（Wave 0 → 4）
- **Wave 0**（2 个模块）：`constants-api`, `utils-request`
- **Wave 2**（1 个模块）：`store-cart`
- **Wave 3**（1 个模块）：`comp-cartitem`
- **Wave 4**（2 个模块）：`pages-cartpage`, `app-entry`
```
底座登记后进入逐模块循环：
```text
$ node .github/skills/migrate-core/scripts/migrate.mjs status
📊 迁移波次看板 | 路线: react -> react | 底座: PENDING
- Wave 0（2 模块）: PENDING:2
$ node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done
✅ 新底座已登记 DONE，并已自动桥接生成 .parity/config.json 与 .parity/modules.json！
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "RUN_MIGRATE_MODULE", "wave": 0, "layer": 3,
  "module": { "name": "constants-api", "oldPaths": ["../legacy-ref/src/constants/api.js"],
              "newPaths": ["src/constants/api.tsx"], "codemodEligible": true, "status": "PENDING" },
  "mode": "strict-parity", "strategy": "parallel-branch",
  "adapterReferences": [".github/skills/migrate-core/references/adapters-react.md"] }
```
`start-migrate` → `codemod` → AI 写代码与单测 → 提交 → `mark-migrated` 之后，`wave-next` 把你推进对账：
```text
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "RUN_PARITY_VERIFY", "module": { "name": "constants-api" }, "parityStatus": "PENDING",
  "message": "[Wave 0] 模块 [constants-api] 已完成迁移，请调用 parity.mjs 执行 AST 对账 + 修复 + 独立裁判交叉复审封板。" }
```
对账 → 修复 → 封板（`utils-request` 的真实差异清单见步骤 6；`recheck` 下方三行摘要为真实输出）：
```text
$ node .github/skills/migrate-core/scripts/parity.mjs start-fix utils-request
🔧 [utils-request] 已标记为 FIXING（基线 commit: 8378f1a7...）
$ node .github/skills/migrate-core/scripts/parity.mjs mark-fixed utils-request
✅ [utils-request] 已标记为 FIXED（最新 commit: 95bb68f），下一步将由独立裁判执行 recheck 交叉复审。
$ node .github/skills/migrate-core/scripts/parity.mjs recheck utils-request
✅ 极速二轮复审单已生成: .parity/utils-request-recheck.md
   已靠指纹账本免审跳过: 1 条 | 新引入异常: 0 条 | 待复核残余: 0 条
$ node .github/skills/migrate-core/scripts/parity.mjs mark-verified utils-request
🎉 [utils-request] 已通过独立交叉验证，正式封板 VERIFIED！（复盘报告已同步更新至 .parity/SUMMARY.md）
```
裁判打回重修也真实发生过一次：
```text
$ node .github/skills/migrate-core/scripts/parity.mjs reopen store-cart --reason '新实现用原地修改 state 导致 useSyncExternalStore 快照引用不变，页面不重渲染'
🔄 [store-cart] 已打回 REOPENED（第 1/2 次），原因已追加至 .parity/store-cart-diagnosis.md
```
收官：
```text
$ node .github/skills/migrate-core/scripts/parity.mjs verify-map
✅ 模块映射校验通过: 老分支 6/6 (100%) 文件已全部覆盖，共 6 个模块。
$ node .github/skills/migrate-core/scripts/parity.mjs next --json
{ "action": "ALL_DONE", "totalModules": 6, "verifiedCount": 6, "blockedModules": [],
  "summaryReport": ".parity/SUMMARY.md",
  "message": "🎉 全项目流水线执行完毕！已通过交叉验证: 6/6 个模块，隔离阻塞: 0 个模块。" }
$ node .github/skills/migrate-core/scripts/parity.mjs report
✅ 复盘总结报告已生成: .parity/SUMMARY.md
```
`.parity/SUMMARY.md` 节选：
```text
- **老分支文件覆盖率**：**6/6** (100%，标记废弃老文件 0 个)
- **模块交叉验证完成度**：**6/6 VERIFIED**（其中收尾二刷自动救回 **0** 个） | 待收尾二刷：0 个 | 最终阻塞隔离：0 个
- **累计揪出并修复遗漏逻辑 (MISSING)**：**2** 处 | **累计清理擅自新增逻辑 (EXTRA)**：**0** 处
- **二轮独立裁判打回返工次数 (REOPENED)**：**1** 次 | **累计沉淀无行号免审指纹**：**8** 条
```
> ⚠️ 本次走查为了验证命令本身，`recheck` / `mark-verified` 是在**同一会话**里跑的；**真实使用时必须另开独立会话或子代理**（见步骤 6 的硬红线），不要照抄这个做法。
**顺带看一个 `strict-parity` 的真实含义**：老分支 `constants/api.js` 里 `CART_ENDPOINT` 已经带了 `API_BASE`，而 `request()` 又会再拼一次 `API_BASE`，所以老项目真实请求路径是 `/api/v1/api/v1/cart`。迁移后必须 1:1 保留这个「看起来像 bug」的行为（新分支单测断言的也是这个 URL），工具不会替你优化。要改行为只能走 `.parity/allowed-diffs.md` 登记 `diffId`。

---
## 已有重构完的项目：直接跑对账（/parity-auto）
项目已经重构完、只想知道「两边逻辑是不是一致」，不需要前半段的探测与波次迁移：
```bash
# 在目标新项目根目录（可用 --legacy <老目录> --new <新目录> --since <rev> 显式指定，默认 legacyRoot 优先 ../legacy-ref/src、否则 ../legacy-ref）
node .github/skills/migrate-core/scripts/parity.mjs init
node .github/skills/migrate-core/scripts/parity.mjs next --json
node .github/skills/migrate-core/scripts/parity.mjs verify-map
node .github/skills/migrate-core/scripts/parity.mjs verify-map --strict-new
node .github/skills/migrate-core/scripts/parity.mjs next --json     # 循环直到 ALL_DONE
node .github/skills/migrate-core/scripts/parity.mjs report
```
也可以在 AI 助手里直接发 `/parity-auto`（**VS Code Copilot Agent** 入口是 `.github/prompts/parity-auto.prompt.md`；其他客户端加载 `.github/skills/migration-parity/SKILL.md`）。**各家助手界面里的具体点击路径未在本次验证。**
`init` 的真实输出（默认找 `../legacy-ref/src`；找不到共同祖先时打印全量对比提示）：
```text
✅ 初始化完成 (.parity/config.json)
   老分支目录: ../legacy-ref/src | 新分支目录: src
   分叉基线: (未检出共同祖先，做100%全量双向对比)
   单测框架: vitest (npx vitest run) | 构建: npm run build
```
`next --json` 第一步一定是 `MAP_AND_ADAPT`（未适配规则或未建模块映射时）：
```text
{ "action": "MAP_AND_ADAPT", "adapted": false, "existingModulesCount": 0,
  "uncoveredLegacyCount": 6, "uncoveredNewCount": 6,
  "referenceDoc": ".github/skills/migration-parity/references/worker-map.md" }
```
要点：
- `init` 首次生成的 `.parity/modules.json` 是**空的**（`"modules": []`），必须按 `.github/skills/migration-parity/references/worker-map.md` 的 3 层结构补齐映射（`layer 3` 请求/HTTP/鉴权与公共服务、`layer 2` Redux/Vuex → Zustand/Pinia 状态与业务服务、`layer 1` 页面/业务模块与组件），`verify-map` 才会通过。模块被 `bootstrap-done` 桥接过来时会自动带 `name` 与 `oldPaths`，收官前仍需把老文件 100% 覆盖。
- 老文件 100% 覆盖是硬门禁；纯技术淘汰文件写进 `deprecatedOldFiles`（对象形式 `{ "path": ..., "reason": ... }`）；新分支的纯框架入口文件写进 `ignoredNewFiles`（字符串或 `{ "path": ..., "reason": ... }`），`--strict-new` 会严检未归属新文件。老分支后来删掉的文件从模块 `oldPaths` 移除无效路径但保留模块与 `newPaths`，工具会在状态里保留 `legacyDeletedOldFiles` 以生成 `LEGACY-DIFF-1` 差异提示（按手册核对）。`init` 默认 `legacyRoot` 依次找 `../legacy-ref/src`（存在则用）再 `../legacy-ref`，单测框架自动识别 `web-test-runner` / `vitest` / `jest` / `npm-test`（按源码核对）。
- `.parity/project-rules.json` 的 `adapted` 置为 `true` 之后，`next` 才会走到 `ALL_DONE`。
- **不要盲目重复 `init`**（**已按源码更正旧表述**）：`init` 每次都会重写 `.parity/config.json`，但合并顺序是 `{ ...detected, ...existingConfig }`——**已存在的 `config.json` 键值（如手改的 `sinceRev`、`legacyRoot`）会被保留**，不会被强行重置回共同祖先基线（`parity.mjs` `cmdInit`）；不过重写文件仍会重算缺失项，且只要存在 `.parity/modules-map.md` 就会自动调用 `adopt` 收编。因此要收编第一轮遗留成果请显式用 `adopt` 或 `init --round1-fixed`（**这两个用法未在本次验证**；`adopt` 会校验 `ALLOWED_DIFF` 必须在 `allowed-diffs.md` 为本模块登记才写入免审指纹，未登记的保持 `AUDITED` 不入账本，按单测核对）。
- 修完模块后同样走 `start-fix` / `run-tests` → `mark-fixed` → **独立会话** `recheck` + `run-tests --cmd '...'` → `mark-verified`（有 `newlyIntroduced` 时加 `--ack-new`），规则与步骤 6 完全一致。

---
## 常见卡点与报错对照表
| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| `wave-next` 返回 `DIRTY_WORKSPACE_ALERT` | 工作区有未提交或未忽略文件（`.github/`、`.vscode/settings.json`、`node_modules/`、`dist/`） | 补 `.gitignore`（`node_modules/`、`dist/`、`.migrate/`、`.parity/` 过程产物），显式 `git add` + commit 套件后重跑。注意探测没做完之前不会报这个，先报 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN` |
| `wave-next` 返回 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN` | 对应探测或蓝图还没跑（已验证） | 回步骤 3 依次跑 `probe-exemplar` → `probe-legacy` → `plan` |
| `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=...」 | `recheck` / `run-tests` 之后又有了新 commit（或工作区脏、状态非 `FIXED`） | 按 `recheck` → `run-tests` → `mark-verified` 的顺序重跑一遍，中间不要插提交；确认 `status` 为 `FIXED` 且工作区干净 |
| 复制 `.github` 后单测全红：`Failed to load url @playwright/test` | 套件自带的 `parity-e2e.spec.ts` 被测试框架扫到，而业务项目没装 `@playwright/test` | 把测试范围限定到业务源码（Vitest：`test.include: ['src/**/*.{test,spec}.{ts,tsx}']`） |
| `bootstrap-done` 报「底座仍有未提交文件」（退出码 `2`） | 底座没提交干净（改动、构建产物、新增测试文件） | 显式 `git add` + commit；`dist/` 忘了忽略就先补 `.gitignore` |
| `run-tests` 报 `❌ 用法: parity.mjs run-tests <module> --cmd '<command>' ...`（退出码 `1`） | 脚本**不会**自动读 `.parity/config.json` 的 `unitTest.runCmd`，必须显式给命令 | 写成 `run-tests <模块名> --cmd 'npx vitest related --run <文件...>'`，或 `-- <argv...>`；注意去掉 `<` `>` 占位符尖括号 |
| `start-migrate` 报 `DEPENDENCY_BLOCKED`（退出码 `2`） | 上游模块还没 `VERIFIED`（即使已 `MIGRATED`/`FIXED` 也不行） | 按 `wave-next` 给的波次顺序来，先把上游经独立裁判封板 |
| `codemod` 报 `is not eligible for codemod`（退出码 `1`） | 只有 `codemodEligible === true` 且 `wave === 0` 的纯逻辑模块能机械搬运 | 正常现象，这个模块直接由 AI 写 |
| `parity next` 一直返回 `MAP_AND_ADAPT` | 迁移中途属正常；收官后则是 `.parity/project-rules.json` 的 `adapted` 仍为 `false` | 中途用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进；收官时补完项目规则并把 `adapted` 置为 `true` |
| `git status` 一直有 `?? .parity/` 或 `?? .migrate/` | 精细 `.gitignore` 只忽略过程产物，目录里还有需要入库的文件（模板、报告、映射） | 确认要入库的显式 `git add`；不想入库就换成整目录忽略，代价是 `.parity/allowed-diffs.md` 不进版本管理。工具侧脏检查默认跳过这两个目录（`dirty-check`、`wave-next` 等） |
| `verify-map` 报老分支覆盖率未达 100%（退出码 `2`） | 还有老文件没归入任何模块或 `deprecatedOldFiles` | 迁移中途属正常；收官前补齐 `.parity/modules.json`，并用 `--strict-new` 严检未归属新文件 |
| `mark-verified` 报缺少单测回执（退出码 `2`） | 配置了 `unitTest.framework` 且非 `'none'` 时，还没跑 `run-tests`、回执 `passedCount` 为 0 或回执 `head` 过期 | 先 `run-tests <模块名> --cmd '<定向单测命令>'`，确保通过数 > 0 且随后无新提交（未配置框架或为 `none` 时不查此项） |
| `recheck` 提示 `⚠️ 修复 diff 已截断`（超 24000 字符） | 改动太大，复审单只给了前段 diff | 裁判必须按列出的文件逐个 `git diff` / `git show` 补读完整改动再裁决 |
| `e2e-run` 退出码 4（`SERVER_FAILED`） | 老 / 新服务没起来（常见于老分支需要旧版 Node）、端口被占未加 `--reuse-running` 或命令不存在 | 手动启动服务后加 `--reuse-running` 重试，或释放端口；查 `.parity/e2e-report.md` 中的具体原因 |
| 重复执行 `parity.mjs init` | 每次都会重写 `.parity/config.json`（按源码更正：已有键值经 `{ ...detected, ...existingConfig }` 合并保留，不会强制重置已有 `sinceRev`；但存在 `modules-map.md` 时会自动触发 `adopt`，缺省键也会重算） | 已有 `.parity/` 的项目不要盲目重复 `init`；要收编第一轮成果用 `adopt` 或 `init --round1-fixed`（未在本次验证） |
| `audit` 报告里没有你明知道的差异 | AST 只看分支 / API / 副作用 / 事件，纯配置与常量类差异抓不到 | 在修复与复审阶段读 `git diff` 对照老分支手工核 |
| `guard-commit`（或 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs` 的 `quarantine` / `restore-patch` / `mark-fixed` / `dirty-check` / `next`）退出码 `2` 或 `3` | `2`：内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）进入暂存区、工作区（未被忽略）或已被跟踪；`3`：git 不可用或执行失败，守卫按 fail-closed 拒绝放行 | 退出码 `2`：立即 `git reset HEAD -- <清单文件>` 移除并清理/移出仓库，停止本次提交；退出码 `3`：同样停止提交，修复 git 环境后重跑 `guard-commit` |

---
## 参考区
### 术语表
什么时候看这里：第一次读到蓝图、波次、封板、判定词等名词，想快速对齐含义时。

| 词 | 含义 |
| --- | --- |
| **标杆（exemplar）** | 一个**已经用新栈写过真实业务**的项目，AI 从它身上学写法样板（`goldenSnippets`）与可继承的 `.github/skills/`。示例里放在 `../exemplar-app` |
| **老项目参考目录** | 老分支代码的**独立只读目录**，默认 `../legacy-ref`（工具要求它在目标新项目之外） |
| **目标新项目** | 你要把老逻辑迁进去的新分支工作目录，本文示例是 `shop-app/`（`main` 分支） |
| **模块（module）** | 对账的最小单位：一组老路径 `oldPaths` 对应一组新路径 `newPaths` |
| **波次（Wave 0→4）** | 按依赖拓扑切出的迁移顺序：Wave 0 常量/工具 → 1 HTTP/鉴权 → 2 状态/服务 → 3 公共组件 → 4 页面/路由 |
| **底座（bootstrap）** | 新项目的最小可编译骨架：`typecheck` + 单测 + `build` 全绿并已提交 |
| **对账（parity）** | 新旧两边 AST 双向比对，产出疑点清单 |
| **疑点 ID** | 报告里每条差异的唯一编号（如 `EFF-OLD-1`、`DEC-NEW-1`），诊断与核销都按它走（也支持 `fp` 指纹匹配） |
| **判定词（verdict）** | 登记诊断时每条疑点的结论，只能是四选一：`MISSING`（老有新无，漏逻辑了）、`EXTRA`（新有老无，多写了）、`EQUIVALENT`（写法不同但行为等价）、`ALLOWED_DIFF`（已在 `.parity/allowed-diffs.md` 登记 `diffId` 的合法差异） |
| **封板（VERIFIED）** | 模块通过独立裁判复审后的终态 |
| **独立裁判（`RUN_RECHECK`）** | 与修复者**不同会话 / 子代理**的复审者，只判定通过或打回，不改业务代码 |
| **白名单差异** | 人工确认允许保留的行为差异，登记在 `.parity/allowed-diffs.md`（表格行以 `\| DIFF-` 开头）并带 `diffId`（模块列须匹配本模块或 `*` / `all` / `global`） |
| **只读 worktree** | 用 `git worktree add` 挂出来的老分支目录，迁移全程不允许改它 |
### 目录结构
什么时候看这里：想知道套件 14 类关键文件分别放在哪、各自负责什么，或排查漏拷文件时。

| 路径 | 用途 |
| --- | --- |
| `.github/skills/migrate-core/scripts/migrate.mjs` | 双源探测、蓝图生成、Codemod 与 Wave 0→4 调度 CLI（13 个子命令） |
| `.github/skills/migrate-core/scripts/parity.mjs` | 多栈 AST 对账、状态机、清障、Preflight 与一键 Playwright `e2e-run` CLI（24 个子命令） |
| `.github/skills/migrate-core/scripts/parity-e2e.spec.ts` | 仓库外 Playwright 双端同源 HAR 回放与跨端口认证同步模板 |
| `.github/skills/migrate-core/scripts/lib/` | 10 个零外部依赖模块：`fs-git` / `vue-sfc` / `openwc-ast` / `stack-detect` / `dep-graph` / `exemplar-prober` / `legacy-prober` / `blueprint` / `codemod` / `neutrality-terms` |
| `.github/skills/migrate-core/references/adapters-{react,vue,openwc}.md` | 三大技术栈迁移映射与踩坑手册（含 `v-if`/`v-show`、`.prop`、`.trim`/`number`/`lazy`、`CustomEvent`、scoped-slot → render-prop、Shadow DOM `:host`/`::part`/`::slotted`/CSS 变量与 `:deep()` 限制、路由守卫与 `@lit/context` 等） |
| `.github/skills/migrate-probe-exemplar/` | 标杆新项目探测器 Skill + `/migrate-probe-exemplar` |
| `.github/skills/migrate-probe-legacy/` | 老项目业务与依赖 DAG 探测器 Skill + `/migrate-probe-legacy` |
| `.github/skills/migrate-plan/` | 双源迁移蓝图规划器 Skill + `/migrate-plan` |
| `.github/skills/migrate-execute/` | 底座搭建与 Wave 0→4 迁移执行器 Skill + `/migrate-execute` |
| `.github/skills/migration-parity/` | AST 对账、1:1 修复、单测同步与独立裁判复审 Skill + `/parity-auto` |
| `.github/skills/parity-unblock/` | 阻塞模块一键清障 Skill + `/parity-unblock` |
| `.github/skills/parity-preflight/` | 多栈提测前终检与一键 Playwright 对拍 Skill + `/parity-preflight` |
| `.github/prompts/*.prompt.md` | **VS Code Copilot Agent 入口文件**（其他客户端请直接加载对应 `.github/skills/<name>/SKILL.md`） |
| `.vscode/settings.migration.example.json` | 推荐免值守配置（重命名为 `.vscode/settings.json`，放行 `migrate.mjs`/`parity.mjs`/`web-test-runner`/`vitest related`/`jest`） |
### 核心 CLI 速查
什么时候看这里：查某个子命令的参数、退出码、默认行为，或确认脚本「不会自动替你做什么」时。通用约定：`migrate.mjs` 共 **13** 个子命令，`parity.mjs` 共 **24** 个子命令；不带参数运行打印子命令列表并退出 `0`；未知子命令或未知 flag 报 `未知参数` / 用法信息并退出 `1`；未特别标注退出码的正常执行均为 `0`，捕获异常打印 `❌ <message>` 并以 `err.exitCode || 1` 退出（按源码核对）。
#### `migrate.mjs`（`node .github/skills/migrate-core/scripts/migrate.mjs`，13 个子命令）
| 子命令 | 说明与退出码 |
| --- | --- |
| `probe-exemplar --dir <path> [--extra <p2>] [--json]` | 只读探测标杆新项目及补充范本，输出 `.migrate/exemplar-profile.json` 与 `exemplar-playbook.md`；目录不存在 exit `1` |
| `probe-legacy [--dir ../legacy-ref] [--json]` | 只读探测老项目、建全库 import DAG 与 Wave 0→4 波次，写 `legacy-profile.json` / `legacy-summary.md`；目录不存在 exit `1` |
| `plan [--mode strict-parity\|spec-guided] [--strategy auto\|parallel-branch\|in-place] [--json]` | 双源比对生成 `.migrate/migration-blueprint.json` 与 `.md`（缺探测画像 exit `1`） |
| `bootstrap-done` | 校验底座工作区干净并登记 `DONE` 桥接 `.parity/`；底座有未提交文件 exit `2`；无蓝图 exit `1`；清单守卫失败 exit `2`/`3` |
| `bootstrap-fail --reason <msg>` | 累加失败计数：第 1 次保持 `PENDING`（`(1/2)`），第 2 次置 `BLOCKED`（使 `wave-next` 返回 `BOOTSTRAP_BLOCKED`） |
| `codemod <module> [--force] [--dry-run]` | 对 `codemodEligible` 且 Wave 0 的纯逻辑模块做确定性 CJS→ESM 转换；不符合资格 exit `1` |
| `wave-next [--json]` | 按 Wave 0→4 与 `parity` 桥接状态调度下一步（探测门禁 → 脏检查 → `BOOTSTRAP_BLOCKED` / `RUN_BOOTSTRAP` → 跳过 `BLOCKED`/`RETRY_LATER`/`VERIFIED` → `DEPENDENCY_BLOCKED` / `RUN_MIGRATE_MODULE` / `RUN_PARITY_VERIFY` / `ALL_MIGRATED`） |
| `start-migrate <mod>` | 登记 `MIGRATING`；前置依赖未全部 `VERIFIED` 报 `DEPENDENCY_BLOCKED` exit `2` |
| `mark-migrated <mod> [--new-paths a,b]` | 检查工作区干净（排除 `.parity/`、`.migrate/`）后标 `MIGRATED` 并同步真实存在的新路径到 `.parity/modules.json`；脏或守卫失败 exit `2`/`3` |
| `block-module <mod> --reason <msg>` | 登记模块 `BLOCKED` 与原因，避免波次循环无限卡死 |
| `guard-commit [--json]` | 显式清单守卫：命中清单文件 exit `2`，git 调用失败 fail-closed exit `3`，干净通过 exit `0`（`--json` 通过时输出 `{"ok":true,"leaks":[]}`） |
| `status` | 打印迁移波次看板与各状态计数（只读） |
| `report` | 生成 `.migrate/SUMMARY.md`，打印 `✅ 迁移总览报告已生成: <路径>` |
#### `parity.mjs`（`node .github/skills/migrate-core/scripts/parity.mjs`，24 个子命令）
| 子命令 | 说明与退出码 |
| --- | --- |
| `init [--round1-fixed]` / `adopt` | 初始化 `.parity/`（重写 config 但保留已有键；存在 `modules-map.md` 时自动 `adopt`）/ 收编 v1 映射与诊断（`ALLOWED_DIFF` 未登记不入账本）；`adopt`、`init --round1-fixed` 未在本次验证 |
| `verify-map [--strict-new]` | 老分支文件 100% 覆盖门禁；覆盖率不足或 0 模块 exit `2`；未归属新文件默认警告，`--strict-new` 时 exit `2` |
| `status [--apply]` | 默认只读预览状态；`--apply` 才写入自动解除老阻塞 / 上游同步结果 |
| `next [--json] [--dry-run]` | 对账状态机下一步（含 `lastLegacyHead` 水位检查）；`--dry-run` 不写状态文件、不写 `SUMMARY.md` |
| `dirty-check [--json]` | 检查未提交脏文件（跳过 `.parity/` 与 `.migrate/`）；干净 exit `0`，脏或清单守卫命中 exit `2`，git 失败 exit `3` |
| `audit <mod>` | 生成 AST 双向疑点清单 `.parity/<mod>-audit.md`；零活跃疑点直接置 `FIXED`（仍待独立裁判 `RUN_RECHECK`） |
| `diagnose <mod> --input <file>` | 增量写入诊断（`.json` 数组或 `.jsonl`，按 `id` 或 `fp` 匹配）；JSON 坏、ID 未知、`evidence` 不足 3 字符、`ALLOWED_DIFF` 未登记或模块不符均 exit `2` |
| `verify-diagnosis <mod>` | 100% 疑点 ID 覆盖校验（不足 exit `2`）；`MISSING+EXTRA === 0` 直接置 `FIXED`（`needsCodeFix: false`），否则置 `AUDITED` |
| `run-tests <mod> --cmd '<command>'` 或 `run-tests <mod> -- <argv...>` | 定向单测并写 `<mod>-test-receipt.json`（含 `head`、`exitCode`、`passedCount`）。**必须显式传命令**，不自动读 `unitTest.runCmd`；缺参或 `--cmd` 含 shell 元字符 exit `1`；测试非零退出透传其退出码；通过数 `0` exit `2` |
| `start-fix <mod>` | 标记 `FIXING`，记录 `baseHeadBeforeFix`（续修保留最初基线）与 `preFixDirtyFiles`，打印基线 commit |
| `mark-fixed <mod>` | 先跑清单守卫并检查非既有脏文件（脏 exit `2`）；标 `FIXED`，打印最新 commit 或「无新增代码提交」 |
| `recheck <mod>` | 生成极速二轮复审单（账本免审跳过、新引入异常、截断提示），不改业务代码 |
| `mark-verified <mod> [--ack-new <理由>] [--diff-id <id>]` | 封板 `VERIFIED` 并更新 `.parity/SUMMARY.md`；要求状态 `FIXED`、工作区干净、`recheck` 快照 `head === HEAD`、（配置了 `unitTest.framework` 且非 `none` 时）回执 `head` 一致且通过数 > 0、`newlyIntroduced > 0` 时 `--ack-new` 非空，`--diff-id` 须已登记；不满足 exit `2` |
| `reopen <mod> --reason <msg>` | 第 1、2 次打回 `REOPENED` 并把原因追加到 `<mod>-diagnosis.md`；第 3 次（`> 2`）转永久隔离 `BLOCKED` |
| `quarantine <mod> [--permanent\|--auth-blocked] --reason <msg>` | 模块边界内补丁与未跟踪文件先备份再回滚；普通第 1 次 `RETRY_LATER`、第 2 次或 `--permanent` 进 `BLOCKED`；`--auth-blocked` 记 `RETRY_LATER` 鉴权熔断不增隔离次数；清单守卫先执行（未在本次验证） |
| `restore-patch <mod> [--force]` | 恢复前先跑清单守卫（命中 exit `2`；历史备份目录内含清单文件也拒绝并提示移出备份目录，exit `2`）；无备份也 exit `0`；文件冲突未加 `--force` 或补丁冲突 exit `3`（未在本次验证） |
| `retry <mod>` 或 `retry --all-blocked [--exclude a,b]` | 将阻塞模块重置为 `RETRY_LATER`（`quarantineCount: 1`）供清障重跑（未在本次验证） |
| `unblock-plan [--json]` | 汇总 `BLOCKED` / `RETRY_LATER` 等实时清障队列，去重同步 `.parity/blocked-report.md`，标记 `RESUME_FIX` / `dirtyWorkspaceAlert` |
| `sync-legacy [--from <rev>]` | 老分支新增需求一键增量追平（含已删文件 diff 保留；未在本次验证） |
| `preflight [--module <mod>] [--stack react\|vue\|openwc\|all] [--json]` | 多栈运行时反模式扫描与 `CONTRACT_HOTSPOT_CANDIDATE` 识别，敏感值脱敏 `[REDACTED]`；**无论发现多少 HIGH/MEDIUM 均 exit `0`** |
| `e2e-init [--dir ../parity-e2e] [--force] [--refresh-auth-profile] [--allow-inside-repo]` | 探测鉴权画像并在仓库外建 Playwright 工程（业务 `package.json` 零改动）；非法目录/远端 URL/业务 `package.json` 保护 exit `2` |
| `e2e-run [--mode all\|auth\|record\|verify] [--reuse-running] [--no-autostart] [--no-install] [--allow-real-writes] [--allow-stale-golden]` | 一键跑黑盒对拍：退出码 `0`（成功）/ `1`（非法 `--mode`、未知参数、自动安装失败）/ `2`（`VERIFY_FAILED` 或 `--dir`/命令/URL 校验拒绝）/ `3`（`RECORD_FAILED` 或 golden 门禁失败）/ `4`（`SERVER_FAILED`）/ `5`（`AUTH_FAILED`） |
| `report` | 生成 `.parity/SUMMARY.md` 量化复盘报告，打印 `✅ 复盘总结报告已生成: .parity/SUMMARY.md` |
### 三大技术栈原生支持矩阵
什么时候看这里：确认你的老/新栈（React、Vue 2/3、Open-WC / Lit / 定制框架）被支持到什么程度，以及 `preflight` 具体查哪些规则。

| 能力 | React | Vue (2/3) | Open Web Components (Lit/定制) |
| --- | --- | --- | --- |
| 模板与分支 AST 扫描 | JSX `&&` / `??` / 三元 | `.vue` `<template>` `v-if` / `v-else-if` / `v-show` + `contracts`（`v-model` / `v-for` / `slot`） | `html` 模板 ``when()`` / `?attr=${...}` / `&&` / `??`（含嵌套模板，识别 `html` 模板守卫与条件） |
| 状态/事件副作用提取 | Redux `dispatch` & `connect()` | Vuex `StoreDispatch`（`dispatch`/`commit`/`mapActions`/`mapMutations`）/ `$emit` & `emit` `ComponentEvent`（含 payload 键排序归一化） | `dispatchEvent(new CustomEvent(...))`（含 `detail`/`bubbles`/`composed` 键） |
| 运行时 `preflight` 体检 | 5 条 React 18 / Zustand 规则 | 4 条 Vue 3 AST 规则（响应性/完整 `watch`/重赋值/废弃 API） | 5 条 Open-WC/Lit AST 规则（`updated` 死循环、逐资源监听清理、`composed` 等） |
| 定向单测识别 | Jest / Vitest | Vitest / Jest | `@web/test-runner` + `@open-wc/testing` |
`preflight` 14 条规则的规则 ID 与级别（按源码 `openwc-ast.mjs` / `vue-sfc.mjs` / `parity.mjs` 核对）：
- **React 5 条**：`ZUSTAND_UNSHALLOW_OBJECT_SELECTOR`（HIGH）、`EFFECT_UNSTABLE_OR_MISSING_DEPS`（HIGH）、`EFFECT_ASYNC_STALE_CLOSURE_OR_NO_CLEANUP`（HIGH）、`EFFECT_STRICTMODE_NON_IDEMPOTENT`（MEDIUM）、`DIRECT_STATE_MUTATION_IN_HANDLER`（MEDIUM）。
- **Vue 4 条**：`VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY`（HIGH；仅解构 Pinia action 不视为破坏响应性）、`VUE_WATCH_ASYNC_NO_CLEANUP`（HIGH）、`VUE_REACTIVE_REASSIGN`（MEDIUM）、`VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL`（MEDIUM，覆盖 `beforeDestroy`/`destroyed`/`$listeners`/`$children`/`.sync`）。
- **Open-WC 5 条**：`OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE`（HIGH）、`OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP`（HIGH）、`OPENWC_MUTATE_REACTIVE_PROP_WITHOUT_UPDATE`（MEDIUM）、`OPENWC_CUSTOMEVENT_NOT_COMPOSED`（MEDIUM）、`OPENWC_UNSCOPED_DOCUMENT_QUERY`（MEDIUM，仅在 `createRenderRoot() { return this; }` Light DOM 下检查作用域泄漏）。
### 跨编辑器兼容与独立裁判协议
什么时候看这里：配置 AI 助手入口，或理解为什么 `RUN_RECHECK` 必须换独立会话、各客户端怎么开独立裁判时。
- **`.github/prompts/*.prompt.md`** 是 **VS Code Copilot Agent 入口文件**；底层全部基于开放标准 `SKILL.md` + 零依赖 Node ESM CLI（**Claude Code**、**Codex**、**Cursor**、**Antigravity** 直接加载对应 `SKILL.md`）。
- **独立裁判硬红线**：对于 **`RUN_RECHECK`**（独立裁判交叉复审），**严禁同一会话回退执行（no same-session fallback）**——修复者与裁判必须在不同会话或独立子进程上下文中隔离执行，确保交叉验证真实有效：
  - **VS Code Copilot Agent**：使用全新 `runSubagent` 派发 `worker-recheck.md`。
  - **Claude Code**：使用独立 Task / 子代理会话或新开 CLI 会话加载 `.github/skills/migration-parity/references/worker-recheck.md`。
  - **Codex**：通过独立子进程 / 新会话执行 `codex` 任务加载 `worker-recheck.md`，仅传模块名与必要状态路径。
  - **Cursor**：在新的独立 Agent Chat / Background Agent 会话中加载 `worker-recheck.md`。
  - **Antigravity**：使用 `invoke_subagent`（或新开独立会话）执行 `worker-recheck.md`。
  - 若当前环境无法启动独立子代理或新会话，必须暂停输出待复审模块清单并提示用户另开全新会话完成 `RUN_RECHECK`，**绝不允许在同一会话内自行 `mark-verified`**。
### 安全与合规设计
什么时候看这里：评估把套件复制进业务仓库是否安全、密钥与内部名称会不会外泄、仓库门禁会不会被绕过时。
- 全程**不读取或输出任何 `.env*` 明文密钥值**（探测源码候选时也会跳过 `.env` / `.env.*` 文件）；`preflight`、黑盒报告与 HAR 中的鉴权头、Cookie、密码字段均替换为 `[REDACTED]`，损坏 HAR fail-closed 直接删除。
- 每次显式 `git add` 之后、`git commit` 之前先运行 `node .github/skills/migrate-core/scripts/migrate.mjs guard-commit`；命中内部名称清单文件（退出码 `2`）时立即 `git reset HEAD -- <清单文件>` 移除并停止提交，守卫自身失败（如 git 不可用，退出码 `3`）按 fail-closed 同样停止提交。
- 严禁 `--no-verify` 跳过仓库 `commit-msg` hook，严禁自动 `git push`；严禁 `git add .` / `git add -A` 粗放提交，所有提交走显式文件列表 + `guard-commit`。
- Playwright 严格运行在业务仓库外的独立目录 `../parity-e2e`，不污染业务仓库依赖；录制默认拦截写请求（`POST`/`PUT`/`PATCH`/`DELETE`），黑盒目标默认只放行本机回环地址。
### 开发态自检与开源中性化守卫
什么时候看这里：你要给 `frontend-migration-kit` 本身贡献代码、跑仓库自检测试，或想了解开源仓库如何避免混入内部名称时。
本仓库自带零运行时依赖的自检脚本（根目录 `package.json`）：
```bash
npm test          # node --test tests/*.test.mjs
npm run lint      # scripts/lint-repo.mjs：.mjs 语法、.json/JSONC 校验、中性化扫描、.env* 与本机路径拦截、被跟踪清单文件（[terms-leak]）拦截
npm run typecheck # scripts/typecheck-repo.mjs：parity-e2e.spec.ts 类型校验 + 全量 .mjs AST 解析
```
**开源中性化守卫**：仓库内**不保存任何组织私有字样**（包括禁用词表本身），由四层组成：
- 内置通用规则：拦截内部口吻的通用表述、`.env*` 入库与本机绝对路径（规则本身不含任何具体组织名称）。
- 通用结构守卫：套件脚本不得硬编码项目专属鉴权路由，只允许 `/login`、`/signin`、`/oauth`、`/callback`、`/auth/callback`、`/sso` 等通用默认值，其余必须来自 `.parity/project-rules.json` 的 `authRoutePatterns`。
- 本地词表（可选、不入库）：环境变量 `FMK_NEUTRALITY_TERMS`（JSON 字符串数组）**非空时完全覆盖**其它来源（不再读 local 与本机清单；空值视为未设置，按单测核对）；缺省时自动合并仓库根目录 `.neutrality-terms.local.json`（已在 `.gitignore` 忽略）与本机内部名称清单（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 覆盖目录），`lint` 与测试会按该词表扫描 `.github/`、`README.md`、`CHANGELOG.md`、`.parity/`、`.vscode/`。
- 提交拦截与防泄漏守卫：`migrate.mjs guard-commit` 与 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs quarantine` / `parity.mjs restore-patch` / `parity.mjs mark-fixed` / `parity.mjs dirty-check` / `parity.mjs next` 均调用同一 fail-closed 守卫（命中退出码 `2`，报 `清单文件不得提交，请从暂存区移除` 并列出脱敏合并后的路径；git 失败退出码 `3`，报 `提交守卫无法确认清单文件状态...守卫按失败处理并拒绝继续`），`restore-patch` 在恢复前还会检查历史/手动备份目录里是否残留清单文件；`npm run lint` 的 `[terms-leak]` 检查也会拒绝被 git 跟踪的清单文件（见下方「内部名称清单」）。
### 内部名称清单
什么时候看这里：担心团队专有包名、域名、组件标签前缀被 AI 或报告带出仓库，或想手动维护本机屏蔽词表时。
探测业务项目（`probe-exemplar` / `probe-legacy`）时，工具会自动识别可能属于内部专有的名称，并在**本机、仓库之外**生成一份「内部名称清单」，供 `npm run lint` 与测试的自检使用。
- **什么时候生成**：第一次运行 `probe-exemplar` 或 `probe-legacy` 时自动生成；再次探测只做并集。
- **识别哪些名称**：被探测项目 `package.json` 的名称（`name`/`scope`/`repository`/`homepage`/`bugs`，跳过 `author`/`maintainers`/`contributors` 人员字段）与依赖里的非公共 scope、`repository` / `homepage` 与 git remote（`origin`/`upstream`）的主机及 owner/repo 段、自定义元素标签前缀（最多 60 个）与内部标签、自定义基类（排除 `LitElement`/`HTMLElement` 等公开基类）及其来源模块、源码里出现的非公共主机名（最多扫描 300 个文件、单文件 512KB，如内网域名，最多 120 个 host），以及 `.npmrc` 的 `registry=` 主机行。通用词（`login` / `user` / `api` / `src` / `components` / `common` 等）、长度 < 3 的过短候选与纯数字一律不入清单；总条数上限 `400`。
- **放在哪里**：默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`（顶层 JSON 字符串数组），可用环境变量 `FMK_NEUTRALITY_HOME` 覆盖目录；同目录下另有 `neutrality-terms.state.json` 记录曾经自动识别过的候选 `autoTerms`（用来避免把你手动删掉的自动条目再加回来）。
- **目录必须在仓库之外（强制）**：生成前先用 realpath 解析清单目录的真实路径（含 symlink），只要它落在**任何** git 仓库工作树内（工具仓库、当前项目、每个被探测项目及其 worktree、与探测无关的第三方 git 仓库，以及**清单目录自身所属的仓库**，`root` 或未跟踪子目录都一样），探测直接失败并给出中文提示，绝不创建目录、绝不写入任何文件。清单目录自身的判定直接用文件系统向上查找 `.git`（目录或 worktree 指针文件），不依赖 git 可执行文件，git 不可用时同样生效。
- **终端输出不泄露本机绝对路径**：人工模式下 stderr 只打印缩写路径（清单目录位于使用者主目录下时显示为 `~/...`）或仅文件名加「本机、仓库之外」的说明，同时仍会打印清单条目本身与「可手动增删」的指引；`--json` 模式只报数量。`.migrate/`、`.parity/`、仓库外 e2e 目录产物与 `unblock-plan` / `report` / `e2e-init` 控制台输出均不含本机清单绝对路径或完整 state 内容块。
- **为什么不会上传**：清单写在仓库之外，任何 `git add -A` 都拿不到它；同时探测会幂等地把三个清单文件名（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）追加进 `.git/info/exclude`（仅当仓库根目录确实存在这三个文件之一时才补根 `.gitignore` 对应行，不会无谓弄脏工作区），`migrate.mjs guard-commit` 与 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs quarantine` / `parity.mjs restore-patch` / `parity.mjs mark-fixed` / `parity.mjs dirty-check` / `parity.mjs next` 会拦截任何被 git 跟踪（`tracked`）、进入暂存区（`staged`）或出现在未忽略工作区（`worktree`）的清单文件（包括 `.parity/` 内的未忽略清单文件，即使普通脏检查跳过 `.parity/`）。同一文件多处命中按规范化路径去重合并成 `tracked/staged/worktree` 一条报告，不重复刷屏。守卫按 fail-closed 设计：git 调用失败一律非零退出（`exitCode = 3`）并报错，绝不当作「没有清单」放行；路径解析使用 `-z`（NUL 分隔）与 `--name-status`，带引号、换行、反斜杠或重命名的特殊文件名同样无法绕过（文件名比较大小写不敏感、兼容 Windows 分隔符）。
- **怎么手动增删**：直接编辑该 JSON 数组即可。手动添加的条目永远保留；手动删除的自动条目不会在下次探测时被重新加回。清单或状态文件 JSON 损坏时探测会报错退出并**原样保留损坏原文件与清单**，不会静默覆盖或丢失手动删除记录。
- **安全边界**：识别过程对被探测项目严格只读，绝不读取 `.env*`，也不会把作者姓名或邮箱写进清单；`.npmrc` 按行流式读取，内存中同一时刻只有当前一行，任何含鉴权关键字（`auth`、`token`、`passw`、`secret`、`cert`、`key`，不区分大小写）的行整行立即丢弃，不进入任何待处理文本。标杆项目自身的包名/标签前缀属于迁移画像核心数据，不会逐条从 `.migrate/exemplar-profile.json` 里抹去，但完整清单数组与本机路径绝不写入仓库产物（按源码与单测核对）。
### 本文档的验证状态
什么时候看这里：判断 README 里某条命令、平台、技术栈或流程是「已经实跑验证过」还是「只核对了源码/尚未触发」，避免把未验证能力当成已承诺结果。
**已验证**（`shop-app` 实跑走查真实跑过）：两个 CLI 的子命令清单与下列子命令的用法；`migrate.mjs` 的 `probe-exemplar` / `probe-legacy` / `plan` / `status` / `wave-next` / `start-migrate` / `codemod` / `mark-migrated` / `bootstrap-done` / `guard-commit`（干净工作区通过、`--json`、暂存与工作区拦截退出码 `2`、git 不可用 fail-closed 退出码 `3`）/ `report`，以及 `probe-exemplar` / `probe-legacy` 的内部名称清单 `stderr` 提示（人工模式主目录与 `FMK_NEUTRALITY_HOME` 位于主目录外、`--json` 模式、同名新增 `0` 条 / 不同名新增 `1` 条，以及 `FMK_NEUTRALITY_HOME` 指向仓库内退出码 `2` 拦截）；`parity.mjs` 的 `init` / `verify-map`（含 `--strict-new`）/ `next` / `status` / `audit` / `diagnose` / `verify-diagnosis` / `start-fix` / `mark-fixed` / `recheck` / `run-tests` / `mark-verified` / `reopen`（真实打回 1 次）/ `dirty-check` / `report` / `unblock-plan`（返回 0 阻塞模块）/ `preflight`（0 HIGH / 0 MEDIUM）/ `e2e-init` / `e2e-run`（只验证到「老服务起不来 → 退出码 4」）。示例规模：React 16 → React 18 同栈路线下 6 个模块全部迁完并封板。
除上述实跑项外，本次重构补充标注「按源码/单测核对」的细节（如 `migrate.mjs` 13 个、`parity.mjs` 24 个子命令清单、退出码分支、`init` 合并语义、`bootstrap-fail` 第 2 次才 `BLOCKED`、`reopen` 第 3 次永久隔离、`e2e-run` 退出码 `0~5` 全表、`preflight` 14 条规则 ID、内部名称清单边界与守卫规则）均已对照 `.github/skills/migrate-core/scripts/` 源码与 `tests/*.test.mjs` 单测逐项确认，但不在原 `shop-app` 6 模块实跑链路内。
**未在本次验证**（不要当成本文已经替你验过）：
- `parity.mjs e2e-run` 的 record / verify / 登录态采集全链路（需要可启动的老新服务 + 真实登录）。
- 各家 AI 编程助手界面里加载 `.github/prompts/*.prompt.md` 或 `.github/skills/*/SKILL.md` 的具体点击路径。
- `/parity-unblock` 的真实清障流程（本次 `unblock-plan` 返回 0 个阻塞模块）。
- Windows 环境；Vue / Open-WC 栈的迁移（本次只验证了 React → React）。
- `parity.mjs` 的 `quarantine` / `restore-patch` / `retry` / `sync-legacy` / `adopt` / `init --round1-fixed`，以及 `migrate.mjs` 的 `block-module` / `bootstrap-fail`（子命令存在，且多数已由单测覆盖，但本次 `shop-app` 走查没有触发它们的真实业务场景）。
- `parity.mjs preflight` 修复 HIGH / MEDIUM 隐患的流程（本次扫描结果为 0 条 HIGH / MEDIUM）。
- 最低 Node 版本要求，以及 `probe-exemplar --dir ../exemplar-app` 使用独立外部标杆的推荐姿势（本次探测输出节选用的是 `--dir .`）。
## License
[MIT](./LICENSE)

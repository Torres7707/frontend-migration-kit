# frontend-migration-kit
双源驱动、零外部第三方运行时依赖的**前端升级重构全生命周期 Agent Skills 套件**：让 AI 把老分支的业务逻辑 1:1 迁进新分支，并自动对账「漏了哪些逻辑、多写了哪些逻辑」。

> **核心公式：`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

原生覆盖 **React / Vue / Open Web Components（含基于 `open-wc` / Lit 定制的团队内部框架）**，重点打磨 **`Vue → Open-WC`** 与 **`React → Open-WC`** 两条迁移动线；整合升级自 `copilot-migration-parity`（`v2.5.1`），以 MIT 开源（见文末 License）。

- **5 分钟判断**：适合已有新栈标杆、要把老项目业务逻辑 1:1 迁过去的团队。复制到业务项目的只有 `.github/`（可选另加 `.vscode/settings.migration.example.json`、`.parity/allowed-diffs.example.md`），**100% 零第三方运行时依赖**；套件根 `package.json`（含 `typescript`）仅供自测本套件。
- **实跑边界**：标「实跑走查已验证」的命令与脚本输出均在 **bash** 下实跑验证，已完成两条端到端实跑链路：
  - 官方配套演练仓库 [`Torres7707/fmk-demo`](https://github.com/Torres7707/fmk-demo)（`legacy`：React 16 → `main`：Open-WC / Lit 3，含独立标杆分支 `exemplar`）：**9/9 模块全部由独立裁判子代理封板**、`verify-map` 15/15（100%）文件映射、Open-WC `preflight` 0 HIGH / 0 MEDIUM、Vitest 20/20。
  - 历史同栈走查示例 `shop-app`（`legacy`：React 16 + Redux + Webpack 4 → `main`：React 18 + TS + Vite）：**6/6 模块全部迁完并封板**。
  - Windows / Linux、Vue → Open-WC 实栈迁移、编辑器点击路径、`e2e-run` 录放与登录全链路、`/parity-unblock` 真实清障、`preflight` HIGH/MEDIUM 修复等仍**未在本次验证**。
- **标签口径**：`实跑走查已验证`＝走查真跑过；`按源码/单测核对`＝核对源码与单测但未在走查触发；`未在本次验证`＝尚未实跑（完整清单见「参考区 → 本文档的验证状态」）。

| 适合（什么时候用它） | 不适合 / 它不替你做什么（边界） |
| --- | --- |
| 有明确新栈标杆、要把老项目业务逻辑 1:1 迁过去的团队 | **不写业务代码**：代码与单测由 AI 助手写，本套件只负责探测、调度、对账、留痕 |
| 希望写法学新栈、老逻辑（含疑似老 bug）默认原样保留的团队 | **不做产品决策**：老分支里看起来像 bug 的行为默认 1:1 保留；要改必须走 `.parity/allowed-diffs.md` 登记 `diffId` |
| 愿意另开独立会话做交叉复审、追求可核验证据的团队 | **不替你启动服务、不替你登录**：黑盒对拍要求你自己能起老 / 新两个服务并完成登录 |
| 只做本地原子提交、严格遵守仓库门禁的团队 | **不替你 push、不替你跳过仓库门禁**：只做本地原子 commit，严禁 `git push`、严禁 `--no-verify` |
| 愿意一次性拍板依赖替换与高风险老包的负责人 | **不替你拍板高风险老包**：蓝图里列出的 `riskyLegacyPackages` 需要你一次性确认换成什么 |

**读者导航**：
- 第一次接触、想零准备 3 分钟看到蓝图 → [3 分钟体验路径](#3-分钟体验路径)（基于官方演练仓库 `Torres7707/fmk-demo`，装好后发指令给 AI 走 Skill 即可）
- 准备完整迁移一个项目 → [全生命周期主线（步骤 0~8）](#全生命周期主线步骤-08) → [完整示例（`shop-app` 历史实跑）](#完整示例同一个仓库的老分支--新分支)（`shop-app` 为 React 16 → React 18 历史实跑记录，非 `fmk-demo`）
- 项目已经重构完、只想对账修差 → [已有重构完的项目：直接跑对账（`/parity-auto`）](#已有重构完的项目直接跑对账parity-auto)
- 查术语、目录、CLI 参数、报错、验证边界 → [常见卡点与报错对照表](#常见卡点与报错对照表) 与 [参考区](#参考区)

---

## 为什么需要它（双源驱动）
直接把老代码丢给 AI「翻译成新栈」，它最容易顺手「优化」——把老分支里看起来像 bug 的判断改掉、漏掉鉴权头、擅自加超时兜底。本套件采用**双源驱动**，把「写法」与「业务逻辑」拆开：
- **写法跟新栈，业务逻辑跟老代码**：**写法**学标杆新项目，**业务逻辑**以老分支为唯一标准答案。
- **自动对账，抓漏逻辑 / 多逻辑**：每个模块迁完立刻做 AST 双向对账，产出「老有新无（疑似漏逻辑）」「新有老无（疑似擅自新增）」的疑点清单，逐条核销后才允许封板。
- **独立裁判交叉复审**：修复者不能自己盖章，必须由**另一个会话 / 子代理**复审通过才能 `mark-verified`。
- **全程留痕**：每个模块的疑点、修复 commit、单测回执都落在 `.parity/` 里，最后生成量化复盘报告。

三个组合对应三个痛点：

1. **定制框架「AI 不懂规范」**：公开大模型不懂团队基于 Open Web Components 封装的基类、私有标签前缀、鉴权拦截器或 `@web/test-runner` 约定。`probe-exemplar` 只读学习标杆（支持 `--extra` 补充范本），提取 7 类角色（http/auth/store/router/unitTest/page/component）的 `goldenSnippets`、`extraSnippets`、`customBaseClasses` / `customElementTagPrefix`，并继承标杆已有 AI 资产（`stack.existingAiAssets`，如 `.github/skills/`）。
2. **解决从 0 迁移「顺序乱、全盘红」痛点**：`probe-legacy` 扫全库 `import` / `require`（TS AST 优先，无 `typescript` 时回退扫描；支持 `@/`、`~/` 与 tsconfig `paths` 别名）建静态依赖 DAG，用 Tarjan 强连通分量检出循环依赖与高频公共组件，自动切成可编译拓扑波次（`Wave 0 常量工具 → Wave 1 HTTP/鉴权 → Wave 2 状态/服务 → Wave 3 公共组件 → Wave 4 页面/路由`）。
3. **解决「迁完半年才发现漏逻辑」痛点**：每迁完 1 个模块，立刻桥接 `parity.mjs` 执行 **AST 双向对账（含 `.vue` `<template>` 的 `v-if` / `v-show`、Vuex `StoreDispatch`、Vue `ComponentEvent`、React `connect()`、Open-WC `html` 模板与 `CustomEvent`）→ 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified**；收官前再用 `parity-preflight` 扫多栈运行时反模式并运行仓库外 Playwright 黑盒对拍。

官方演练仓库 [`Torres7707/fmk-demo`](https://github.com/Torres7707/fmk-demo) 跨栈完整演练战果（React 16 → Open-WC / Lit 3，独立标杆分支 `exemplar`）：

| 指标 | 实跑结果 |
| --- | --- |
| 模块封板 | Wave 0→4 共 **9/9 模块 VERIFIED**，全部由独立裁判子代理（按 `worker-recheck.md` 手册，走查会话命名为 `parity-judge`）执行 `recheck` / `run-tests` / `mark-verified` |
| 文件映射覆盖 | `verify-map` 与 `verify-map --strict-new` 均为 **15/15（100%）** |
| 对账核销 | 累计核销 **1 处 `MISSING`、2 处 `EXTRA`** |
| 提测前终检 | `preflight --stack openwc` **HIGH: 0 \| MEDIUM: 0**，Vitest **20/20** 通过，Vite build 通过 |

为什么必须坚持独立裁判：这轮演练中独立裁判真实打回并推动修复了 **3 处 Lit 缺陷**——① 模板 `${bool && html\`...\`}` 在条件为 `false` 时把字面量 `"false"` 渲染进 DOM；② `@property` 默认值判断失误导致条件渲染误触发；③ store 同步覆写用户尚未保存的表单输入。这些都不是「能不能编译」的问题，只有独立复审对照老分支行为才会暴露。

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
目标：不改老代码、不开始大规模迁移，只跑通 **clone → 装进新项目 → 双源探测 → 看到 `.migrate/migration-blueprint.md`（含波次与 `riskyLegacyPackages`）**。本节基于官方配套演练仓库 [`Torres7707/fmk-demo`](https://github.com/Torres7707/fmk-demo) 的真实三分支（`main` 新栈骨架 / `legacy` 老栈工单台 / `exemplar` Open-WC 标杆公告板），命令与 stdout 均来自干净临时目录重跑；完整 `.gitignore` 说明、跨仓库 worktree 与步骤 4~8 见主线。

### 快 1：clone 套件并准备目录
在一个**空目录 `workspace/`** 下执行下面命令（不要在已有 git 仓库内部建 `workspace/`）：它会先 clone 出默认分支为 `main`（Open-WC / Lit 3 起步骨架）的 `demo-app/`，以及本套件 `frontend-migration-kit/`；再从 `demo-app` 挂出两个只读 worktree——`../legacy-ref`（`legacy` 分支，React 16 工单台）与 `../exemplar-ref`（`exemplar` 分支，Open-WC 标杆公告板）。最终四个目录同级并排：
```text
workspace/
├── demo-app/                # 目标新项目（main 分支：Open-WC / Lit 3 骨架）
├── legacy-ref/              # 老分支只读参考（legacy 分支 worktree）
├── exemplar-ref/            # 独立标杆只读参考（exemplar 分支 worktree）
└── frontend-migration-kit/  # 本套件 clone（复制 .github/ 的来源）
```

```bash
node --version && git --version
git clone https://github.com/Torres7707/fmk-demo.git demo-app
git clone https://github.com/Torres7707/frontend-migration-kit.git frontend-migration-kit
git -C ./demo-app worktree add ../legacy-ref legacy
git -C ./demo-app worktree add ../exemplar-ref exemplar
```

- **应该看到**：打印 Node / git 版本（本次走查与重跑在 Node v26 / npm 11 上验证；最低 Node 版本未在本次验证）；两条 `worktree add` 均直接成功（普通默认 clone 会自动建立跟踪 `origin/legacy`、`origin/exemplar` 的本地分支，本次重跑实测输出 `Preparing worktree (new branch 'legacy')` / `HEAD is now at 8984af9 ...` 与 `Preparing worktree (new branch 'exemplar')` / `HEAD is now at e99ac49 ...`），直接使用本地分支名 `legacy` 与 `exemplar` 即可。
- **出错怎么办**：
  - `node` / `git` 找不到 → 先安装；`destination path ... already exists` → 已 clone 过直接复用。
  - `fatal: invalid reference: legacy`（常见于 `--depth 1` 浅克隆或 `--single-branch` 只拉了 `main`）→ 先把远端分支取回本地再挂 worktree，或改用远端引用挂载：
    ```bash
    git -C ./demo-app fetch origin legacy exemplar
    git -C ./demo-app worktree add ../legacy-ref origin/legacy
    git -C ./demo-app worktree add ../exemplar-ref origin/exemplar
    ```
  - 其他分支名不对 → 用 `git -C ./demo-app branch -r` 查看远端分支名；`../legacy-ref` 目录已存在 → 先 `git -C ./demo-app worktree remove ../legacy-ref` 清理或换目录名。

### 快 2：把套件复制进 `demo-app` 并提交
在 `demo-app/` 根目录执行下面命令（**当前 shell 需停留在 `demo-app/` 内**）。注意：`demo-app` 自带的 `.gitignore` 已经忽略 `node_modules/`、`dist/`、`coverage/`，下面用 `cat >> .gitignore` **追加**（不覆盖）`.migrate` / `.parity` 过程产物与清单文件，同时保留需入库的 `.parity/allowed-diffs.md`、`SUMMARY.md`、`config.json`：
```bash
cd demo-app
mkdir -p .github .vscode .parity
cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json
cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md
cat >> .gitignore <<'EOF'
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
npm install
git add .gitignore .github .vscode .parity/allowed-diffs.example.md
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: install frontend-migration-kit skills'
git status --short
```

- **应该看到**：`npm install` 正常完成（本次重跑中 `demo-app` 已跟踪的 `package-lock.json` 未被改动、无新增未跟踪锁文件）；`guard-commit` 打印 `✅ 提交前守卫通过：暂存区与工作区均未出现内部名称清单文件，可以安全提交。`；`git commit` 成功，最后一行 `git status --short` 输出为空。
- **关于单测范围**：`demo-app` 的 `vite.config.ts` 已预置 `test.include: ['src/**/*.{test,spec}.{ts,tsx}']`，不会误扫套件自带的 `parity-e2e.spec.ts`；若换用你自己的项目遇到 `@playwright/test` 缺失报错，按下方主线步骤 2 限定 `test.include`。
- **出错怎么办**：`guard-commit` 退出 `2`（命中清单）→ `git reset HEAD -- <清单文件>` 移除；退出 `3`（git 故障）→ 修复后重跑；两者都停止提交、严禁跳过。AST 扫描需本地 `typescript`（`demo-app` 已装；装在别处时设 `PARITY_TS_PATH`）。

**装好后怎么让 AI 接手（快 3、快 4 的首选主线）**：本套件的核心定位是「**你发指令，AI 按 Skill 手册自动调度子代理和脚本**」，只手工敲 `node` 会漏掉 Skill 里的子代理精读、集中拍板写回与后续调度。套件已复制进 `demo-app/.github/`，按你的 AI 助手选一种触发方式：
- **VS Code Copilot Agent**：在 Agent 会话依次发送 `/migrate-probe-exemplar`、`/migrate-probe-legacy`、`/migrate-plan`（装好后对应 `.github/prompts/*.prompt.md` 入口）。
- **Claude Code / Cursor / Codex / Antigravity 等**：直接把对应 `SKILL.md` 路径发给 AI 加载执行，例如：
  - `请按 .github/skills/migrate-probe-exemplar/SKILL.md 探测标杆 ../exemplar-ref`
  - `请按 .github/skills/migrate-probe-legacy/SKILL.md 探测老项目 ../legacy-ref`
  - `请按 .github/skills/migrate-plan/SKILL.md 生成迁移蓝图`
- **诚实边界**：**各家编辑器界面里点哪个按钮 / 菜单加载 prompt 或 skill 未在本次实测**；上面给出的是可直接复制发给 AI 的文字指令模板。

### 快 3：双源探测（首选：发给 AI 走 Skill）
在 `demo-app/` 根目录对应的 AI 会话里依次做标杆探测与老项目探测（标杆用独立外部目录 `../exemplar-ref`，不再拿目标项目自己当标杆）：

1. **标杆探测（`migrate-probe-exemplar`）**
   - **你发给 AI 的话**：VS Code Copilot Agent 发 `/migrate-probe-exemplar`（若未自动带上路径，补一句「标杆目录是 `../exemplar-ref`」）；其他客户端直接发：
     ```text
     请按 .github/skills/migrate-probe-exemplar/SKILL.md 探测标杆 ../exemplar-ref
     ```
   - **AI 按 `SKILL.md` 会做什么**（以下 AI 行为按 `SKILL.md` 规范说明，非编辑器点击实测）：严格只读标杆目录（不改标杆文件、不读 `.env*`），先运行 `migrate.mjs probe-exemplar --dir ../exemplar-ref`；随后**派发只读子代理**精读 `.migrate/exemplar-profile.json` 中的 `goldenSnippets`、`extraSnippets` 与 `stack.existingAiAssets`（如 `.github/copilot-instructions.md`），向 `.migrate/exemplar-playbook.md` **补写最多 1 页关键工程约定**（定制基类特有生命周期/上下文/注入方式、HTTP 封装与全局错误拦截、认证/Token 读取位置与 header 名（不记值）、高频组件用法与 `@web/test-runner` / Vitest / Jest 单测模板）；最后向你汇报 **4 行摘要**（技术栈、自定义基类与标签前缀、可继承 AI 资产数 `stack.existingAiAssets`、Golden 样板数 `goldenSnippets` + `extraSnippets`）并提示下一步发 `/migrate-probe-legacy`。
2. **老项目探测（`migrate-probe-legacy`）**
   - **你发给 AI 的话**：VS Code Copilot Agent 发 `/migrate-probe-legacy`；其他客户端直接发：
     ```text
     请按 .github/skills/migrate-probe-legacy/SKILL.md 探测老项目 ../legacy-ref
     ```
   - **AI 按 `SKILL.md` 会做什么**（按 `SKILL.md` 规范说明）：确认 `../legacy-ref` 存在后严格只读运行 `migrate.mjs probe-legacy --dir ../legacy-ref`；审阅 `.migrate/legacy-summary.md`（技术栈、文件/模块规模、Wave 0→4 分布、循环依赖、高频复用组件与鉴权信号）并输出精简摘要，提示下一步发 `/migrate-plan`；若老项目本地可启动且你同意，会提醒可选的动刀前安全网——录制老分支 P0 黑盒金标准（`parity.mjs e2e-run --mode record`，**录放全链路未在本次验证**）。

**等价底层脚本命令**（供手动执行或核对；**只跑 CLI 不会自动完成** Skill 里的只读子代理精读样板补写 playbook、摘要汇报与后续子代理调度）。在 `demo-app/` 执行：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs probe-exemplar --dir ../exemplar-ref
node .github/skills/migrate-core/scripts/migrate.mjs probe-legacy --dir ../legacy-ref
```

- **脚本真实 stdout**（本次干净临时目录重跑，两条退出码均为 `0`，与 stderr 分开捕获，字节级一致）：
  ```text
  ✅ 标杆新项目探测完成 -> .migrate/exemplar-profile.json & .migrate/exemplar-playbook.md
     技术栈: openwc | 构建: vite | 单测: web-test-runner | 标签前缀: demo-
  ✅ 老项目探测与依赖 DAG 生成完成 -> .migrate/legacy-profile.json & .migrate/legacy-summary.md
     技术栈: react | 文件: 15 | 模块: 9 | 循环依赖: 0
  ```
- **stderr 的内部名称清单提示（不会写进 `.migrate/` 产物或 stdout）**：每次探测前都会往 **stderr** 打印 `🧾 本地内部名称清单：...`：
  - 默认清单在主目录下时首行打印 `🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json`；当 `FMK_NEUTRALITY_HOME` 指向主目录之外（且位于所有 git 仓库之外）时，首行不打印绝对路径，而打印说明：`🧾 本地内部名称清单：neutrality-terms.json（目录在本机、仓库之外；未打印绝对路径，默认位于 <homedir>/.frontend-migration-kit，可用 FMK_NEUTRALITY_HOME 指定）`。
  - 首次空清单跑 `probe-exemplar` 时，本次重跑打印 `新增 10 条，当前共 10 条（仅保存在本机、仓库之外，绝不上传）` 并列出条目（`@fmk-demo/notice-board-exemplar`、`fmk-demo`、`notice-board-exemplar`、owner 名、`demo-` 标签与 `BaseElement` 等）；紧接着跑 `probe-legacy` 时打印 `新增 2 条，当前共 12 条...`（只新增老项目包名相关 2 条）。若清单已含全部候选，则显示 `新增 0 条，当前共 N 条...` 且**不打印条目列表**。请勿把这些条目复制进提交、报告或日志。
- **脚本产出的标杆与业务画像**（走 Skill 时 AI 会在这些文件基础上补写工程约定）：打开 `.migrate/exemplar-playbook.md` 与 `.migrate/legacy-summary.md` 可见——标杆命中 **7 类角色共 11 条 `goldenSnippets`**（http 1 / auth 1 / store 2 / router 1 / unitTest 2 / page 2 / component 2）、自定义基类 **`BaseElement`**（`stack.customBaseClasses`，另有公开基类 `LitElement`）、`demo-` 前缀 **6 个自定义标签**，以及可继承 AI 资产 **`.github/copilot-instructions.md`**（`stack.existingAiAssets`）；老项目聚合为 **15 个文件 / 9 个模块 / 0 循环依赖**，检出 **2 个高频复用组件**（`ConfirmModal`、`StatusBadge`）。
- **出错怎么办**：`❌ 未找到标杆新项目目录` / `❌ 未找到老项目目录` → `--dir` 路径不存在（确认 AI 或终端当前工作目录在 `demo-app/` 内）；`技术栈: vanilla | 文件: 0` → `--dir` 指错层级或指到了 `src`（读不到 `package.json`），老项目推荐指仓库根 `../legacy-ref`；若提示清单目录位于 git 仓库工作树内（exit `2`），把 `FMK_NEUTRALITY_HOME` 移到所有 git 仓库之外。

### 快 4：生成蓝图并一次性拍板（首选：发给 AI 走 Skill）
- **你发给 AI 的话**：VS Code Copilot Agent 发 `/migrate-plan`；其他客户端直接发：
  ```text
  请按 .github/skills/migrate-plan/SKILL.md 生成迁移蓝图
  ```
- **AI 按 `SKILL.md` 会做什么**（按 `SKILL.md` 规范说明）：先运行 `migrate.mjs plan --mode strict-parity --strategy auto`（默认 `strict-parity` 1:1 等价模式 + `auto` 策略；产品明确允许新需求变更时才用 `--mode spec-guided`），读取 `.migrate/migration-blueprint.md` 与 `.json`，把 **3 项待确认项**集中列给你**一次性拍板**（避免迁移途中反复停下问）：
  1. **`riskyLegacyPackages`**：标杆未安装的高风险/独有老依赖（保留兼容 / 替换为哪家 / 移除）。`fmk-demo` 本次共 7 项，其中 `react-router-dom` 在依赖替换表中标为 `NEEDS_DECISION`（标杆未检出路由库），需拍板替代路由方案。
  2. **`cycles`**：若存在循环依赖，确认先拆哪个公共接口/常量文件（`fmk-demo` 本次为 0 处，无需拆环）。
  3. **`componentReuseMap`**：若标杆存在同名自定义标签，高频公共组件会先标为 `REUSE_CANDIDATE`，**必须先完成 `props` / `events` / `slots` 契约核验**；仅当 `contractVerified === true` 才变 **`REUSE_EXEMPLAR_COMPONENT`** 强制复用，否则归入 **`MIGRATE_IN_WAVE_3`** 自主迁移（本次 `fmk-demo` 的 `ConfirmModal`、`StatusBadge` 因标杆未定义同名标签，直接归入 `MIGRATE_IN_WAVE_3`）。
  AI 会把拍板结果**写回 `.migrate/migration-blueprint.json`**（获准行为变更写入 `.parity/allowed-diffs.md`），随后提示你直接发 `/migrate-execute`（或发 `请按 .github/skills/migrate-execute/SKILL.md 执行迁移`）——总控会自动搭底座，并按波次派发独立子代理逐模块迁移、对账修复与独立裁判封板。

**等价底层脚本命令**（供手动执行或核对；**只跑 CLI 不会自动完成** 3 项集中拍板与写回蓝图、以及后续子代理调度）。在 `demo-app/` 执行：
```bash
node .github/skills/migrate-core/scripts/migrate.mjs plan --mode strict-parity --strategy auto
```

- **脚本真实 stdout**（本次干净重跑真实 **stdout** 两行，stderr 为空）：
  ```text
  ✅ 双源迁移蓝图已生成 -> .migrate/migration-blueprint.md
     路线: react -> openwc | 策略: parallel-branch | 波次模块: 9 | 风险老包: 7
  ```
  打开 `.migrate/migration-blueprint.md`，可核对本次重跑生成的关键蓝图内容：
  - **路线与波次**：`react -> openwc` / `parallel-branch` / `strict-parity`，Wave 0→4 共 **9 个模块**（W0 `constants-tickets`/`utils-ticketutils` → W1 `auth-session`/`api-client` → W2 `store-tickets` → W3 `comp-confirmmodal`/`comp-statusbadge` → W4 `pages-tickets`/`app-entry`），循环依赖 0、路径冲突 0。
  - **依赖替换表**：`moment` → **`dayjs`**、`redux` / `react-redux` → **`@lit/context`**、`webpack` → **`vite`**（均为 `REPLACE`）；`react-router-dom` 因标杆未检出路由库而标为 **`NEEDS_DECISION`**。可继承标杆 AI 资产 `.github/copilot-instructions.md` 也会写入蓝图。
  - **`riskyLegacyPackages`（7 项高风险老包）**：`react`、`react-dom`、`react-router-dom`、`@babel/core`、`@babel/preset-env`、`@babel/preset-react`、`jest`——**换成什么或是否保留由你一次性拍板，工具不替你决定**。
  - **组件复用映射（2 项）**：`ConfirmModal`、`StatusBadge`（各 2 处引用）因标杆未定义同名标签，蓝图直接标记为 `MIGRATE_IN_WAVE_3`（自主迁移，未触发 `REUSE_CANDIDATE`）。
- **出错怎么办**：`--mode` 常用 `strict-parity` / `spec-guided`，`--strategy` 常用 `auto` / `parallel-branch` / `in-place`（`auto` 在本场景解析为 `parallel-branch`）；CLI **不校验取值白名单**，写错会被原样写入蓝图，请按列表填写；未知 flag（如 `--bogus`、`--help`）报 `未知参数: --...` 并以退出码 `1` 退出（按源码核对）。两个 CLI 都没有 `--help`，**不带参数运行**可打印全部子命令（退出码 `0`）。

**想继续把这 9 个模块真正迁完**：直接照 [`Torres7707/fmk-demo` README](https://github.com/Torres7707/fmk-demo) 的「后续迁移主线指引」（含步骤 4~8 概览并回链本文），或直接接本文主线 [步骤 4~8](#步骤-4搭好新底座并登记)（注意主线文字与输出示例来自 `shop-app` 历史同栈走查，套到 `fmk-demo` 时目录用 `demo-app/`、标杆用 `../exemplar-ref`、路线为 `react -> openwc`）。

**换成你自己的项目怎么替换**：把快 1~快 4 里的目标项目目录 `demo-app/`、老分支 worktree `../legacy-ref`、标杆目录 `../exemplar-ref` 分别换成你自己的目标新项目路径、老分支 worktree 路径和标杆目录路径（暂无独立标杆可把 `probe-exemplar` 的 `--dir` 写成 `.`），`git worktree add` 的分支名 `legacy` / `exemplar` 换成你自己的分支名即可；若新项目原本没有 `test.include` 配置，记得按主线步骤 2 限定单测范围。

---

## 全生命周期主线（步骤 0~8）
本节步骤 0~8 是「**手工 CLI / 逐步核对路线**」，便于理解底层机制或逐条排错；日常实际迁移推荐走下方对照表「在 AI 助手里发」列的 `/migrate-*`、`/parity-*` Skill 触发路线，由 AI 按手册自动调度子代理和脚本，不必自己手工敲 `node`。

**示例目录口径（避免混淆）**：下文步骤 0~8 与[完整示例](#完整示例同一个仓库的老分支--新分支)沿用此前 6 模块同栈实跑项目 **`shop-app`** 的记录（`shop-app/` 并非 clone 套件后自动存在的目录），其中 `legacy` 为 React 16 + Redux + Webpack 4、`main` 为 React 18 + TS + Vite；除特别说明外命令都在 `shop-app/` 根目录执行。想零准备直接动手，请使用上方基于官方演练仓库 `Torres7707/fmk-demo`（目录为 `demo-app/`、`../exemplar-ref`）的 [3 分钟体验路径](#3-分钟体验路径)。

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
- **AI 资产继承与复用契约**：`worker-bootstrap` 合并 `stack.existingAiAssets` 时不覆盖套件 skills，而把标杆 `copilot-instructions.md` 追加到 `## Inherited Exemplar Conventions` 下（保留红线）。高频公共组件先给 `REUSE_CANDIDATE`（`contractVerified: false`）；AI 核对 `props`/`events`/`slots` 契约后置 `contractVerified: true` 并重跑 `plan`，`decision` 才变 `REUSE_EXEMPLAR_COMPONENT`；子串撞车或仅模板使用的标签不误配，无法复用则 `MIGRATE_IN_WAVE_3`。
- **断点续跑与鉴权熔断**：状态存于 `.migrate/state.json` 与 `.parity/state.json`；上下文紧张时先落盘（`mark-migrated`/`block-module`/`mark-fixed`/`quarantine`），新会话重发 `/migrate-execute` 续跑。`RETRY_LATER` 被波次跳过，由 `/parity-unblock` 或 `retry` 恢复；任何环节（含仓库 `commit-msg` hook 鉴权失败）鉴权受阻立即输出 `STATUS: AUTH_BLOCKED` 停机（`quarantine --auth-blocked` 记 `RETRY_LATER` 且不增隔离次数），交人恢复登录。

### 步骤 0：前置准备
**做什么**：确认本机环境，把本套件仓库 clone 到目标项目同级目录，想清楚 AI 助手怎么加载套件指令。 **在哪执行**：版本号检查与 clone 在任意目录；查子命令的 CLI **必须在已装好套件的项目根目录**（或本套件仓库根目录）执行，否则会报 `Error: Cannot find module '.../.github/skills/migrate-core/scripts/migrate.mjs'`。
```bash
node --version   # 本次走查在 Node v26 / npm 11 上验证；最低支持版本未在本次验证
git --version
git clone https://github.com/Torres7707/frontend-migration-kit.git frontend-migration-kit
# 已装好套件后，不带参数打印完整子命令列表（已验证）：
node .github/skills/migrate-core/scripts/migrate.mjs && node .github/skills/migrate-core/scripts/parity.mjs
```

- **应该看到**：两个版本号正常打印；`frontend-migration-kit/` 目录出现在当前目录。
- **看到别的说明**：`node` / `git` 找不到 → 先安装；`fatal: destination path 'frontend-migration-kit' already exists` → 已 clone 过直接用。两个 CLI **没有 `--help`**（会报 `未知参数: --help` 并以退出码 `1` 退出，按源码核对）；不带参数运行打印用法列表并以退出码 `0` 退出。
- **TypeScript 与依赖边界**：套件根 `package.json` 仅供自测，复制进业务仓库的 `.github/` 100% 零第三方运行时依赖。AST 扫描依赖目标项目的 `typescript`（先 `npm install`，确保本地 `node_modules/typescript` 可用）；装在别处时设 `PARITY_TS_PATH=<typescript 模块路径>`（查找顺序：`PARITY_TS_PATH` → cwd `package.json` → 附加目录 → 脚本自身；找不到 exit 1，按源码核对），勿把个人绝对路径写进仓库文件。

### 步骤 1：准备老代码和新代码
**做什么**：把新分支检出成目标新项目，把老分支挂成**同级**的只读参考目录。 **在哪执行**：仓库所在目录（示例里的 `workspace/`）。下面目录树与 Mermaid 图中的 `shop-app/`、`exemplar-app/` 是主线历史示例命名——在上方 `fmk-demo` 快路径演练中分别对应 `demo-app/`、`exemplar-ref/`（两者指代同一类角色，不要当成两套必须同时存在的目录）。目录与仓库内外位置关系如下（`../parity-e2e` 与 `~/.frontend-migration-kit` 都在业务仓库之外，`~` 即你的主目录 `<homedir>`）：
```text
workspace/
├── shop-app/        # 主线历史示例的目标新项目（main 分支；fmk-demo 演练对应 demo-app/）—— 后面所有命令都在这里执行
├── legacy-ref/      # 老分支只读参考目录（legacy 分支的 worktree）
├── exemplar-app/    # 主线通用标杆示例目录（可选；fmk-demo 演练对应 exemplar-ref/）
├── frontend-migration-kit/  # 本套件 clone（复制 .github/ 的来源）
└── parity-e2e/      # e2e-init 默认创建的仓库外黑盒对拍目录（../parity-e2e）
~/.frontend-migration-kit/   # 业务仓库之外的内部名称清单目录（与 workspace 同级或任意非 git 目录）
```
```mermaid
flowchart LR
    subgraph WS["workspace/（同级目录）"]
        T["shop-app/（主线示例目标新项目 main；fmk-demo 为 demo-app/）"]
        K["frontend-migration-kit/（套件 clone）"]
        E["exemplar-app/（主线通用标杆示例；fmk-demo 为 exemplar-ref/）"]
        L["../legacy-ref/（老分支只读 worktree）"]
        PE["../parity-e2e/（仓库外黑盒对拍）"]
    end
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
# 跨仓库 / 全新仓库写法（6 步指南要求；按源码/单测核对路径约束）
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
**做什么**：复制套件、补 `.gitignore`、**提交套件**，并把单测范围限定到业务源码。 **在哪执行**：目标新项目根目录（`shop-app/`）。 **命令**（实跑走查已验证）：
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

这份 `.gitignore` 只忽略过程产物，**保留需入库的 `.parity/allowed-diffs.md`、`SUMMARY.md`、`config.json`**（`bootstrap-done` 也会自动补两目录各自的 `.gitignore`，按源码核对）；直接忽略整目录则 `allowed-diffs.md` 不入库，团队协作不建议。`.vscode/settings.migration.example.json` 复制为 `.vscode/settings.json` 即免值守配置（放行 `migrate.mjs`/`parity.mjs`/`web-test-runner`/`vitest related`/`jest` 等）。
- **应该看到**：`git status --short` 输出为空（工作区干净）。
- **看到别的说明**：
  - 还有 `?? .github/...`、`?? .vscode/settings.json` → 套件没提交。探测完成之后 `wave-next` 会报 `DIRTY_WORKSPACE_ALERT`（探测之前它先返回 `RUN_PROBE_EXEMPLAR`，见步骤 5）。
  - 还有 `?? .parity/allowed-diffs.example.md` → `git add` 漏了它，补上后重跑。
  - 还有 `?? node_modules/...`、`?? dist/...` → `.gitignore` 没写或没生效。
  - 探测跑完多出 `?? .migrate/exemplar-playbook.md`、`?? .migrate/legacy-summary.md`、`?? .migrate/migration-blueprint.md` → 建议一并显式 `git add` 提交便于交接；不提交也不影响工具运行（脏文件门禁会跳过 `.migrate/` 与 `.parity/`，按源码核对）。
  - `guard-commit` 退出 `2`（命中清单）→ `git reset HEAD -- <清单文件>` 移除；退出 `3`（git 故障，fail-closed）→ 排查环境。两者都**停止本次提交**，严禁跳过。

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
**做什么**：让工具读标杆学写法、读老项目建依赖 DAG，并生成双源迁移蓝图。 **在哪执行**：目标新项目根目录。 **命令**：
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
- **人工模式（不带 `--json`）不是只报数量**：清单在主目录下时打印 `~/.frontend-migration-kit/neutrality-terms.json`；`FMK_NEUTRALITY_HOME` 在主目录外（且所有 git 仓库外）时只打印文件名与说明（`🧾 本地内部名称清单：neutrality-terms.json（目录在本机、仓库之外；未打印绝对路径，默认位于 <homedir>/.frontend-migration-kit，可用 FMK_NEUTRALITY_HOME 指定）`）。有新增条目时打印条目、「请勿复制到任何提交、报告或日志」与编辑指引；新增 `0` 条则不列条目。
- **带 `--json` 的模式**才只报数量，不打印条目与路径（同样走 `stderr`，stdout 为纯 JSON）：`🧾 本地内部名称清单已更新（新增 N 条，共 M 条，仅保存在本机、仓库之外）`。`.migrate/` 产物、`history.jsonl` 与 `--json` 输出均不包含清单路径或内部域名条目（按单测核对）。

**看到别的说明**：
- `❌ 未找到标杆新项目目录: ../exemplar-app` / `❌ 未找到老项目目录: ../nope` → `--dir` 指向的目录不存在，检查路径（已验证）。没有独立标杆时把第一条命令换成 `probe-exemplar --dir .`。
- `技术栈: vanilla | 文件: 0 | 模块: 0` → 目录存在但里面没有源码或 `--dir` 指错层级。老项目**推荐指到仓库根** `../legacy-ref`（能读到 `package.json`，技术栈识别正确）；指到 `../legacy-ref/src` 也能探测成功，但读不到 `package.json`，技术栈会退化成 `vanilla`（已验证）。
- `FMK_NEUTRALITY_HOME` 指向任何 git 仓库工作树内（含 symlink 解析后的真实路径）→ 探测以退出码 `2` 直接失败，不创建目录也不写入任何文件，将该环境变量改到所有 git 仓库之外后重试。报错绝不打印本机绝对路径：
  ```text
  ❌ 内部名称清单目录（~/...）位于 git 仓库工作树内，清单目录不得位于任何 git 仓库工作树内，为保证清单永不上传，已拒绝生成。请将 FMK_NEUTRALITY_HOME 移出所有 git 仓库工作树后重试。
  ```

  位于主目录外时前缀为 `❌ FMK_NEUTRALITY_HOME 指向的目录位于 git 仓库工作树内……`。
- `.migrate/exemplar-playbook.md` 里写「未自动匹配到样板文件」→ 标杆是空骨架，见步骤 1 的说明。
- 上面本节「应该看到」的 `shop-app` 输出节选来自 `--dir .`（目标新项目自身当标杆，老项目探测与 `plan` 同理）；而独立外部标杆推荐姿势（`probe-exemplar --dir ../exemplar-ref`）已在上方 `fmk-demo` 3 分钟体验路径中实跑验证（命中 `goldenSnippets` 与自定义基类 `BaseElement`）。

打开 `.migrate/migration-blueprint.md`：**`riskyLegacyPackages` 由你一次性拍板**（换新包还是保留）。蓝图另含依赖映射（`redux`→`@reduxjs/toolkit`、`moment`→`dayjs`、`enzyme`/`@vue/test-utils`→`@web/test-runner`、`webpack`→`vite` 等）、`PATH_CONFLICT`（同名 `.jsx`/`.tsx` 映射冲突）与 `componentReuseMap`（按源码/单测核对）；重跑 `plan` 保留 `contractVerified: true` 项，老分支已消失的模块归档到 `state.json` 的 `orphanedModules`。

### 步骤 4：搭好新底座并登记
**做什么**：让新项目骨架达到「类型检查 + 单测 + 构建全绿」并提交，然后告诉工具底座完成（可在蓝图后直接执行，无需先跑 `wave-next`，按集成测试核对）。 **在哪执行**：目标新项目根目录。 **命令**（`shop-app` 实跑走查已验证）：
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

`bootstrap-done` 自动桥接：补 `.migrate/`、`.parity/` 的 `.gitignore`；生成 `.parity/config.json`（写入 `lastLegacyHead` 与探测到的 `unitTest`，**保留**你预先手写的已有配置项，按单测核对）、`.parity/project-rules.json`（默认 `adapted: false` 与 `authRoutePatterns`），并合并 `.parity/modules.json`（不凭空插入幻影 `newPaths` 模块）。

底座没提交干净时会看到（退出码 2）：
```text
❌ 底座仍有未提交文件，请先提交全绿底座后再调用 bootstrap-done:
   -  M vite.config.ts
   ?? dist/index.html
   ?? src/smoke.test.ts
```

- **看到别的说明**：上面这类 `❌ 底座仍有未提交文件` → 把改动和新增文件显式 `git add` + commit 后重跑；`dist/` 忘了忽略就先补 `.gitignore`。
- 底座搭不起来：`node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason '<原因>'`（走查未触发，**按源码/单测核对**）：**第 1 次仅累加 `bootstrapFailCount`（1/2）并保持 `PENDING`；第 2 次才置 `bootstrapStatus = 'BLOCKED'`**（输出 `⚠️ 底座失败已记录 (N/2) | 状态: ... | 原因: ...`），此后 `wave-next` 返回 `BOOTSTRAP_BLOCKED`。`block-module <mod> --reason '<原因>'` 直接把模块标 `BLOCKED`，避免卡死波次。
- `guard-commit` 退出码 `2` / `3` → 处理同步骤 2：都停止本次提交，严禁跳过。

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

`worker-migrate` 标准动作（AI 执行 `/migrate-execute` 时自动遵循，按源码与手册核对）：

- **迁移链**：`start-migrate` → 读 `adapterReferences`、`goldenSnippets` / `extraSnippets` 与模块 `signals` → 检查 `REUSE_CANDIDATE` 组件契约 → 按 `module.oldPaths` 1:1 迁移逻辑与单测（禁用 `skip`、禁 mock 被测函数本身、要求通过数 > 0）。
- **验证与提交**：`typecheckCmd` + 定向单测 + `build` 全绿 → 显式 `git add` + `guard-commit` + 遵循 `recentCommitSubjects` 风格的**本地原子 commit（1 模块 = 1 笔）** → `mark-migrated [--new-paths a,b]`（失败用 `block-module --reason`）。`RUN_MIGRATE_MODULE` 还带 `exemplarExtraSnippets`、`hasCommitMsgHook` 等字段。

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

（另有两个异常态：`BOOTSTRAP_BLOCKED` 底座两次失败登记了 `BLOCKED`、`DEPENDENCY_BLOCKED` 上游模块没封板。） **看到别的说明**：
- `❌ Module "store-cart" is not eligible for codemod (requires codemodEligible === true && wave === 0).`（exit `1`，末尾句号按源码核对）→ **正常**：只有 `codemodEligible === true` 且 `wave === 0`（`effectiveWave === 0`、无 UI 语法与框架 import，`lit-element`/`lit-html`/`react-dom`/`next`/`nuxt` 都算框架代码）才机械转换安全顶层 CJS→ESM；`__dirname`/`require.resolve`/混用 `exports` 留给 AI。支持 `--force`、`--dry-run`，不合格模块由 AI 写。
- `❌ DEPENDENCY_BLOCKED: 模块 [pages-cartpage] 的前置依赖尚未 VERIFIED: comp-cartitem`（退出码 2，已验证）→ **正常**：上游模块哪怕已 `MIGRATED` / `FIXED` 但未独立封板 `VERIFIED` 都会拦住下游，按 `wave-next` 顺序来。若模块处于 `BLOCKED` 或 `RETRY_LATER`，`wave-next` 会跳过它继续调度其他可跑模块；若无模块可跑则返回 `DEPENDENCY_BLOCKED`。
- `DIRTY_WORKSPACE_ALERT` → 先提交或补 `.gitignore`（探测未完成时只会报 `RUN_PROBE_EXEMPLAR`/`RUN_PROBE_LEGACY`/`RUN_PLAN`）。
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

AI 执行细则（按 `worker-audit` / `worker-fix` 手册核对）：

- **出疑点与判疑点**：`audit` 按 API 次数差（3 次对 1 次产 2 条疑点并带 `countDiff`）、URL 去重、两遍常量解析出疑点。判疑点要读行号上下文，核对 query/body 与事件 `detail`/`bubbles`/`composed`；每批 10~15 条写 `.parity/tmp-diagnosis-batch.json` 调 `diagnose --input`，`verify-diagnosis` 前删除临时 JSON。
- **diagnose 严格校验**：`fp` 匹配让行号漂移导致 `id` 变化时仍能对上；JSON 格式错误、未知 ID/指纹、`evidence` 过短、未登记或模块不匹配的 `ALLOWED_DIFF` 均以退出码 `2` 拒绝。
- **修复侧「好坏剥离先落袋」**：通过的子集先原子 commit，卡死部分才 `quarantine`（只回滚本模块及同目录关联测试，不动无关测试；恢复前先落盘 `.patch` 与未跟踪备份）。`parity.mjs restore-patch` 遇未跟踪同名文件冲突不带 `--force` 时 exit `3`，补丁冲突可 `--3way` 或手工解（走查未触发，按源码/单测核对）。

**命令**（裁判侧，**另开一个独立会话 / 子代理**，严禁同一会话回退）：
```bash
node .github/skills/migrate-core/scripts/parity.mjs recheck utils-request
node .github/skills/migrate-core/scripts/parity.mjs run-tests utils-request --cmd 'npx vitest related --run src/utils/request.tsx src/utils/request.test.ts'
node .github/skills/migrate-core/scripts/parity.mjs mark-verified utils-request
```

`worker-recheck` 从四个维度复核：零新增回归与 `diffId` 合法性、残余疑点逐项核对、`git diff` 盲区（含截断文件补读）以及单测回执 + `config.typecheckCmd`。`recheck` 利用指纹账本跳过已 `EQUIVALENT` / `ALLOWED_DIFF` 且指纹未变的项，并标出 `newlyIntroduced` 新引入异常。 **应该看到**（真实输出节选；首行零疑点提示与末行完整版见下方说明）：
```text
✅ 对账清单已生成: .parity/utils-request-audit.md
   总活跃疑点: 3 | 已增量保存: 0 | 剩余待判: 3
✅ [utils-request] 100% 疑点 ID 核销校验通过 -> .parity/utils-request-diagnosis.md
✅ [utils-request] 测试通过 (3 passed)，回执已写入 .parity/snapshots/utils-request-test-receipt.json
✅ [utils-request] 已标记为 FIXED（最新 commit: 95bb68f），下一步将由独立裁判执行 recheck 交叉复审。
✅ 极速二轮复审单已生成: .parity/utils-request-recheck.md
🎉 [utils-request] 已通过独立交叉验证，正式封板 VERIFIED！
```

补充真实输出变体（按源码/走查核对）：零疑点 `audit` 打印 `✅ [constants-api] 零待查疑点（自动匹配 X + 账本免审 Y），已标记为 FIXED 等待独立裁判 RUN_RECHECK 复审封板。`；`mark-fixed` 相对 `baseHeadBeforeFix` 无新增提交时打印 `最新 commit: 无新增代码提交`；`mark-verified` 完整成功行带 `（复盘报告已同步更新至 .parity/SUMMARY.md）`（见完整示例）。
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
- `recheck` 输出末尾带 `⚠️ 修复 diff 已截断，待补读文件: ...`（diff 过长会截断，按源码核对）→ 裁判**必须**把列出的文件逐个 `git diff` / `git show` 补读完再裁决。
- `recheck` 复审单「新引入异常」`newlyIntroduced` 大于 0 → `mark-verified` 必须显式加 `--ack-new '<不少于 3 字符的理由>'` 确认知情放行，否则退出码 `2`；`--diff-id` 传了未在 `allowed-diffs.md` 登记的编号同样退出码 `2`（按源码与单测核对）。
- `mark-verified` 报缺少单测回执 → **仅当** `.parity/config.json` 配置了 `unitTest.framework` 且不等于 `'none'` 才校验回执（未配置或为 `none` 不强制，但强烈推荐始终跑）：先跑 `run-tests`（`--cmd` 或 `--`），实际通过数必须 > 0。
- `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=...」→ `recheck`/`run-tests` 后又有了新 commit，快照或回执 `head` 与当前 HEAD 不一致（工作区脏或非 `FIXED` 也 exit `2`）。**正确顺序：`recheck` → `run-tests` → `mark-verified`，中间不要插任何提交**；插了就重跑这两条。
- `run-tests` 报用法错误（退出码 `1`）→ **必须带命令参数**，脚本**不会**自动读 `.parity/config.json` 里的 `unitTest.runCmd`：
  ```text
  ❌ 用法: parity.mjs run-tests <module> --cmd '<command>' 或 parity.mjs run-tests <module> -- <argv...>
  ```

  `--cmd` 不走 shell，含 `; & | ^ ( ) < > % !`、`$(`、反引号或换行会被拒（exit `1`，提示「shell 元字符」，POSIX 与 Windows cmd 元字符均拦）；复杂命令写成脚本文件后用 `-- <argv...>` 传参（透传 argv 不走 `--cmd` 正则检查）。`run-tests` 能解析 Jest/Vitest/Web Test Runner/Node test/Mocha 通过数；测试进程非零退出透传其退出码，`passedCount === 0` 退出 `2`（元字符与退出码按源码/单测核对，缺参数报错已实跑验证）。
  ⚠️ 本文档所有命令里的 `<模块名>`、`<文件...>`、`<typescript 模块路径>` 都是**占位符**，必须换成真实值——`<` `>` 本身就在被拒绝的元字符里，照抄会被脚本直接拒掉。
- 裁判发现问题就打回：`node .github/skills/migrate-core/scripts/parity.mjs reopen <模块名> --reason '<精确到 文件:行号 的偏差>'`（走查真实用过一次）。第 1、2 次打回进 `REOPENED`；**第 3 次（`reopenAttempts > 2`）自动 `quarantine --permanent` 转 `BLOCKED`**（`permanentBlocked: true`，按源码/单测核对）。非鉴权 `quarantine` 第 1 次进 `RETRY_LATER`、第 2 次或 `--permanent` 进 `BLOCKED`，并记录 `.parity/blocked-report.md`。

**报告不是全部**：AST 只看分支 / API / 副作用 / 事件。纯配置、常量类差异（例如新代码多写了一个 `timeout: 30000`）**不会**被 `audit` 抓到——本次走查里这个差异最终是在修复阶段读 `git diff` 时按老分支删掉的。所以修复与复审阶段必须真的读 diff。
**独立裁判硬红线**：`recheck` 与 `mark-verified` 必须由**与修复者不同的独立会话或子代理**执行，**严禁同一会话回退**（各家客户端的隔离方式见「参考区 → 跨编辑器兼容与独立裁判协议」）。当前环境开不了独立会话时，就停在这里，把待复审模块清单交给人，另开全新会话完成 `RUN_RECHECK`——**绝不允许在同一会话里自行 `mark-verified`**。

### 步骤 7：循环到全部完成
**做什么**：回到 `wave-next`，重复步骤 5~6，直到全部模块封板，然后校验文件映射并出报告。 **在哪执行**：目标新项目根目录。 **命令**：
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

`parity.mjs` 调度与状态细节（按源码与单测核对）：

- **`next` 调度顺序**：`RUN_INIT` → `RESUME_FIX` → `DIRTY_WORKSPACE_ALERT` → `MAP_AND_ADAPT` → Layer 3→2→1 的 `RUN_RECHECK`（`FIXED`）→ `RUN_FIX`（`REOPENED`/`FIXING`/`AUDITED`）→ `RUN_AUDIT`（`AUDITING`/`PENDING`）→ `RUN_RETRY_FIX`（`RETRY_LATER`）→ `ALL_DONE`（写 `.parity/SUMMARY.md` 并推进 `lastLegacyHead` 水位线，`--dry-run` 不落盘）。
- **老分支增量追平**：`next` 自动检查老分支 `lastLegacyHead` 水位变化，老仓库有新提交时拉取并把受影响模块重置附上新 diff；也可手工 `sync-legacy [--from <rev>]`（未在本次验证）。
- **`status` 默认只读**：`parity.mjs status` 不改文件，加 `--apply` 才写入上游同步与自动推进老阻塞状态。

**看到别的说明**：
- `wave-next` 一直返回 `RUN_BOOTSTRAP` → 底座还没登记 `bootstrap-done`（回步骤 4）。
- `parity next --json` 一直停在 `"action": "MAP_AND_ADAPT"` → 分两种情况：
  - **迁移中途**：属**正常**，用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进波次循环，不要等 `parity next`。
  - **全部模块已 `VERIFIED`**：说明 `.parity/project-rules.json` 的 `"adapted"` 仍是 `false`，补完项目规则并置为 `true` 才会 `ALL_DONE`（本次走查是手工改的）。
  - 项目规则键含 `apiUrlRegex`、`httpCalleeRegex`、`uiFeedbackCalleeRegex`、`stripUrlPrefixes`、`authRoutePatterns`；后者默认只含 `/login`、`/signin`、`/oauth`、`/callback`、`/auth/callback`、`/sso`，自定义登录路由须自行加入（默认不会误伤 `/payment/callback`，按单测核对）。
- `verify-map` 报 `老分支文件覆盖率未达 100% (1/6)` → 老文件还没全部归入模块或 `deprecatedOldFiles`；迁移中途属正常，收官时必须 100%。`--strict-new` 会把未归属新文件也升为硬门禁（否则仅 ⚠️ 警告通过）。
- `dirty-check` 报脏文件（退出码 `2`）→ 先提交（或补 `.gitignore`）再继续；它同样会先跑清单守卫（命中清单退出码 `2`，非 git 目录 / git 失败退出码 `3`）。

### 步骤 8：收尾（清障 / 提测前终检 / 黑盒对拍）
**做什么**：处理剩余阻塞模块、做提测前反模式体检与契约单测、跑双端黑盒对拍。 **在哪执行**：目标新项目根目录。 **命令**：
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
`unblock-plan --json` 生成 `.parity/blocked-report.md`，按优先级归队：`ENV_OR_HOOK_WITH_PATCH`（环境或 `commit-msg` hook 鉴权/401——`access token`/`oidc`/`401` 归入此类，`SyntaxError: Unexpected token` 或代码行号 `:401:12` 不误判，按单测核对）→ `SHARED_TEST_OR_TYPE` → `DEEP_LOGIC`（每层 Layer 3→2→1），并附 `hasCommitMsgHook`、`recentCommitSubjects`。执行顺序：

1. 先处理 `dirtyWorkspaceAlert` / `resumeAction: RESUME_FIX` 以及 `inProgress` 中已是 `FIXED` / `REOPENED` 的模块（这些**不要** `restore-patch`，直接续修或进独立裁判）。
2. 共享预检（`unblock-shared.md`）：不改仓库 hook 的前提下检查 hook 鉴权，跑 `config.typecheckCmd` 与**一次**完整 `unitTest.runCmd` 收集 `KNOWN_UNRELATED_FAILURES`，一次修好共享测试 setup / 类型。
3. 按队列逐模块 `retry <name>`（或批量 `retry --all-blocked [--exclude a,b]`，重置为 `RETRY_LATER`）→ `unblock-module` 定向修复 → 全新独立裁判 `worker-recheck`（打回 1 次仍不过则 `quarantine --permanent`）。清零后再跑完整单测基线并 `parity.mjs report`；任何环节鉴权失败立即停止、跑 `report` 并提示恢复登录。

**2）`/parity-preflight` 提测前终检（`preflight` 扫描已实跑，结果 0 HIGH / 0 MEDIUM；修复 HIGH/MEDIUM 流程未在本次验证，按手册/源码核对）**：
`preflight` 无论发现多少问题都 **exit `0`**，报告与 `--json` 把 token/cookie/密码替换为 `[REDACTED]`，并输出 `CONTRACT_HOTSPOT_CANDIDATE (INFO)`（`.vue` 纯函数、Pinia store 等纯逻辑）。规则 React 5 / Vue 4 / Open-WC 5 条；`--stack` 支持 `react|vue|openwc|all` 或逗号组合（`vanilla` 跑 React）。Open-WC 仅 `createRenderRoot() { return this; }` 算 Light DOM（`return this.foo` 不算），避免误报作用域查询。完整 5 步流程：

0. `dirty-check` 确认干净 + `git log -n 5 --no-merges --format=%s` 了解近期提交风格。
1. `preflight [--stack react|vue|openwc|all]` 扫描。
2. 按批修 1~3 条 HIGH / MEDIUM：先查 `.parity/allowed-diffs.md` 是否属于合法差异，修完由独立裁判会话对对应模块跑 `parity.mjs recheck <mod>`。
3. 针对第 3 / 2 层的 `CONTRACT_HOTSPOT_CANDIDATE` 挑 5~15 个纯函数写 **Golden Input → Output 契约单测**（输入取自老分支行为基准）。
4. `e2e-init`（建到仓库外 `../parity-e2e`）→ 核对 `.parity/e2e-auth-profile.json`（补 `readySelector`、`authRoutes` 等，**绝不写密码**）→ 在 `../parity-e2e/parity-e2e.spec.ts` 用 5~10 条 P0 语义用例替换示例（优先 `getByRole`/`getByLabel`/`getByText`/`getByPlaceholder`，`caseName` 唯一 kebab-case，`rootSelector` 稳定，**保留辅助函数**）→ 循环 `e2e-run`：exit `2` 派 `preflight-e2e-fix.md` 修最多 2 轮；exit `5` 跑 `e2e-run --mode auth` 重采登录态。
5. 复跑 `preflight && node .github/skills/migrate-core/scripts/parity.mjs report` 收尾。

**3）仓库外黑盒对拍机制与 `e2e-run` 边界（`e2e-init` 边界已按单测核对，`record` / `verify` / 登录采集全链路未在本次验证）**：
- `e2e-init` 默认建在仓库外 `../parity-e2e`，业务 `package.json` 与 lockfile **零改动**；安装带 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 与 `--ignore-scripts --no-audit --no-fund`，复用本机 Chrome/Edge（支持 `PARITY_BROWSER_PATH`、无网 `--no-install`）。生成的 `package.json` 带 `"$parityE2e": true`、`"version": "1.1.0"`，scripts（`install`/`auth`/`codegen`/`record`/`verify`/`verify:headed`）统一走 `node run-e2e.mjs <name>`，Windows 下兼容 `.cmd`。
- **目录与 URL 安全门禁**（按单测核对，均退出码 `2`）：
  - `e2e-init --dir .` **永远拒绝**，加 `--allow-inside-repo` 也不行。
  - `--dir` 指向业务仓库内部（含父目录 symlink 指回仓库）且未加 `--allow-inside-repo` 时拒绝。
  - 目录已有非对拍 `package.json`（无 `$parityE2e: true` 且 name 非 `parity-e2e-runner`）时，即使 `--force` 也拒绝覆盖。
  - 远端非回环 URL（非 `localhost`/`127.0.0.1`/`[::1]`）或非 http 协议 URL，未加 `--allow-remote-url` 时拒绝。
- **已有文件保护**：合法对拍文件不加 `--force` 时跳过重写、保留手改内容；`.parity/e2e-auth-profile.json` 重跑默认深合并保留手动字段与未知键，仅 `--refresh-auth-profile` 重置。
- **黑盒比对**：冻结 `Date`/`Math.random`/`crypto.randomUUID`；比对出站 API（`outboundApis`）、`storage`、`ariaTree`（优先 `ariaSnapshot`，Shadow DOM 回退），支持可选截图与 `PARITY_SEMANTIC_HEADERS`/`storageAllowlist`，不依赖 `networkidle`；跨端口同步 Cookies/`localStorage`/`sessionStorage` 与 `auth-old.json`/`auth-new.json` 登录态（`auth-capture.mjs` 写入）。
- **录制安全**：`record` 默认拦截 `POST/PUT/PATCH/DELETE`（日志含 `PARITY_WRITE_BLOCKED_IN_RECORD`），仅显式 `--allow-real-writes`、`PARITY_ALLOW_REAL_WRITES=1` 或画像 `allowRealWrites: true` 才放行真实写请求。
- 脱敏 fail-closed：HAR、报告、终端输出中的 `Authorization`/`Cookie`/`Set-Cookie`/`x-auth-token`/`x-csrf-token` 及 URL-encoded、multipart（含嵌套）里的密码字段一律脱敏为 `[REDACTED]`；HAR 损坏、缺闭合边界、缺空行或嵌套超限时抛 `PARITY_HAR_REDACTION_FAILED` 并**删除未脱敏 HAR 文件**（按单测核对）。
- **服务复用、金标准与鉴权重试**（按单测核对）：
  - **端口与就绪**：端口已在跑且返回 2xx/3xx 时，未加 `--reuse-running` 或 `--no-autostart` 不静默复用陈旧服务，报 `PORT_ALREADY_IN_USE`（exit `4`）；`--no-autostart` 下服务未起（`SERVER_NOT_RUNNING`）或 404/500 未就绪同样 exit `4`。
  - **golden 新鲜度门禁**：`verify` 前强制校验 `golden/manifest.json` 存在，且 `manifest.legacyHead` 与各用例 `legacyHead` 非空并等于当前老分支 HEAD，否则退出码 `3`（`--allow-stale-golden` 可豁免）。
- **鉴权失效重试**：`verify` 遇 `PARITY_AUTH_EXPIRED` 自动重采 `new` 端认证态并**只重试一次 `verify`（绝不重跑 `record`）**；`--allow-real-writes` 的 `record` 登录态失效直接报 `AUTH_FAILED`（exit `5`），不重试也不重采。
- **看到别的说明**：`e2e-run` 退出码 4（`SERVER_FAILED`）→ 老/新服务没起来，原因写在 `.parity/e2e-report.md`：
```text
[SERVER_EXITED_EARLY] 老分支服务 进程在端口就绪前提前退出 (code=127, signal=none)。
sh: webpack-dev-server: command not found
提示：若老分支需要特定旧版 Node 环境，请手动启动 老分支服务 至 http://localhost:3000 后加 --reuse-running 重试。
```

按提示手动起服务，再 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run --reuse-running` 重试；命令可执行文件不存在（`ENOENT`/`SERVER_SPAWN_ERROR`）会立即中止并以退出码 `4` 结束（不会抛未处理 `error` 事件崩溃）。
**`e2e-run` 完整退出码对照（已按源码 `cmdE2eRun` 与单测核对）**：

| 退出码 | 含义（`status` / 场景） |
| --- | --- |
| `0` | 成功：`PASSED`（verify / all 通过）、`RECORDED`（record 完成）或 `--mode auth` 采集成功 |
| `1` | CLI / 安装类错误：非法 `--mode`（报 `❌ 无效的 --mode: <m>（仅支持 all\|auth\|record\|verify）`）、未知参数 `--...`、自动安装 `@playwright/test` 失败等未单列 `exitCode` 的错误 |
| `2` | `VERIFY_FAILED`（黑盒比对不一致）；以及参数/安全门禁拒绝：`--dir .`、仓库内 `--dir` 未授权、`--old-cmd`/`--new-cmd` 含 shell 元字符、非回环/非 http URL 未加 `--allow-remote-url` |
| `3` | `RECORD_FAILED`（录制阶段非登录态失败）；golden 新鲜度门禁失败（`manifest.json` 缺失、`manifest.legacyHead` 或用例 `legacyHead` 为 `null` 或与当前老分支 HEAD 不一致且未加 `--allow-stale-golden`） |
| `4` | `SERVER_FAILED`：服务 404/500 未就绪、启动超时、`START_CMD_MISSING`、`SERVER_NOT_RUNNING`（`--no-autostart`）、`PORT_ALREADY_IN_USE`、`SERVER_SPAWN_ERROR` / `ENOENT` / 进程提前退出 |
| `5` | `AUTH_FAILED`：登录态采集失败，或 `PARITY_AUTH_EXPIRED` 重采重试后仍失败（含 `--allow-real-writes` 下 record 鉴权失效不重试） |

`--json` 下 `e2e-run` 在 stdout 输出结构化结果（如 `"status": "RECORDED"`/`"PASSED"`），历史动作写入 `.parity/history.jsonl`（`E2E_RECORDED`/`E2E_VERIFY_PASSED`/`E2E_VERIFY_FAILED`/`E2E_RECORD_FAILED`/`E2E_SERVER_FAILED`/`E2E_AUTH_FAILED`）。

---

## 完整示例：同一个仓库的老分支 → 新分支
下面是一次真实历史走查的完整链路（示例项目 `shop-app`，`legacy` React 16 → `main` React 18 **同栈**迁移，6 个模块全部封板，**实跑走查已验证**；其中标「按源码核对」的补充说明除外）。它与上方 `Torres7707/fmk-demo` 演练（`legacy` React 16 → `main` Open-WC / Lit 3 **跨栈**迁移，9 个模块、独立标杆分支 `exemplar`）是**两个不同的实测示例**，目录、技术栈与输出数字不要混用。命令与输出都是 `shop-app` 实际结果节选，你把分支名换成自己的即可。`.gitignore` 与主线步骤 2 完全相同（此处不再重复 26 行代码块，直接用步骤 2 的精细版本）。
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
# 提交干净之后，它就让你去搭底座
$ node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json
{ "action": "RUN_BOOTSTRAP", "route": "react -> react", "strategy": "parallel-branch", "exemplarDir": ".",
  "referenceDoc": ".github/skills/migrate-execute/references/worker-bootstrap.md",
  "message": "请按标杆画像搭好最小可编译新底座（typecheck + test + build 全绿）并调用 migrate.mjs bootstrap-done。" }
# `.migrate/legacy-summary.md` 里能看到波次是怎么切出来的
- 当前技术栈：**react** (^16.14.0) | 构建：`webpack` | 状态库：`redux` | 路由：`none`
- 规模统计：**6** 个源码文件，聚合为 **6** 个模块，检出 **0** 处循环依赖
- 鉴权信号：`token-storage`（需登录：`是`）
## 拓扑波次分布（Wave 0 → 4）
- **Wave 0**（2 个模块）：`constants-api`, `utils-request`
- **Wave 2**（1 个模块）：`store-cart`
- **Wave 3**（1 个模块）：`comp-cartitem`
- **Wave 4**（2 个模块）：`pages-cartpage`, `app-entry`
# 底座登记后进入逐模块循环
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
# 裁判打回重修也真实发生过一次
$ node .github/skills/migrate-core/scripts/parity.mjs reopen store-cart --reason '新实现用原地修改 state 导致 useSyncExternalStore 快照引用不变，页面不重渲染'
🔄 [store-cart] 已打回 REOPENED（第 1/2 次），原因已追加至 .parity/store-cart-diagnosis.md
# 收官
$ node .github/skills/migrate-core/scripts/parity.mjs verify-map
✅ 模块映射校验通过: 老分支 6/6 (100%) 文件已全部覆盖，共 6 个模块。
$ node .github/skills/migrate-core/scripts/parity.mjs next --json
{ "action": "ALL_DONE", "totalModules": 6, "verifiedCount": 6, "blockedModules": [],
  "summaryReport": ".parity/SUMMARY.md",
  "message": "🎉 全项目流水线执行完毕！已通过交叉验证: 6/6 个模块，隔离阻塞: 0 个模块。" }
$ node .github/skills/migrate-core/scripts/parity.mjs report
✅ 复盘总结报告已生成: .parity/SUMMARY.md
# `.parity/SUMMARY.md` 节选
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
# `next --json` 第一步一定是 `MAP_AND_ADAPT`（未适配规则或未建模块映射时）
{ "action": "MAP_AND_ADAPT", "adapted": false, "existingModulesCount": 0,
  "uncoveredLegacyCount": 6, "uncoveredNewCount": 6,
  "referenceDoc": ".github/skills/migration-parity/references/worker-map.md" }
```

要点：
- `init` 首次生成的 `.parity/modules.json` 是**空的**（`"modules": []`），必须按 `.github/skills/migration-parity/references/worker-map.md` 的 3 层结构补齐映射（`layer 3` 请求/HTTP/鉴权与公共服务、`layer 2` Redux/Vuex → Zustand/Pinia 状态与业务服务、`layer 1` 页面/业务模块与组件），`verify-map` 才会通过。模块被 `bootstrap-done` 桥接过来时会自动带 `name` 与 `oldPaths`，收官前仍需把老文件 100% 覆盖。
- 老文件 100% 覆盖是硬门禁；淘汰文件写 `deprecatedOldFiles`（`{ "path": ..., "reason": ... }`），新框架入口写 `ignoredNewFiles`，`--strict-new` 严检未归属新文件。老分支后删的文件从 `oldPaths` 去掉但保留模块与 `newPaths`，记入 `legacyDeletedOldFiles` 生成 `LEGACY-DIFF-1` 提示（按手册核对）。`init` 的 `legacyRoot` 依次找 `../legacy-ref/src`、`../legacy-ref`，单测自动识别 `web-test-runner`/`vitest`/`jest`/`npm-test`（按源码核对）。
- `.parity/project-rules.json` 的 `adapted` 置为 `true` 之后，`next` 才会走到 `ALL_DONE`。
- **不要盲目重复 `init`**（**已按源码更正**）：每次重写 `config.json`，但按 `{ ...detected, ...existingConfig }` 合并，**已有键值（如手改的 `sinceRev`、`legacyRoot`）保留**，不强制重置基线；缺失项会重算，且存在 `.parity/modules-map.md` 时自动 `adopt`。收编第一轮成果请显式用 `adopt` 或 `init --round1-fixed`（**未在本次验证**）：`adopt` 仅把在 `allowed-diffs.md` 为本模块登记的 `ALLOWED_DIFF` 写入免审指纹，未登记的保持 `AUDITED`（按单测核对）。
- 修完模块后同样走 `start-fix` / `run-tests` → `mark-fixed` → **独立会话** `recheck` + `run-tests --cmd '...'` → `mark-verified`（有 `newlyIntroduced` 时加 `--ack-new`），规则与步骤 6 完全一致。

---

## 常见卡点与报错对照表
| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| `wave-next` 返回 `DIRTY_WORKSPACE_ALERT` | 工作区有未提交或未忽略文件（`.github/`、`.vscode/settings.json`、`node_modules/`、`dist/`） | 补 `.gitignore` 并显式 `git add` + commit 后重跑；探测未完成前会先报 `RUN_PROBE_EXEMPLAR`/`RUN_PROBE_LEGACY`/`RUN_PLAN` |
| `wave-next` 返回 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN` | 对应探测或蓝图还没跑（已验证） | 回步骤 3 依次跑 `probe-exemplar` → `probe-legacy` → `plan` |
| `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=...」 | `recheck` / `run-tests` 之后又有了新 commit（或工作区脏、状态非 `FIXED`） | 按 `recheck` → `run-tests` → `mark-verified` 的顺序重跑一遍，中间不要插提交；确认 `status` 为 `FIXED` 且工作区干净 |
| 复制 `.github` 后单测全红：`Failed to load url @playwright/test` | 套件自带的 `parity-e2e.spec.ts` 被测试框架扫到，而业务项目没装 `@playwright/test` | 把测试范围限定到业务源码（Vitest：`test.include: ['src/**/*.{test,spec}.{ts,tsx}']`） |
| `bootstrap-done` 报「底座仍有未提交文件」（退出码 `2`） | 底座没提交干净（改动、构建产物、新增测试文件） | 显式 `git add` + commit；`dist/` 忘了忽略就先补 `.gitignore` |
| `run-tests` 报 `❌ 用法: parity.mjs run-tests <module> --cmd '<command>' ...`（退出码 `1`） | 脚本**不会**自动读 `.parity/config.json` 的 `unitTest.runCmd`，必须显式给命令 | 写成 `run-tests <模块名> --cmd 'npx vitest related --run <文件...>'`，或 `-- <argv...>`；注意去掉 `<` `>` 占位符尖括号 |
| `start-migrate` 报 `DEPENDENCY_BLOCKED`（退出码 `2`） | 上游模块还没 `VERIFIED`（即使已 `MIGRATED`/`FIXED` 也不行） | 按 `wave-next` 给的波次顺序来，先把上游经独立裁判封板 |
| `codemod` 报 `is not eligible for codemod`（退出码 `1`） | 只有 `codemodEligible === true` 且 `wave === 0` 的纯逻辑模块能机械搬运 | 正常现象，这个模块直接由 AI 写 |
| `parity next` 一直返回 `MAP_AND_ADAPT` | 迁移中途属正常；收官后则是 `.parity/project-rules.json` 的 `adapted` 仍为 `false` | 中途用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进；收官时补完项目规则并把 `adapted` 置为 `true` |
| `git status` 一直有 `?? .parity/` 或 `?? .migrate/` | 精细 `.gitignore` 只忽略过程产物，目录里还有需入库的文件（模板、报告、映射） | 需入库的显式 `git add`；或改整目录忽略（代价：`allowed-diffs.md` 不入库）。工具脏检查默认跳过这两个目录 |
| `verify-map` 报老分支覆盖率未达 100%（退出码 `2`） | 还有老文件没归入任何模块或 `deprecatedOldFiles` | 迁移中途属正常；收官前补齐 `.parity/modules.json`，并用 `--strict-new` 严检未归属新文件 |
| `mark-verified` 报缺少单测回执（退出码 `2`） | 配置了 `unitTest.framework` 且非 `'none'` 时，还没跑 `run-tests`、回执 `passedCount` 为 0 或回执 `head` 过期 | 先 `run-tests <模块名> --cmd '<定向单测命令>'`，确保通过数 > 0 且随后无新提交（未配置框架或为 `none` 时不查此项） |
| `recheck` 提示 `⚠️ 修复 diff 已截断` | 改动太大，复审单只给了前段 diff | 裁判必须按列出的文件逐个 `git diff` / `git show` 补读完整改动再裁决 |
| `e2e-run` 退出码 4（`SERVER_FAILED`） | 老 / 新服务没起来（常见于老分支需要旧版 Node）、端口被占未加 `--reuse-running` 或命令不存在 | 手动启动服务后加 `--reuse-running` 重试，或释放端口；查 `.parity/e2e-report.md` 中的具体原因 |
| 重复执行 `parity.mjs init` | 每次都会重写 `.parity/config.json`（按源码更正：已有键值经 `{ ...detected, ...existingConfig }` 合并保留，不会强制重置已有 `sinceRev`；但存在 `modules-map.md` 时会自动触发 `adopt`，缺省键也会重算） | 已有 `.parity/` 的项目不要盲目重复 `init`；要收编第一轮成果用 `adopt` 或 `init --round1-fixed`（未在本次验证） |
| `audit` 报告里没有你明知道的差异 | AST 只看分支 / API / 副作用 / 事件，纯配置与常量类差异抓不到 | 在修复与复审阶段读 `git diff` 对照老分支手工核 |
| `guard-commit`（或 `bootstrap-done`/`mark-migrated`/`wave-next`/`parity.mjs` 的 `quarantine`/`restore-patch`/`mark-fixed`/`dirty-check`/`next`）退出码 `2` 或 `3` | `2`：清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）被暂存、未忽略或已跟踪；`3`：git 失败，fail-closed 拒绝放行 | `2`：`git reset HEAD -- <清单文件>` 移除并停止本次提交；`3`：修复 git 环境后重跑，同样停止提交 |

---

## 参考区
### 术语表
什么时候看这里：第一次读到蓝图、波次、封板、判定词等名词，想快速对齐含义时。

| 词 | 含义 |
| --- | --- |
| **标杆（exemplar）** | 一个**已经用新栈写过真实业务**的项目，AI 从它身上学写法样板（`goldenSnippets`）与可继承的 `.github/skills/`。快路径放在 `../exemplar-ref`（`exemplar-ref/`），主线历史示例放在 `../exemplar-app`（`exemplar-app/`） |
| **老项目参考目录** | 老分支代码的**独立只读目录**，默认 `../legacy-ref`（工具要求它在目标新项目之外） |
| **目标新项目** | 你要把老逻辑迁进去的新分支工作目录：快路径（`fmk-demo`）是 `demo-app/`（`main` 分支），主线历史示例是 `shop-app/`（`main` 分支） |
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
| `probe-legacy [--dir ../legacy-ref] [--json]` | 只读探测老项目、扫全库 `import/require` 建依赖 DAG 与 Wave 0→4 波次，写 `legacy-profile.json` / `legacy-summary.md`；目录不存在 exit `1` |
| `plan [--mode strict-parity\|spec-guided] [--strategy auto\|parallel-branch\|in-place] [--json]` | 双源比对生成 `.migrate/migration-blueprint.json` 与 `.md`；`mode`/`strategy` 不校验白名单、原样写入蓝图；缺探测画像 exit `1` |
| `bootstrap-done` | 校验底座工作区干净并登记 `DONE` 桥接 `.parity/`；底座有未提交文件 exit `2`；无蓝图 exit `1`；清单守卫失败 exit `2`/`3` |
| `bootstrap-fail --reason <msg>` | 累加失败计数：第 1 次保持 `PENDING`（`(1/2)`），第 2 次置 `BLOCKED`（使 `wave-next` 返回 `BOOTSTRAP_BLOCKED`） |
| `codemod <module> [--force] [--dry-run]` | 对 `codemodEligible` 且 Wave 0 的纯逻辑模块做确定性 CJS→ESM 转换；不符合资格 exit `1` |
| `wave-next [--json]` | 按 Wave 0→4 与 parity 桥接状态调度：探测门禁 → 脏检查 → `BOOTSTRAP_BLOCKED`/`RUN_BOOTSTRAP` → 跳过 `BLOCKED`/`RETRY_LATER`/`VERIFIED` → `DEPENDENCY_BLOCKED`/`RUN_MIGRATE_MODULE`/`RUN_PARITY_VERIFY`/`ALL_MIGRATED` |
| `start-migrate <mod>` | 登记 `MIGRATING`；前置依赖未全部 `VERIFIED` 报 `DEPENDENCY_BLOCKED` exit `2` |
| `mark-migrated <mod> [--new-paths a,b]` | 工作区干净（排除 `.parity/`、`.migrate/`）后标 `MIGRATED` 并同步真实存在的新路径到 `.parity/modules.json`；脏或守卫失败 exit `2`/`3` |
| `block-module <mod> --reason <msg>` | 登记模块 `BLOCKED` 与原因，避免波次循环无限卡死 |
| `guard-commit [--json]` | 显式清单守卫：命中清单文件 exit `2`，git 调用失败 fail-closed exit `3`，干净通过 exit `0`（`--json` 通过时输出 `{"ok":true,"leaks":[]}`） |
| `status` | 打印迁移波次看板与各状态计数（只读） |
| `report` | 生成 `.migrate/SUMMARY.md`，打印 `✅ 迁移总览报告已生成: <路径>` |

#### `parity.mjs`（`node .github/skills/migrate-core/scripts/parity.mjs`，24 个子命令）
| 子命令 | 说明与退出码 |
| --- | --- |
| `init [--round1-fixed]` / `adopt` | 初始化 `.parity/`（重写 config 但保留已有键；有 `modules-map.md` 时自动 `adopt`）/ 收编 v1 映射与诊断。`adopt` 匹配 `DIFF-[A-Za-z0-9_-]+`（允许字母/下划线后缀），仍须 `allowed-diffs.md` 登记校验才入账本，未登记保持 `AUDITED`；`diagnose`/`mark-verified` 仍严格要求 `DIFF-<数字>`。`adopt`、`init --round1-fixed` 未在本次验证 |
| `verify-map [--strict-new]` | 老分支文件 100% 覆盖门禁；覆盖率不足或 0 模块 exit `2`；未归属新文件默认警告，`--strict-new` 时 exit `2` |
| `status [--apply]` | 默认只读预览状态；`--apply` 才写入自动解除老阻塞 / 上游同步结果 |
| `next [--json] [--dry-run]` | 对账状态机下一步（含 `lastLegacyHead` 水位检查）；`--dry-run` 不写状态文件、不写 `SUMMARY.md` |
| `dirty-check [--json]` | 检查未提交脏文件（跳过 `.parity/` 与 `.migrate/`）；干净 exit `0`，脏或清单守卫命中 exit `2`，git 失败 exit `3` |
| `audit <mod>` | 生成 AST 双向疑点清单 `.parity/<mod>-audit.md`；零活跃疑点直接置 `FIXED`（仍待独立裁判 `RUN_RECHECK`） |
| `diagnose <mod> --input <file>` | 增量写入诊断（`.json` 数组或 `.jsonl`，按 `id` 或 `fp` 匹配）；JSON 坏、ID 未知、`evidence` 不足 3 字符、`ALLOWED_DIFF` 未登记或模块不符均 exit `2` |
| `verify-diagnosis <mod>` | 100% 疑点 ID 覆盖校验（不足 exit `2`）；`MISSING+EXTRA === 0` 直接置 `FIXED`（`needsCodeFix: false`），否则置 `AUDITED` |
| `run-tests <mod> --cmd '<command>'` 或 `run-tests <mod> -- <argv...>` | 定向单测并写 `<mod>-test-receipt.json`（含 `head`、`exitCode`、`passedCount`）。**必须显式传命令**，不读 `unitTest.runCmd`；缺参或 `--cmd` 含 shell 元字符 exit `1`；非零退出透传；通过数 `0` exit `2` |
| `start-fix <mod>` | 标记 `FIXING`，记录 `baseHeadBeforeFix`（续修保留最初基线）与 `preFixDirtyFiles`，打印基线 commit |
| `mark-fixed <mod>` | 先跑清单守卫并检查非既有脏文件（脏 exit `2`）；标 `FIXED`，打印最新 commit 或「无新增代码提交」 |
| `recheck <mod>` | 生成极速二轮复审单（账本免审跳过、新引入异常、截断提示），不改业务代码 |
| `mark-verified <mod> [--ack-new <理由>] [--diff-id <id>]` | 封板 `VERIFIED` 并更新 `.parity/SUMMARY.md`；要求状态 `FIXED`、工作区干净、`recheck` 快照 `head === HEAD`、（配置了 `unitTest.framework` 且非 `none` 时）回执 `head` 一致且通过数 > 0、`newlyIntroduced > 0` 时 `--ack-new` 非空、`--diff-id` 已登记；不满足 exit `2` |
| `reopen <mod> --reason <msg>` | 第 1、2 次打回 `REOPENED` 并把原因追加到 `<mod>-diagnosis.md`；第 3 次（`> 2`）转永久隔离 `BLOCKED` |
| `quarantine <mod> [--permanent\|--auth-blocked] [--reason <msg>]` | `--reason` 可选（默认 `连续门禁失败或物理硬阻塞`）；先备份模块内补丁与未跟踪文件再回滚；普通第 1 次 `RETRY_LATER`、第 2 次或 `--permanent` 进 `BLOCKED`；`--auth-blocked` 记 `RETRY_LATER` 鉴权熔断不增隔离次数；先跑清单守卫（未在本次验证） |
| `restore-patch <mod> [--force]` | 恢复前先跑清单守卫（命中 exit `2`，历史备份目录内含清单文件也拒绝）；无备份 exit `0`；文件冲突未加 `--force` 或补丁冲突 exit `3`（未在本次验证） |
| `retry <mod>` 或 `retry --all-blocked [--exclude a,b]` | 将阻塞模块重置为 `RETRY_LATER`（`quarantineCount: 1`）供清障重跑（未在本次验证） |
| `unblock-plan [--json]` | 汇总 `BLOCKED` / `RETRY_LATER` 等实时清障队列，去重同步 `.parity/blocked-report.md`，标记 `RESUME_FIX` / `dirtyWorkspaceAlert` |
| `sync-legacy [--from <rev>]` | 老分支新增需求一键增量追平（含已删文件 diff 保留；未在本次验证） |
| `preflight [--module <mod>] [--stack react\|vue\|openwc\|all] [--json]` | 多栈运行时反模式扫描与 `CONTRACT_HOTSPOT_CANDIDATE` 识别，敏感值脱敏 `[REDACTED]`；**无论发现多少 HIGH/MEDIUM 均 exit `0`** |
| `e2e-init [--dir ../parity-e2e] [--force] [--refresh-auth-profile] [--allow-inside-repo]` | 探测鉴权画像并在仓库外建 Playwright 工程（业务 `package.json` 零改动）；非法目录/远端 URL/业务 `package.json` 保护 exit `2` |
| `e2e-run [--mode all\|auth\|record\|verify] [--reuse-running] [--no-autostart] [--no-install] [--allow-real-writes] [--allow-stale-golden]` | 一键黑盒对拍；退出码 `0` 成功 / `1` 非法 `--mode`、未知参数、安装失败 / `2` `VERIFY_FAILED` 或 `--dir`/命令/URL 拒绝 / `3` `RECORD_FAILED` 或 golden 门禁失败 / `4` `SERVER_FAILED` / `5` `AUTH_FAILED` |
| `report` | 生成 `.parity/SUMMARY.md` 量化复盘报告，打印 `✅ 复盘总结报告已生成: .parity/SUMMARY.md` |

### 三大技术栈原生支持矩阵
什么时候看这里：确认你的老/新栈（React、Vue 2/3、Open-WC / Lit / 定制框架）被支持到什么程度，以及 `preflight` 具体查哪些规则。

| 能力 | React | Vue (2/3) | Open Web Components (Lit/定制) |
| --- | --- | --- | --- |
| 模板与分支 AST 扫描 | JSX `&&` / `??` / 三元 | `.vue` `<template>` `v-if` / `v-else-if` / `v-show` + `contracts`（`v-model` / `v-for` / `slot`） | `html\`...\`` `when()` / `?attr=${...}` / `&&` / `??`（含嵌套模板，识别模板守卫与条件） |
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
- 本地词表（可选、不入库）：`FMK_NEUTRALITY_TERMS`（JSON 字符串数组）**非空才完全覆盖**其它来源（空值视为未设置，按单测核对）；缺省时合并仓库根 `.neutrality-terms.local.json`（已忽略）与本机清单（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 改目录）。`lint` 与测试按该词表扫描 `.github/`、`README.md`、`CHANGELOG.md`、`.parity/`、`.vscode/`。
- 提交拦截与防泄漏守卫：`guard-commit` 与 `bootstrap-done`/`mark-migrated`/`wave-next`/`parity.mjs quarantine`/`restore-patch`/`mark-fixed`/`dirty-check`/`next` 共用同一 fail-closed 守卫（命中 exit `2`，报 `清单文件不得提交，请从暂存区移除` 并列出脱敏合并后的路径；git 失败 exit `3`）；`restore-patch` 恢复前还检查历史/手动备份目录是否残留清单文件；`npm run lint` 的 `[terms-leak]` 也拒绝被 git 跟踪的清单文件。

### 内部名称清单
什么时候看这里：担心团队专有包名、域名、组件标签前缀被 AI 或报告带出仓库，或想手动维护本机屏蔽词表。探测（`probe-exemplar`/`probe-legacy`）时工具自动识别疑似内部专有名称，在**本机、仓库之外**生成清单，供 `npm run lint` 与测试自检。
- **什么时候生成**：第一次运行 `probe-exemplar` 或 `probe-legacy` 时自动生成；再次探测只做并集。
- **识别哪些名称**：
  - **包名与仓库地址**：`package.json` 的 `name`/`scope`/`repository`/`homepage`/`bugs`（跳过 `author`/`maintainers`/`contributors`）、依赖里的非公共 scope、`repository`/`homepage` 与 git remote（`origin`/`upstream`）的主机及 owner/repo 段。
  - **自定义标签与基类**：自定义元素标签前缀与内部标签、自定义基类（排除 `LitElement`/`HTMLElement` 等公开基类）及其来源模块。
  - **源码与 `.npmrc` 主机**：源码里出现的非公共主机名（如内网域名），以及 `.npmrc` 的 `registry=` 主机行。
  - **排除规则**：通用词（`login`/`user`/`api`/`src`/`components`/`common` 等）、长度 < 3 的过短候选与纯数字一律不入清单。
- **放在哪里**：默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`（顶层 JSON 字符串数组），可用环境变量 `FMK_NEUTRALITY_HOME` 覆盖目录；同目录下另有 `neutrality-terms.state.json` 记录曾经自动识别过的候选 `autoTerms`（用来避免把你手动删掉的自动条目再加回来）。
- **目录必须在仓库之外（强制）**：生成前用 realpath 解析真实路径（含 symlink），只要落在**任何** git 仓库工作树内（工具仓库、当前项目、被探测项目及其 worktree、无关第三方仓库、清单目录自身所属仓库，`root` 或未跟踪子目录都一样），探测直接失败并给中文提示，不建目录、不写文件。自身判定靠文件系统向上找 `.git`（目录或指针文件），不依赖 git 可执行文件。
- **终端输出不泄露本机绝对路径**：人工模式 stderr 只打印缩写路径（主目录下显示 `~/...`）或文件名加「本机、仓库之外」说明，仍打印条目与手动增删指引；`--json` 只报数量。`.migrate/`、`.parity/`、仓库外 e2e 产物与 `unblock-plan`/`report`/`e2e-init` 输出均不含清单绝对路径或完整 state 内容块。
- **为什么不会上传**：
  - **仓库外存放与 ignore**：清单在仓库外，`git add -A` 拿不到；探测把三个清单文件名幂等追加进 `.git/info/exclude`（仅当仓库根确实存在其中之一时才补根 `.gitignore` 对应行，不无谓弄脏工作区）。
  - **提交守卫覆盖与去重**：`guard-commit` 与 `bootstrap-done`/`mark-migrated`/`wave-next`/`parity.mjs quarantine`/`restore-patch`/`mark-fixed`/`dirty-check`/`next` 拦截 `tracked`/`staged`/`worktree`（未忽略工作区）的清单文件，含 `.parity/` 内未忽略者（普通脏检查跳过 `.parity/`，守卫不跳过）。同一文件多处命中按规范化路径去重合并为一条报告。
  - **fail-closed 与特殊文件名**：git 调用失败一律非零退出（`exitCode = 3`），绝不当作「没有清单」放行；路径解析用 `-z` 与 `--name-status`，带引号、换行、反斜杠或重命名的文件名也无法绕过（大小写不敏感、兼容 Windows 分隔符）。
- **怎么手动增删**：直接编辑该 JSON 数组即可。手动添加的条目永远保留；手动删除的自动条目不会在下次探测时被重新加回。清单或状态文件 JSON 损坏时探测会报错退出并**原样保留损坏原文件与清单**，不会静默覆盖或丢失手动删除记录。
- **安全边界**：识别对被探测项目严格只读，绝不读 `.env*`，不把作者姓名或邮箱写进清单；`.npmrc` 按行流式读取，含鉴权关键字（`auth`/`token`/`passw`/`secret`/`cert`/`key`，不区分大小写）的行整行丢弃。标杆自身包名/标签前缀属迁移画像核心数据，不从 `.migrate/exemplar-profile.json` 逐条抹去，但完整清单数组与本机路径绝不写入仓库产物（按源码与单测核对）。

### 本文档的验证状态
什么时候看这里：判断 README 里某条命令、平台、技术栈或流程是「已经实跑验证过」还是「只核对了源码/尚未触发」，避免把未验证能力当成已承诺结果。
**已验证**：本文标「实跑走查已验证」的命令与脚本输出均在 **bash** 下实跑验证（Windows / Linux 未在本次验证，见下；其余按 `SKILL.md` 规范或源码/单测核对的条目均已单独标明），共有两条端到端实跑链路：

- **官方演练仓库 [`Torres7707/fmk-demo`](https://github.com/Torres7707/fmk-demo)（React 16 → Open-WC / Lit 3，9 模块跨栈）**：
  - 3 分钟轻路径已在干净临时目录重跑（隔离 `FMK_NEUTRALITY_HOME`）：普通默认分支 clone、直接以本地分支名 `legacy` / `exemplar` 挂双 worktree（`legacy-ref` / `exemplar-ref`）、套件复制与 `.gitignore` 追加后 `npm install`（`package-lock.json` 未变）→ 显式 `git add` → `guard-commit` → 本地 commit（工作区干净）。
  - 独立标杆 `probe-exemplar --dir ../exemplar-ref`：路线识别 `openwc` / Vite / `web-test-runner` / 标签前缀 `demo-`（6 个自定义标签），命中 7 类角色共 **11 条** `goldenSnippets`，识别自定义基类 **`BaseElement`** 与可继承 AI 资产 **`.github/copilot-instructions.md`**。
  - `probe-legacy --dir ../legacy-ref`：**15 文件 / 9 模块 / 0 循环依赖**、**2 个高频复用组件**（`ConfirmModal`、`StatusBadge`）。
  - `plan --mode strict-parity --strategy auto`：路线 **`react -> openwc`**、`parallel-branch`、9 波次模块、**7 个风险老包**；依赖映射含 `moment -> dayjs`、`redux`/`react-redux -> @lit/context`、`webpack -> vite`，`react-router-dom` 为 `NEEDS_DECISION`。
  - 完整迁移走查（在临时目录完成，未污染远端分支）：Wave 0→4 共 **9/9 模块 VERIFIED**（全部由独立裁判子代理按 `worker-recheck.md` 执行 `recheck` / `run-tests` / `mark-verified` 封板）；`verify-map` 与 `verify-map --strict-new` 均为 **15/15（100%）**；累计核销 **1 处 `MISSING`、2 处 `EXTRA`**；独立裁判真实打回并推动修复 **3 处 Lit 缺陷**（`&&` 渲染 `"false"` 字面量、`@property` 默认值条件误触发、store 覆写未保存表单输入）；`preflight --stack openwc` 为 **HIGH: 0 / MEDIUM: 0**，Vitest **20/20** 通过、Vite build 通过。
  - 注：上文「3 分钟体验路径」快 3、快 4 中 Skill 触发后的 AI 子代理精读补写 playbook 与三项集中拍板写回为**按对应 `SKILL.md` 规范说明**，各家编辑器内点击加载 prompt/skill 的界面路径未实测。
- **历史同栈示例 `shop-app`（React 16 → React 18，6 模块同栈）**：6 个模块全部迁完并封板。两个 CLI 的子命令清单与下列子命令的用法已在实跑中验证：
  - **`migrate.mjs`**：`probe-exemplar` / `probe-legacy` / `plan` / `status` / `wave-next` / `start-migrate` / `codemod` / `mark-migrated` / `bootstrap-done` / `guard-commit`（干净通过、`--json`、暂存与工作区拦截 exit `2`、git 不可用 fail-closed exit `3`）/ `report`。
  - **`parity.mjs`**：`init` / `verify-map`（含 `--strict-new`）/ `next` / `status` / `audit` / `diagnose` / `verify-diagnosis` / `start-fix` / `mark-fixed` / `recheck` / `run-tests` / `mark-verified` / `reopen`（真实打回 1 次）/ `dirty-check` / `report` / `unblock-plan`（返回 0 阻塞）/ `preflight`（0 HIGH / 0 MEDIUM）/ `e2e-init` / `e2e-run`（只验证到「老服务起不来 → 退出码 4」）。
- **内部名称清单 stderr 提示**：人工模式主目录与 `FMK_NEUTRALITY_HOME` 位于主目录外、`--json` 模式、同名新增 `0` 条 / 不同名新增 `1` 条，以及 `FMK_NEUTRALITY_HOME` 指向仓库内 exit `2` 拦截。

其余标「按源码/单测核对」的细节（两个 CLI 全量子命令清单、退出码分支、`init` 合并语义、`bootstrap-fail` 第 2 次才 `BLOCKED`、`reopen` 第 3 次永久隔离、`e2e-run` 退出码 `0~5`、`preflight` 14 条规则 ID、清单边界与守卫规则）均已对照 `.github/skills/migrate-core/scripts/` 源码与 `tests/*.test.mjs` 逐项确认，但不在这两条实跑链路内。
**未在本次验证**（不要当成本文已经替你验过）：
- `parity.mjs e2e-run` 的真实登录与 record / verify 录放全链路（需要可启动的老新服务 + 真实登录；上文录老分支 P0 金标准仅为可选项提醒）。
- 各家 AI 编程助手界面里加载 `.github/prompts/*.prompt.md` 或 `.github/skills/*/SKILL.md` 的具体点击路径。
- `/parity-unblock` 的真实清障流程（走查中 `unblock-plan` 返回 0 个阻塞模块）。
- Windows / Linux 环境；**Vue → Open-WC** 实栈迁移（已实跑验证的是 React 16 → Open-WC 跨栈与 React 16 → React 18 同栈）。
- `parity.mjs` 的 `quarantine` / `restore-patch` / `retry` / `sync-legacy` / `adopt` / `init --round1-fixed`，以及 `migrate.mjs` 的 `block-module` / `bootstrap-fail`（子命令存在，且多数已由单测覆盖，但走查没有触发它们的真实业务场景）。
- `parity.mjs preflight` 修复 HIGH / MEDIUM 隐患的流程（两次走查扫描结果均为 0 条 HIGH / MEDIUM）。
- 最低 Node 版本要求（实跑环境为 Node v26 / npm 11）。

## License
[MIT](./LICENSE)

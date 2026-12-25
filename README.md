# frontend-migration-kit

双源驱动、零外部第三方运行时依赖的**前端升级重构全生命周期 Agent Skills 套件**：让 AI 把老分支的业务逻辑 1:1 迁进新分支，并自动对账「漏了哪些逻辑、多写了哪些逻辑」。

> **核心公式：`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

原生覆盖 **React / Vue / Open Web Components（含基于 `open-wc` / Lit 定制的团队内部框架）**，重点打磨 **`Vue → Open-WC`** 与 **`React → Open-WC`** 两条迁移动线；整合升级自 `copilot-migration-parity`（`v2.5.1`）。

> 第一次接触？直接看下面的「快速开始（步骤 0~8）」。本文命令大多在 bash 下真实跑通过（示例项目 `shop-app`：老分支 `legacy` → 新分支 `main`，6 个模块全部迁完并封板）；没验证过的部分都逐条标注了「未在本次验证」，汇总见步骤 8 的「本文档的验证状态」。

---

## 这个工具解决什么问题

- **写法跟新栈，业务逻辑跟老代码**：让 AI 直接把老代码"翻译"成新栈，它最容易顺手"优化"——把老分支里看起来像 bug 的判断改掉、漏掉鉴权头、擅自加超时兜底。本套件把两件事拆开：**写法**学标杆新项目，**业务逻辑**以老分支为唯一标准答案。
- **自动对账，抓漏逻辑 / 多逻辑**：每个模块迁完立刻做 AST 双向对账，产出「老有新无（疑似漏逻辑）」「新有老无（疑似擅自新增）」的疑点清单，逐条核销后才允许封板。
- **独立裁判交叉复审**：修复者不能自己盖章，必须由**另一个会话 / 子代理**复审通过才能 `mark-verified`。
- **全程留痕**：每个模块的疑点、修复 commit、单测回执都落在 `.parity/` 里，最后生成量化复盘报告。

## 它不替你做什么

- **不写业务代码**：代码与单测由 AI 助手写，本套件只负责探测、调度、对账、留痕。
- **不做产品决策**：老分支里看起来像 bug 的行为默认 1:1 保留；要改必须走 `.parity/allowed-diffs.md` 登记 `diffId`。
- **不替你启动服务、不替你登录**：黑盒对拍要求你自己能起老 / 新两个服务并完成登录。
- **不替你 push、不替你跳过仓库门禁**：只做本地原子 commit，严禁 `git push`、严禁 `--no-verify`。
- **不替你拍板高风险老包**：蓝图里列出的 `riskyLegacyPackages` 需要你一次性确认换成什么。

## 你和 AI 怎么分工

| 角色 | 负责什么 |
| --- | --- |
| **你** | 准备老 / 新两个代码目录；装套件并提交；拍板蓝图里的风险老包；**另开一个独立会话当裁判**；最后看报告 |
| **AI 助手** | 读 `.github/skills/*/SKILL.md` 指令，写业务代码与单测，按差异报告逐条修复 |
| **`migrate.mjs`** | 探测标杆与老项目、生成迁移蓝图、切波次、告诉你"下一步该干什么" |
| **`parity.mjs`** | AST 对账、状态机、疑点核销、单测回执、清障、提测前终检、黑盒对拍 |

## 术语表

| 词 | 含义 |
| --- | --- |
| **标杆（exemplar）** | 一个**已经用新栈写过真实业务**的项目，AI 从它身上学写法样板（`goldenSnippets`）与可继承的 `.github/skills/`。示例里放在 `../exemplar-app` |
| **老项目参考目录** | 老分支代码的**独立只读目录**，默认 `../legacy-ref`（工具要求它在目标新项目之外） |
| **目标新项目** | 你要把老逻辑迁进去的新分支工作目录，本文示例是 `shop-app/`（`main` 分支） |
| **模块（module）** | 对账的最小单位：一组老路径 `oldPaths` 对应一组新路径 `newPaths` |
| **波次（Wave 0→4）** | 按依赖拓扑切出的迁移顺序：Wave 0 常量/工具 → 1 HTTP/鉴权 → 2 状态/服务 → 3 公共组件 → 4 页面/路由 |
| **底座（bootstrap）** | 新项目的最小可编译骨架：`typecheck` + 单测 + `build` 全绿并已提交 |
| **对账（parity）** | 新旧两边 AST 双向比对，产出疑点清单 |
| **疑点 ID** | 报告里每条差异的唯一编号（如 `EFF-OLD-1`、`DEC-NEW-1`），诊断与核销都按它走 |
| **判定词（verdict）** | 登记诊断时每条疑点的结论，只能是四选一：`MISSING`（老有新无，漏逻辑了）、`EXTRA`（新有老无，多写了）、`EQUIVALENT`（写法不同但行为等价）、`ALLOWED_DIFF`（已在 `.parity/allowed-diffs.md` 登记 `diffId` 的合法差异） |
| **封板（VERIFIED）** | 模块通过独立裁判复审后的终态 |
| **独立裁判（`RUN_RECHECK`）** | 与修复者**不同会话 / 子代理**的复审者，只判定通过或打回，不改业务代码 |
| **白名单差异** | 人工确认允许保留的行为差异，登记在 `.parity/allowed-diffs.md` 并带 `diffId` |
| **只读 worktree** | 用 `git worktree add` 挂出来的老分支目录，迁移全程不允许改它 |

---

## 快速开始（步骤 0~8）

约定：示例项目叫 `shop-app`，同一个 Git 仓库两条分支——老分支 `legacy`（React 16 + Redux + Webpack 4）、新分支 `main`（React 18 + TS + Vite）。目录长这样：

```text
workspace/
├── shop-app/        # 目标新项目（main 分支）—— 后面所有命令都在这里执行
├── legacy-ref/      # 老分支只读参考目录（legacy 分支的 worktree）
└── exemplar-app/    # 可选：标杆新项目
```

### 步骤 0：前置准备

**做什么**：确认本机环境，把本套件仓库 clone 到目标项目同级目录，想清楚 AI 助手怎么加载套件指令。

**在哪执行**：版本号检查与 clone 在任意目录；后面两条查命令的 CLI **必须在已装好套件的项目根目录**（或本套件仓库根目录）执行，否则会报 `Error: Cannot find module '.../.github/skills/migrate-core/scripts/migrate.mjs'`。

**命令**：

```bash
node --version   # 本次走查在 Node v26 / npm 11 上验证；最低支持版本未在本次验证
git --version

# 把本套件 clone 到与目标项目同级的目录（步骤 2 要从这里复制 .github/）
git clone <本仓库地址> frontend-migration-kit
```

**应该看到**：两个版本号正常打印；`frontend-migration-kit/` 目录出现在当前目录。

**看到别的说明**：`node` 找不到 → 先装 Node.js；`git` 找不到 → 先装 git；`fatal: destination path 'frontend-migration-kit' already exists` → 已经 clone 过，直接用。

还需要知道三件事：

1. **AST 对账依赖 `typescript`**：先在目标新项目执行 `npm install`，确保本地 `node_modules/typescript` 可用；如果 `typescript` 装在别处，运行 CLI 前设置环境变量 `PARITY_TS_PATH=<typescript 模块路径>`（不要把个人绝对路径写进仓库文件）。
2. **AI 助手怎么加载指令**：**VS Code Copilot Agent** 用 `.github/prompts/*.prompt.md`；**Claude Code / Codex / Cursor / Antigravity** 直接加载 `.github/skills/<name>/SKILL.md`。
   - ⚠️ **未在本次验证**：各家助手界面里点哪里加载 prompt / skill 的具体路径（本次走查是直接用命令行调 CLI 验证的）。
3. **查命令的小技巧**（已验证）：两个 CLI **没有 `--help`**（会报「未知参数」），**不带参数运行会打印完整子命令列表**：

```bash
node .github/skills/migrate-core/scripts/migrate.mjs
node .github/skills/migrate-core/scripts/parity.mjs
```

### 步骤 1：准备老代码和新代码

**做什么**：把新分支检出成目标新项目，把老分支挂成**同级**的只读参考目录。

**在哪执行**：仓库所在目录（示例里的 `workspace/`）。

**命令**：

```bash
# 1) 目标新项目：切到新分支
cd shop-app
git checkout main            # 新分支：React 18 + TS + Vite 起步骨架
cd ..

# 2) 老分支挂成同级只读目录 ../legacy-ref（工具默认就找这个目录）
git -C ./shop-app worktree add ../legacy-ref legacy
```

**应该看到**：`Preparing worktree ... HEAD is now at ... legacy`；`ls` 能看到 `shop-app/` 与 `legacy-ref/` 并排。

**看到别的说明**：

- `fatal: invalid reference: legacy` → 老分支名不是 `legacy`，用 `git -C ./shop-app branch -a` 查真实分支名。
- `../legacy-ref` 已存在 → 换个目录名，并在后续命令里用 `--dir` 显式指过去。
- **还没有新分支**：在 `shop-app/` 里 `git checkout -b main` 从老分支拉一条新分支，再把骨架改成新栈（能跑通 `npm install` + `npx tsc --noEmit` + 单测 + `npm run build` 的最小骨架即可）。
- **新项目从零开始**（不是同一个仓库）：在空目录里 `git init` 之后再继续。

**为什么老代码要另开一个目录**：工具要求老代码在**目标新项目之外**的独立目录里，并且**只读**——迁移全程不允许改老代码；放在同级目录还能避免老分支的 `node_modules` / 构建产物污染新项目。所以**不要**在目标新项目内部 `git worktree add` 出老分支。

**标杆从哪来**：标杆最好是**已经用新栈写过真实业务**的项目（示例里放 `../exemplar-app`）。暂时没有的话，可以先拿目标新项目自己当标杆（`--dir .`）——已验证：命令能跑通，但 `goldenSnippets` 是空的，`.migrate/exemplar-playbook.md` 会写「未自动匹配到样板文件，请人工指定」，需要你手工补写法样板。

### 步骤 2：把套件装进目标新项目

**做什么**：复制套件、补 `.gitignore`、**提交套件**，并把单测范围限定到业务源码。

**在哪执行**：目标新项目根目录（`shop-app/`）。

**命令**：

```bash
cd shop-app

# 1) 复制套件（把 ../frontend-migration-kit 换成本套件仓库的本地路径）
mkdir -p .github .vscode .parity
cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json
cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md

# 2) 补 .gitignore（不写这一步，后面几乎所有命令都会被脏工作区挡住）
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

# 3) 提交套件（本套件严禁 git add . / git add -A，请显式列文件）
#    .parity/allowed-diffs.example.md 是白名单差异模板，建议一并入库
#    显式 git add 之后、git commit 之前必须先跑清单守卫 guard-commit
git add .gitignore .github .vscode .parity/allowed-diffs.example.md
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: install frontend-migration-kit skills'
```

上面的 `.gitignore` 只忽略过程产物，**保留了 `.parity/allowed-diffs.md`、`.parity/SUMMARY.md`、`.parity/config.json` 等需要入库或交接的文件**，与下方「6 步全生命周期使用指南」的要求一致。图省事的话也可以直接写 `.migrate/` 和 `.parity/` 整目录忽略，但那样 `.parity/allowed-diffs.md`（白名单差异）就不会进版本管理，团队协作时不建议。

**应该看到**：`git status --short` 输出为空（工作区干净）。

**看到别的说明**：

- 还有 `?? .github/...`、`?? .vscode/settings.json` → 套件没提交。探测完成之后 `wave-next` 会报 `DIRTY_WORKSPACE_ALERT`（探测之前它先返回 `RUN_PROBE_EXEMPLAR`，见步骤 5）。
- 还有 `?? .parity/allowed-diffs.example.md` → 第 3 步的 `git add` 漏了它，补上后重跑。
- 还有 `?? node_modules/...`、`?? dist/...` → `.gitignore` 没写或没生效。
- 探测跑完之后还会多出 `?? .migrate/exemplar-playbook.md`、`?? .migrate/legacy-summary.md`、`?? .migrate/migration-blueprint.md`（三份探测与蓝图报告）→ 这三份建议一并提交，便于团队交接；不提交也不影响工具运行。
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

**做什么**：让工具读标杆学写法、读老项目建依赖 DAG，并生成双源迁移蓝图。

**在哪执行**：目标新项目根目录。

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

清单 `stderr` 提示分两种模式（**不要混淆**）：

- **不带 `--json` 的人工模式**（本步骤使用的模式）**不是**只报数量：清单位于主目录下时打印缩写路径（`~/.frontend-migration-kit/neutrality-terms.json`）；若 `FMK_NEUTRALITY_HOME` 指向主目录之外（且在所有 git 仓库之外），首行仅打印文件名与说明（`🧾 本地内部名称清单：neutrality-terms.json（目录在本机、仓库之外；未打印绝对路径，默认位于 <homedir>/.frontend-migration-kit，可用 FMK_NEUTRALITY_HOME 指定）`），不打印绝对路径。首次生成或有新增条目时会打印条目清单及「请勿复制到任何提交、报告或日志」提示，以及手动编辑指引；再次探测若新增 `0` 条则不打印条目列表。
- **带 `--json` 的模式**才只报数量，不打印条目与路径（同样走 `stderr`）：`🧾 本地内部名称清单已更新（新增 N 条，共 M 条，仅保存在本机、仓库之外）`。

**看到别的说明**：

- `❌ 未找到标杆新项目目录: ../exemplar-app` / `❌ 未找到老项目目录: ../nope` → `--dir` 指向的目录不存在，检查路径（已验证）。没有独立标杆时把第一条命令换成 `probe-exemplar --dir .`，用目标新项目自己当标杆。
- `技术栈: vanilla | 文件: 0 | 模块: 0` → 目录存在但里面没有源码，`--dir` 指错层级了。老项目**推荐指到仓库根** `../legacy-ref`（能读到 `package.json`，技术栈识别正确）；指到 `../legacy-ref/src` 也能探测成功，但读不到 `package.json`，技术栈会退化成 `vanilla`（已验证）。
- `FMK_NEUTRALITY_HOME` 指向任何 git 仓库工作树内（含 symlink 解析后的真实路径）→ 探测以退出码 `2` 直接失败且不创建目录、不写入任何文件（报错：`❌ 内部名称清单目录（~/...）位于 git 仓库工作树内，清单目录不得位于任何 git 仓库工作树内，为保证清单永不上传，已拒绝生成。请将 FMK_NEUTRALITY_HOME 移出所有 git 仓库工作树后重试。`；位于主目录外时前缀为 `❌ FMK_NEUTRALITY_HOME 指向的目录位于 git 仓库工作树内……`，绝不打印本机绝对路径），请将该环境变量改到所有 git 仓库之外后重试。
- `.migrate/exemplar-playbook.md` 里写「未自动匹配到样板文件」→ 标杆是空骨架，见步骤 1 的说明。
- 上面「应该看到」的输出节选来自 `--dir .`（目标新项目自身当标杆）；**用 `../exemplar-app` 这个推荐姿势未在本次验证**。

打开 `.migrate/migration-blueprint.md`：**蓝图里列出的高风险老包（`riskyLegacyPackages`）需要你一次性拍板**——换成什么新包、还是保留。工具不会替你决定。

### 步骤 4：搭好新底座并登记

**做什么**：让新项目骨架达到「类型检查 + 单测 + 构建全绿」并提交，然后告诉工具底座完成。

**在哪执行**：目标新项目根目录。

**命令**：

```bash
npm install
npx tsc --noEmit
npx vitest run
npm run build

git add package.json package-lock.json tsconfig.json vite.config.ts index.html src
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
git commit -m 'chore: bootstrap new stack skeleton'

node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done
```

**应该看到**：

```text
✅ 新底座已登记 DONE，并已自动桥接生成 .parity/config.json 与 .parity/modules.json！
```

**看到别的说明**：

```text
❌ 底座仍有未提交文件，请先提交全绿底座后再调用 bootstrap-done:
   -  M vite.config.ts
   ?? dist/index.html
   ?? src/smoke.test.ts
```

（退出码 2）→ 底座没提交干净：把改动和新增文件显式 `git add` + commit 后重跑；`dist/` 忘了忽略就先补 `.gitignore`。

- 底座实在搭不起来：`node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason '<原因>'` 登记为 `BOOTSTRAP_BLOCKED`，别硬撑。
- `guard-commit` 退出码 `2`（命中清单文件）→ 执行 `git reset HEAD -- <清单文件>` 移除并停止提交；退出码 `3`（守卫自身失败，如 git 不可用）同样停止提交。

### 步骤 5：迁移第一个模块

**做什么**：按波次顺序领一个模块，能机械搬运的先搬，剩下交给 AI 写代码与单测。

**在哪执行**：目标新项目根目录。

**命令**：

```bash
# 看一眼波次看板
node .github/skills/migrate-core/scripts/migrate.mjs status

# 问工具"现在该干什么"
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json

# 领模块（把 constants-api 换成 wave-next 返回的 module.name）
node .github/skills/migrate-core/scripts/migrate.mjs start-migrate constants-api

# 可选：Wave 0 的纯逻辑模块可以先让工具机械搬运 CJS→ESM
node .github/skills/migrate-core/scripts/migrate.mjs codemod constants-api

# —— 这一段由 AI 写代码：对照 ../legacy-ref 的老实现 + 标杆写法，写新代码和单测 ——
# 写完显式 git add <改动文件...> -> 先跑 guard-commit（退出码 2 则 git reset HEAD -- <清单文件> 移除并停止提交；退出码 3 同样停止提交）-> 本地 commit，然后：
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
node .github/skills/migrate-core/scripts/migrate.mjs mark-migrated constants-api
```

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
| `RUN_MIGRATE_MODULE` | 领一个模块迁移 | 下面的 `start-migrate` 流程 |
| `RUN_PARITY_VERIFY` | 模块迁完了，该对账 | 步骤 6 |
| `ALL_MIGRATED` | 全部模块迁完并封板 | 步骤 7 出报告 |

（另有两个异常态：`BOOTSTRAP_BLOCKED` 底座登记了失败、`DEPENDENCY_BLOCKED` 上游模块没封板。）

**看到别的说明**：

- `❌ Module "store-cart" is not eligible for codemod (requires codemodEligible === true && wave === 0)` → **正常**：`codemod` 只服务 Wave 0 且标记为 `codemodEligible` 的纯逻辑模块，其它模块直接由 AI 写。
- `❌ DEPENDENCY_BLOCKED: 模块 [pages-cartpage] 的前置依赖尚未 VERIFIED: comp-cartitem` → **正常**：上游模块还没封板，按 `wave-next` 给的顺序来。
- `DIRTY_WORKSPACE_ALERT` → 工作区有未提交 / 未忽略的文件，先提交或补 `.gitignore`（注意：探测没做完之前不会报这个，而是报 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN`）。

### 步骤 6：对账 → 修复 → 独立裁判封板

**做什么**：让工具比对新旧两边，读差异报告逐条修复，再由**另一个会话**复审封板。每个模块的固定节奏是：**修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified**。

**在哪执行**：目标新项目根目录（`recheck` / `mark-verified` 必须在**独立会话**里跑）。

**命令**（修复侧）：

```bash
# 1) 生成对账清单
node .github/skills/migrate-core/scripts/parity.mjs audit utils-request
# 2) 打开 .parity/utils-request-audit.md 逐条判定，把结论写成 JSON 后登记诊断
#    JSON 是一个数组，每条对应一个疑点 ID：
#    [{ "id": "DEC-OLD-1", "verdict": "MISSING", "evidence": "老 request.js:10 判断 token，新实现没有", "plan": "补回 token 判断" }]
#    verdict 只能是 MISSING / EXTRA / EQUIVALENT / ALLOWED_DIFF；
#    判 ALLOWED_DIFF 必须再加 "diffId"，且该 diffId 已在 .parity/allowed-diffs.md 登记；
#    diffId 必须是 DIFF-<数字> 形式（与 .parity/allowed-diffs.example.md 一致），
#    写成 AD-001 这类会被 diagnose 直接拒绝（已验证）。
#    evidence 必填；plan 可省略（MISSING / EXTRA 建议写，方便生成修复方案）。
#    完整格式见 .github/skills/migration-parity/references/worker-audit.md 步骤 2。
node .github/skills/migrate-core/scripts/parity.mjs diagnose utils-request --input .parity/tmp-diagnosis-batch.json
# 3) 100% 疑点 ID 覆盖硬门禁：漏了任何一条 ID 都会失败，补齐后重跑
node .github/skills/migrate-core/scripts/parity.mjs verify-diagnosis utils-request
# 4) 进入修复
node .github/skills/migrate-core/scripts/parity.mjs start-fix utils-request
# 5) AI 按老分支 1:1 修复 + 补单测 + 显式 git add <改动文件...>
#    -> git commit 前先跑清单守卫（退出码 2 则 git reset HEAD -- <清单文件> 移除并停止提交；退出码 3 同样停止提交）
#    -> 通过后再本地 commit，然后跑定向单测留回执
node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
node .github/skills/migrate-core/scripts/parity.mjs run-tests utils-request --cmd 'npx vitest related --run src/utils/request.tsx src/utils/request.test.ts'
node .github/skills/migrate-core/scripts/parity.mjs mark-fixed utils-request
```

**命令**（裁判侧，**另开一个独立会话 / 子代理**，严禁同一会话回退）：

```bash
node .github/skills/migrate-core/scripts/parity.mjs recheck utils-request
node .github/skills/migrate-core/scripts/parity.mjs run-tests utils-request --cmd 'npx vitest related --run src/utils/request.tsx src/utils/request.test.ts'
node .github/skills/migrate-core/scripts/parity.mjs mark-verified utils-request
```

**应该看到**（真实输出节选）：

```text
✅ 对账清单已生成: .parity/utils-request-audit.md
   总活跃疑点: 3 | 已增量保存: 0 | 剩余待判: 3
✅ [utils-request] 100% 疑点 ID 核销校验通过 -> .parity/utils-request-diagnosis.md
✅ [utils-request] 测试通过 (3 passed)，回执已写入 .parity/snapshots/utils-request-test-receipt.json
✅ [utils-request] 已标记为 FIXED（最新 commit: 95bb68f），下一步将由独立裁判执行 recheck 交叉复审。
✅ 极速二轮复审单已生成: .parity/utils-request-recheck.md
🎉 [utils-request] 已通过独立交叉验证，正式封板 VERIFIED！
```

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

- `audit` 直接报 `✅ [constants-api] 零待查疑点...已标记为 FIXED 等待独立裁判 RUN_RECHECK 复审封板` → **正常**：零疑点模块也要过独立裁判，不能自己盖章。
- `recheck` 输出末尾带 `⚠️ 修复 diff 已截断，待补读文件: ...` → 裁判**必须**把列出的文件逐个 `git diff` / `git show` 补读完再裁决。
- `mark-verified` 报缺少单测回执 → 先跑 `run-tests`（带 `--cmd` 或 `--`），且实际通过测试数必须 > 0。
- `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=... (期望 ...)」→ `recheck` / `run-tests` 之后又有了新 commit，回执和快照对不上当前 HEAD。**正确顺序是：`recheck` → `run-tests` → `mark-verified`，中间不要再插任何提交**；插了就重跑一遍这两条。
- `run-tests` 报用法错误 → **必须带命令参数**，脚本**不会**自动读 `.parity/config.json` 里的 `unitTest.runCmd`：

  ```text
  ❌ 用法: parity.mjs run-tests <module> --cmd '<command>' 或 parity.mjs run-tests <module> -- <argv...>
  ```

  `--cmd` 不走 shell，含 `; & | ^ ( ) < > % !`、`$(`、反引号或换行会被拒绝；需要更复杂的命令就写个脚本文件，再用 `-- <argv...>` 传参。（缺参数的用法报错已验证；元字符拒绝来自实现，本次走查未触发。）
  ⚠️ 本文档所有命令里的 `<模块名>`、`<文件...>`、`<typescript 模块路径>` 都是**占位符**，必须换成真实值——`<` `>` 本身就在被拒绝的元字符里，照抄会被脚本直接拒掉。
- 裁判发现问题就打回：`node .github/skills/migrate-core/scripts/parity.mjs reopen <模块名> --reason '<精确到 文件:行号 的偏差>'`（本次走查真实用过一次，见下方完整示例）。

**报告不是全部**：AST 只看分支 / API / 副作用 / 事件。纯配置、常量类差异（例如新代码多写了一个 `timeout: 30000`）**不会**被 `audit` 抓到——本次走查里这个差异最终是在修复阶段读 `git diff` 时按老分支删掉的。所以修复与复审阶段必须真的读 diff。

**独立裁判硬红线**：`recheck` 与 `mark-verified` 必须由**与修复者不同的独立会话或子代理**执行，**严禁同一会话回退**（各家客户端的隔离方式见下方「跨编辑器兼容与独立裁判协议」）。当前环境开不了独立会话时，就停在这里，把待复审模块清单交给人，另开全新会话完成 `RUN_RECHECK`——**绝不允许在同一会话里自行 `mark-verified`**。

### 步骤 7：循环到全部完成

**做什么**：回到 `wave-next`，重复步骤 5~6，直到全部模块封板，然后出报告。

**在哪执行**：目标新项目根目录。

**命令**：

```bash
node .github/skills/migrate-core/scripts/migrate.mjs wave-next --json    # 回到这一步，重复步骤 5~6
# ……直到看到 ALL_MIGRATED ……

node .github/skills/migrate-core/scripts/migrate.mjs report
node .github/skills/migrate-core/scripts/parity.mjs verify-map
node .github/skills/migrate-core/scripts/parity.mjs verify-map --strict-new
node .github/skills/migrate-core/scripts/parity.mjs next --json
node .github/skills/migrate-core/scripts/parity.mjs report
node .github/skills/migrate-core/scripts/parity.mjs dirty-check
```

**应该看到**（真实输出节选）：

```text
{ "action": "ALL_MIGRATED", "totalModules": 6, "summaryReport": ".migrate/SUMMARY.md",
  "message": "🎉 全部波次迁移与对账均已推进完毕！下一步可运行 /parity-unblock（如有阻塞）与 /parity-preflight 提测前终检。" }
✅ 模块映射校验通过: 老分支 6/6 (100%) 文件已全部覆盖，共 6 个模块。
{ "action": "ALL_DONE", "totalModules": 6, "verifiedCount": 6, "blockedModules": [],
  "summaryReport": ".parity/SUMMARY.md", "message": "🎉 全项目流水线执行完毕！..." }
✅ 工作区干净（已忽略 .parity/ 与 .migrate/）。
```

**看到别的说明**：

- `wave-next` 一直返回 `RUN_BOOTSTRAP` → 底座还没登记 `bootstrap-done`（回步骤 4）。
- `parity next --json` 一直停在 `"action": "MAP_AND_ADAPT"` → **两种情况**：迁移中途属**正常**（波次循环里用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进，不要等 `parity next`）；全部模块 `VERIFIED` 之后还停在这里，说明 `.parity/project-rules.json` 的 `"adapted"` 仍是 `false`——补完项目规则并置为 `true` 才会 `ALL_DONE`（本次走查是手工改的）。
- `verify-map` 报 `老分支文件覆盖率未达 100% (1/6)` → 老文件还没全部归入模块；迁移中途属正常，收官时必须 100%。
- `dirty-check` 报脏文件 → 先提交（或补 `.gitignore`）再继续。

### 步骤 8：收尾（清障 / 提测前终检 / 黑盒对拍）

**做什么**：处理剩余阻塞模块、做提测前反模式体检、跑双端黑盒对拍。

**在哪执行**：目标新项目根目录。

**命令**：

```bash
node .github/skills/migrate-core/scripts/parity.mjs unblock-plan --json
node .github/skills/migrate-core/scripts/parity.mjs preflight
node .github/skills/migrate-core/scripts/parity.mjs preflight --stack react
node .github/skills/migrate-core/scripts/parity.mjs e2e-init
node .github/skills/migrate-core/scripts/parity.mjs e2e-run
```

**应该看到**（真实输出节选）：

```text
✅ 提测前终检完成（扫描 6 个文件）-> .parity/preflight-report.md
   HIGH: 0 | MEDIUM: 0 | 契约单测热点: 3
✅ 仓库外 Playwright 独立对拍目录已就绪: ../parity-e2e（业务仓库 package.json 零改动）
   鉴权画像: token-storage (needsAuth=true) | 浏览器: chrome | API正则: (\/api\/|\/v\d+\/）
```

**看到别的说明**：`e2e-run` 退出码 4（`SERVER_FAILED`）→ 老 / 新服务没起来，报告里会写明原因：

```text
[SERVER_EXITED_EARLY] 老分支服务 进程在端口就绪前提前退出 (code=127, signal=none)。
sh: webpack-dev-server: command not found
提示：若老分支需要特定旧版 Node 环境，请手动启动 老分支服务 至 http://localhost:3000 后加 --reuse-running 重试。
```

按提示手动起服务，再 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run --reuse-running` 重试。

#### 本文档的验证状态

**已验证**（真实跑过）：两个 CLI 的子命令清单与下列子命令的用法；`migrate.mjs` 的 `probe-exemplar` / `probe-legacy` / `plan` / `status` / `wave-next` / `start-migrate` / `codemod` / `mark-migrated` / `bootstrap-done` / `guard-commit`（干净工作区通过、`--json`、暂存与工作区拦截退出码 `2`、git 不可用 fail-closed 退出码 `3`）/ `report`，以及 `probe-exemplar` / `probe-legacy` 的内部名称清单 `stderr` 提示（人工模式主目录与 `FMK_NEUTRALITY_HOME` 位于主目录外、`--json` 模式、同名新增 `0` 条 / 不同名新增 `1` 条，以及 `FMK_NEUTRALITY_HOME` 指向仓库内退出码 `2` 拦截）；`parity.mjs` 的 `init` / `verify-map`（含 `--strict-new`）/ `next` / `status` / `audit` / `diagnose` / `verify-diagnosis` / `start-fix` / `mark-fixed` / `recheck` / `run-tests` / `mark-verified` / `reopen` / `dirty-check` / `report` / `unblock-plan` / `preflight` / `e2e-init` / `e2e-run`（只验证到「老服务起不来 → 退出码 4」）。示例规模：6 个模块全部迁完并封板。

**未在本次验证**（不要当成本文已经替你验过）：

- `parity.mjs e2e-run` 的 record / verify / 登录态采集全链路（需要可启动的老新服务 + 真实登录）。
- 各家 AI 编程助手界面里加载 `.github/prompts/*.prompt.md` 或 `.github/skills/*/SKILL.md` 的具体点击路径。
- `/parity-unblock` 的真实清障流程（本次 `unblock-plan` 返回 0 个阻塞模块）。
- Windows 环境；Vue / Open-WC 栈的迁移（本次只验证了 React → React）。
- `parity.mjs` 的 `quarantine` / `restore-patch` / `retry` / `sync-legacy` / `adopt` / `init --round1-fixed`，以及 `migrate.mjs` 的 `block-module` / `bootstrap-fail`（子命令存在，但本次走查没有触发它们的真实场景）。
- `parity.mjs preflight` 修复 HIGH / MEDIUM 隐患的流程（本次扫描结果为 0 条 HIGH / MEDIUM）。

---

## 完整示例：同一个仓库的老分支 → 新分支

下面是一次真实走查的完整链路（示例项目 `shop-app`，6 个模块全部封板）。命令与输出都是实际结果节选，你把分支名换成自己的即可。

```bash
# ── 准备：同一个仓库两条分支 ──────────────────────────────
cd shop-app && git checkout main && cd ..            # 新分支：Vite + React 18 + TS + Vitest 骨架
git -C ./shop-app worktree add ../legacy-ref legacy  # 老分支：React 16 + Redux + Webpack 4
cd shop-app

# ── 装套件 + 提交 ────────────────────────────────────────
mkdir -p .github .vscode .parity
cp -R ../frontend-migration-kit/.github/. .github/
cp ../frontend-migration-kit/.vscode/settings.migration.example.json .vscode/settings.migration.example.json
cp .vscode/settings.migration.example.json .vscode/settings.json
cp ../frontend-migration-kit/.parity/allowed-diffs.example.md .parity/allowed-diffs.example.md
# .gitignore 用步骤 2 的精细版本（只忽略过程产物，保留 allowed-diffs.md / SUMMARY.md / config.json）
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

探测与蓝图（三条都跑完，`wave-next` 才会往下走；不带 `--json` 的人工模式下，两条探测命令会先向 `stderr` 输出本机内部名称清单提示与条目，`--json` 模式才只报数量，详见步骤 3）：

```text
$ node .github/skills/migrate-core/scripts/migrate.mjs probe-exemplar --dir .
🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json
   新增 1 条，当前共 1 条（仅保存在本机、仓库之外，绝不上传）
   条目（仅显示在本机终端，请勿复制到任何提交、报告或日志）：
     - shop-app
   可随时手动编辑该文件增删条目；再次探测只做并集，不会覆盖或恢复你删除的条目。
✅ 标杆新项目探测完成 -> .migrate/exemplar-profile.json & .migrate/exemplar-playbook.md
   技术栈: react | 构建: vite | 单测: vitest | 标签前缀: 无

$ node .github/skills/migrate-core/scripts/migrate.mjs probe-legacy --dir ../legacy-ref
🧾 本地内部名称清单：~/.frontend-migration-kit/neutrality-terms.json
   新增 0 条，当前共 1 条（仅保存在本机、仓库之外，绝不上传）
   可随时手动编辑该文件增删条目；再次探测只做并集，不会覆盖或恢复你删除的条目。
✅ 老项目探测与依赖 DAG 生成完成 -> .migrate/legacy-profile.json & .migrate/legacy-summary.md
   技术栈: react | 文件: 6 | 模块: 6 | 循环依赖: 0

$ node .github/skills/migrate-core/scripts/migrate.mjs plan --mode strict-parity --strategy auto
✅ 双源迁移蓝图已生成 -> .migrate/migration-blueprint.md
   路线: react -> react | 策略: parallel-branch | 波次模块: 6 | 风险老包: 5
```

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

对账 → 修复 → 封板（`utils-request` 的真实差异清单见步骤 6）：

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

**顺带看一个 `strict-parity` 的真实含义**：老分支 `constants/api.js` 里 `CART_ENDPOINT` 已经带了 `API_BASE`，而 `request()` 又会再拼一次 `API_BASE`，所以老项目真实请求路径是 `/api/v1/api/v1/cart`。迁移后必须 1:1 保留这个"看起来像 bug"的行为（新分支单测断言的也是这个 URL），工具不会替你优化。要改行为只能走 `.parity/allowed-diffs.md` 登记 `diffId`。

---

## 常见卡点与报错对照表

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| `wave-next` 返回 `DIRTY_WORKSPACE_ALERT` | 工作区有未提交或未忽略文件（`.github/`、`.vscode/settings.json`、`node_modules/`、`dist/`） | 补 `.gitignore`（`node_modules/`、`dist/`、`.migrate/`、`.parity/` 过程产物），显式 `git add` + commit 套件后重跑。注意探测没做完之前不会报这个，先报 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN` |
| `wave-next` 返回 `RUN_PROBE_EXEMPLAR` / `RUN_PROBE_LEGACY` / `RUN_PLAN` | 对应探测或蓝图还没跑（已验证） | 回步骤 3 依次跑 `probe-exemplar` → `probe-legacy` → `plan` |
| `mark-verified` 报「recheck 快照已过期」或「单测回执校验失败: head=...」 | `recheck` / `run-tests` 之后又有了新 commit | 按 `recheck` → `run-tests` → `mark-verified` 的顺序重跑一遍，中间不要插提交 |
| 复制 `.github` 后单测全红：`Failed to load url @playwright/test` | 套件自带的 `parity-e2e.spec.ts` 被测试框架扫到，而业务项目没装 `@playwright/test` | 把测试范围限定到业务源码（Vitest：`test.include: ['src/**/*.{test,spec}.{ts,tsx}']`） |
| `bootstrap-done` 报「底座仍有未提交文件」 | 底座没提交干净（改动、构建产物、新增测试文件） | 显式 `git add` + commit；`dist/` 忘了忽略就先补 `.gitignore` |
| `run-tests` 报 `❌ 用法: parity.mjs run-tests <module> --cmd '<command>' ...` | 脚本**不会**自动读 `.parity/config.json` 的 `unitTest.runCmd`，必须显式给命令 | 写成 `run-tests <模块名> --cmd 'npx vitest related --run <文件...>'`，或 `-- <argv...>` |
| `start-migrate` 报 `DEPENDENCY_BLOCKED` | 上游模块还没 `VERIFIED` | 按 `wave-next` 给的波次顺序来，先把上游封板 |
| `codemod` 报 `is not eligible for codemod` | 只有 Wave 0 且 `codemodEligible` 的纯逻辑模块能机械搬运 | 正常现象，这个模块直接由 AI 写 |
| `parity next` 一直返回 `MAP_AND_ADAPT` | 迁移中途属正常；收官后则是 `.parity/project-rules.json` 的 `adapted` 仍为 `false` | 中途用 `migrate.mjs wave-next` + `parity.mjs audit <模块名>` 推进；收官时补完项目规则并把 `adapted` 置为 `true` |
| `git status` 一直有 `?? .parity/` 或 `?? .migrate/` | 精细 `.gitignore` 只忽略过程产物，目录里还有需要入库的文件（模板、报告、映射、状态） | 确认要入库的显式 `git add`；不想入库就换成整目录忽略，代价是 `.parity/allowed-diffs.md` 不进版本管理。工具侧不受影响（`dirty-check` 会跳过这两个目录） |
| `verify-map` 报老分支覆盖率未达 100% | 还有老文件没归入任何模块或 `deprecatedOldFiles` | 迁移中途属正常；收官前补齐 `.parity/modules.json`，并用 `--strict-new` 严检未归属新文件 |
| `mark-verified` 报缺少单测回执 | 还没跑 `run-tests`，或实际通过测试数为 0 | 先 `run-tests <模块名> --cmd '<定向单测命令>'`，确保通过数 > 0 |
| `recheck` 提示 `⚠️ 修复 diff 已截断` | 改动太大，复审单只给了前段 diff | 裁判必须按列出的文件逐个 `git diff` / `git show` 补读完整改动再裁决 |
| `e2e-run` 退出码 4（`SERVER_FAILED`） | 老 / 新服务没起来（常见于老分支需要旧版 Node） | 手动启动服务后加 `--reuse-running` 重试 |
| 重复执行 `parity.mjs init` | 会重写 `.parity/config.json`，分叉基线被重置为 100% 全量对比 | 已有 `.parity/` 的项目不要重复 `init`；要收编第一轮成果用 `adopt` 或 `init --round1-fixed` |
| `audit` 报告里没有你明知道的差异 | AST 只看分支 / API / 副作用 / 事件，纯配置与常量类差异抓不到 | 在修复与复审阶段读 `git diff` 对照老分支手工核 |
| `guard-commit` 退出码 `2` 或 `3` | `2`：内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）进入暂存区、工作区或已被跟踪；`3`：git 不可用或执行失败，守卫按 fail-closed 拒绝放行 | 退出码 `2`：立即 `git reset HEAD -- <清单文件>` 移除并清理/移出仓库，停止本次提交；退出码 `3`：同样停止提交，修复 git 环境后重跑 `guard-commit` |

---

## 只想给已重构完的项目做对账（`/parity-auto`）

项目已经重构完、只想知道"两边逻辑是不是一致"，不需要前半段的探测与波次迁移：

```bash
# 在目标新项目根目录
node .github/skills/migrate-core/scripts/parity.mjs init
node .github/skills/migrate-core/scripts/parity.mjs next --json
node .github/skills/migrate-core/scripts/parity.mjs verify-map
node .github/skills/migrate-core/scripts/parity.mjs verify-map --strict-new
node .github/skills/migrate-core/scripts/parity.mjs next --json     # 循环直到 ALL_DONE
node .github/skills/migrate-core/scripts/parity.mjs report
```

也可以在 AI 助手里直接发 `/parity-auto`（**VS Code Copilot Agent** 入口是 `.github/prompts/parity-auto.prompt.md`；其他客户端加载 `.github/skills/migration-parity/SKILL.md`）。**各家助手界面里的具体点击路径未在本次验证。**

`init` 的真实输出：

```text
✅ 初始化完成 (.parity/config.json)
   老分支目录: ../legacy-ref/src | 新分支目录: src
   分叉基线: (未检出共同祖先，做100%全量双向对比)
   单测框架: vitest (npx vitest run) | 构建: npm run build
```

`next --json` 第一步一定是 `MAP_AND_ADAPT`：

```text
{ "action": "MAP_AND_ADAPT", "adapted": false, "existingModulesCount": 0,
  "uncoveredLegacyCount": 6, "uncoveredNewCount": 6,
  "referenceDoc": ".github/skills/migration-parity/references/worker-map.md" }
```

要点：

- `init` 生成的 `.parity/modules.json` 是**空的**（`"modules": []`），必须按 `.github/skills/migration-parity/references/worker-map.md` 的 3 层结构补齐映射（`layer 3` 请求与公共服务 / `layer 2` 状态与业务逻辑 / `layer 1` 页面与业务模块），`verify-map` 才会通过。
- 老文件 100% 覆盖是硬门禁；纯技术淘汰文件写进 `deprecatedOldFiles`；新分支的纯框架入口文件写进 `ignoredNewFiles`（`--strict-new` 会严检未归属新文件）。
- `.parity/project-rules.json` 的 `adapted` 置为 `true` 之后，`next` 才会走到 `ALL_DONE`。
- **不要重复 `init`**：已有 `.parity/` 的项目再 `init` 会重写 config，分叉基线被重置为全量对比。要收编第一轮遗留成果请用 `adopt` 或 `init --round1-fixed`（**这两个用法未在本次验证**）。
- 修完模块后同样走 `mark-fixed` → **独立会话** `recheck` + `run-tests --cmd '...'` → `mark-verified`，规则与步骤 6 完全一致。

---

## 为什么采用“双源驱动（标杆范本 × 老业务基准）”？

1. **解决定制框架“AI 不懂规范”痛点**：公开大模型不知道团队基于 Open Web Components 封装了什么基类、私有组件标签前缀、鉴权拦截器或 `@web/test-runner` 单测约定。`probe-exemplar` 先只读学习你做过的标杆新项目（支持主标杆 + 多个补充范本），自动提取写法样板并继承标杆已有的 `.github/skills/`。
2. **解决从 0 迁移“顺序乱、全盘红”痛点**：`probe-legacy` 扫全库 `import/require` 建静态依赖 DAG，检出循环依赖与高频公共组件，自动切成可编译拓扑波次（`Wave 0 常量工具 → Wave 1 HTTP/鉴权 → Wave 2 状态/服务 → Wave 3 公共组件 → Wave 4 页面/路由`）。
3. **解决“迁完半年才发现漏逻辑”痛点**：每迁完 1 个模块，立刻桥接 `parity.mjs` 执行 **AST 双向对账（含 `.vue` `<template>` 的 `v-if`/`v-show`、Vuex `StoreDispatch`、Vue `ComponentEvent`、React `connect()`、Open-WC `html\`...\`` 与 `CustomEvent`）→ 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified**；收官前再用 `parity-preflight` 扫多栈运行时反模式并运行仓库外 Playwright 黑盒对拍。

---

## 6 步全生命周期使用指南

### 0. 环境与前置依赖准备

- **仓库依赖说明**：本仓库根目录的 `package.json`（含 `typescript`）**仅供开发与自测本套件使用**；复制到业务项目中的 `.github/` 脚本保持 **100% 零第三方运行时依赖**。
- **TypeScript / `PARITY_TS_PATH` 前置要求**：AST 对账与扫描依赖 `typescript`。请先在目标新项目执行 `npm install`（确保本地 `node_modules/typescript` 可用），若 `typescript` 安装在其他位置，请在运行 CLI 前设置环境变量 `PARITY_TS_PATH=<typescript 模块路径>`（切勿将个人绝对路径写入仓库文件）。

将本仓库的 `.github/`（及可选 `.parity/allowed-diffs.example.md`、`.vscode/settings.migration.example.json`）复制到你的**目标新项目根目录**，并分别完成目标新仓库初始化与老项目只读挂载：

```bash
# 1) 在目标新项目根目录初始化 Git、补充 .gitignore，并将示例设置改名为 .vscode/settings.json
git init
# 确保 .gitignore 忽略 node_modules/ 与 .parity/ 临时产物（保留 .parity/allowed-diffs.md、.parity/SUMMARY.md 等）
cp .vscode/settings.migration.example.json .vscode/settings.json

# 2) 在老项目仓库上创建只读参考 worktree（不要直接在目标新仓库里对老分支跑 worktree add）
#    注：这句话针对「老项目是另一个仓库」的情况。**同一个仓库两条分支**时，
#    老仓库就是目标新仓库本身，直接 `git -C <目标新项目> worktree add ../legacy-ref <老分支名>`，
#    详见上方「步骤 1：准备老代码和新代码」。
git -C <old-repo> worktree add <abs-legacy-ref> <老项目分支名>
```

*(如你使用相对路径 `../legacy-ref`，请确保 `<abs-legacy-ref>` 指向与目标新项目同级的 `legacy-ref` 目录。)*

然后在支持 Agent Skills 的编辑器（VS Code Copilot Agent / Claude Code / Codex / Cursor / Antigravity 等）按顺序发送：

| 步骤 | 命令 | 作用 |
| --- | --- | --- |
| **1** | `/migrate-probe-exemplar` | 只读探测已知标杆新项目（主标杆 + 可选补充范本），学技术栈、Open-WC 自定义基类/标签前缀、单测框架、可继承 Skills（`stack.existingAiAssets`）与 Golden 样板（`goldenSnippets` / `extraSnippets`） → `.migrate/exemplar-profile.json` |
| **2** | `/migrate-probe-legacy` | 只读探测 `../legacy-ref`，建依赖 DAG、切 Wave 0→4 波次、标循环依赖与鉴权信号（可选动刀前先录老分支 P0 黑盒金标准） → `.migrate/legacy-summary.md` |
| **3** | `/migrate-plan` | 双源比对生成蓝图合同（依赖替换、高风险老包一次性拍板、高频公共组件 `REUSE_CANDIDATE` 契约核验、并行/原地策略） → `.migrate/migration-blueprint.md` |
| **4** | `/migrate-execute` | 搭最小全绿新底座 → Wave 0→4 逐模块「Codemod 预处理 → AI 按标杆生成代码与单测 → `parity.mjs` AST 对账 → 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified」 |
| **5** | `/parity-unblock` | 集中清零剩余 `BLOCKED` / `RETRY_LATER` 模块（断点续跑、鉴权熔断、定向单测防连坐） |
| **6** | `/parity-preflight` | 多栈运行时反模式体检（React / Vue 3 / Open-WC，支持 `--stack react\|vue\|openwc\|all`）+ 第 3/2 层契约单测 + **仓库外 Playwright `e2e-run` 一键黑盒对拍**（自动探测项目登录态并跨端口同步 Cookies/`localStorage`/`sessionStorage`，零改动业务仓库 `package.json`） |

> **已有重构完的老项目只想做对账修复？** 直接跳过 1~4，发 `/parity-auto` 即可独立运行双分支对账与交叉验证状态机。

---

## 目录结构

| 路径 | 用途 |
| --- | --- |
| `.github/skills/migrate-core/scripts/migrate.mjs` | 双源探测、蓝图生成、Codemod 与 Wave 0→4 调度 CLI |
| `.github/skills/migrate-core/scripts/parity.mjs` | 多栈 AST 对账、状态机、清障、Preflight 与一键 Playwright `e2e-run` CLI |
| `.github/skills/migrate-core/scripts/parity-e2e.spec.ts` | 仓库外 Playwright 双端同源 HAR 回放与跨端口认证同步模板 |
| `.github/skills/migrate-core/scripts/lib/` | 10 个零外部依赖模块：`fs-git` / `vue-sfc` / `openwc-ast` / `stack-detect` / `dep-graph` / `exemplar-prober` / `legacy-prober` / `blueprint` / `codemod` / `neutrality-terms` |
| `.github/skills/migrate-core/references/adapters-{react,vue,openwc}.md` | 三大技术栈迁移映射与踩坑手册（零硬编码私有定制细节） |
| `.github/skills/migrate-probe-exemplar/` | 标杆新项目探测器 Skill + `/migrate-probe-exemplar` |
| `.github/skills/migrate-probe-legacy/` | 老项目业务与依赖 DAG 探测器 Skill + `/migrate-probe-legacy` |
| `.github/skills/migrate-plan/` | 双源迁移蓝图规划器 Skill + `/migrate-plan` |
| `.github/skills/migrate-execute/` | 底座搭建与 Wave 0→4 迁移执行器 Skill + `/migrate-execute` |
| `.github/skills/migration-parity/` | AST 对账、1:1 修复、单测同步与独立裁判复审 Skill + `/parity-auto` |
| `.github/skills/parity-unblock/` | 阻塞模块一键清障 Skill + `/parity-unblock` |
| `.github/skills/parity-preflight/` | 多栈提测前终检与一键 Playwright 对拍 Skill + `/parity-preflight` |
| `.github/prompts/*.prompt.md` | **VS Code Copilot Agent 入口文件**（其他客户端请直接加载对应 `.github/skills/<name>/SKILL.md`） |
| `.vscode/settings.migration.example.json` | 推荐免值守配置（重命名为 `.vscode/settings.json`，放行 `migrate.mjs`/`parity.mjs`/`web-test-runner`/`vitest related`/`jest`） |

---

## 核心 CLI 速查

### `migrate.mjs`（`node .github/skills/migrate-core/scripts/migrate.mjs`）
| 子命令 | 说明 |
| --- | --- |
| `probe-exemplar --dir <path> [--extra <p2>] [--json]` | 只读探测标杆新项目及补充范本，输出 `.migrate/exemplar-profile.json` 与 `exemplar-playbook.md` |
| `probe-legacy [--dir ../legacy-ref] [--json]` | 只读探测老项目、建全库 import DAG 与 Wave 0→4 波次 |
| `plan [--mode strict-parity\|spec-guided] [--strategy auto\|parallel-branch\|in-place] [--json]` | 双源比对生成 `.migrate/migration-blueprint.json` 与 `.md` |
| `bootstrap-done` / `bootstrap-fail --reason <msg>` | 校验底座工作区干净并登记 `DONE` 桥接 `.parity/`，或登记 `BOOTSTRAP_BLOCKED` |
| `codemod <module> [--force] [--dry-run]` | 对纯 JS/TS 非 UI 模块执行确定性 CJS→ESM 机械转换 |
| `wave-next [--json]` | 按 Wave 0→4 与 `parity` 桥接状态调度下一步动作（含 `BOOTSTRAP_BLOCKED` / `DEPENDENCY_BLOCKED` / 跳过 `RETRY_LATER`） |
| `start-migrate <mod>` / `mark-migrated <mod> [--new-paths a,b]` | 登记模块迁移起止并同步路径至 `.parity/modules.json` |
| `guard-commit [--json]` | 提交前显式清单守卫，检查暂存区、工作区与已跟踪文件是否含内部名称清单文件；命中退出码 `2`，git 调用失败 fail-closed 退出码 `3` |
| `block-module <mod> --reason <msg>` | 登记迁移阶段模块阻塞状态（避免无限卡死波次循环） |
| `status` / `report` | 查看波次看板 / 生成 `.migrate/SUMMARY.md` |

### `parity.mjs`（`node .github/skills/migrate-core/scripts/parity.mjs`）
| 子命令 | 说明 |
| --- | --- |
| `init [--round1-fixed]` / `adopt` / `verify-map [--strict-new]` | 初始化/收编与老分支文件 100% 覆盖门禁（`--strict-new` 严检未归属新文件） |
| `dirty-check` | 检查工作区未提交脏文件（自动排除 `.parity/` 与 `.migrate/` 过程产物） |
| `next [--json]` / `status` / `audit <mod>` / `diagnose` / `verify-diagnosis <mod>` | 状态机调度与多栈（React/Vue/Open-WC）双向 AST 核查 |
| `run-tests <mod> --cmd '<command>'` 或 `run-tests <mod> -- <argv...>` | 执行本模块定向关联单测并生成可核验回执（要求实际通过测试数 > 0）。**必须显式传测试命令**，脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`；`--cmd` 不走 shell，含 shell 元字符的命令会被拒绝 |
| `start-fix` / `mark-fixed` / `recheck` / `mark-verified [--ack-new ...]` / `reopen` | 修复 + 单测 + 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified |
| `quarantine [--permanent\|--auth-blocked]` / `restore-patch` / `retry` / `unblock-plan` | 无损补丁备份隔离、鉴权熔断与实时清障计划 |
| `sync-legacy [--from <rev>]` | 老分支新增需求一键增量追平（含已删文件 diff 保留） |
| `preflight [--module <mod>] [--stack react\|vue\|openwc\|all] [--json]` | 多栈运行时反模式扫描（React 18/Zustand、Vue 3、Open-WC/Lit）与契约热点识别 |
| `e2e-init` / `e2e-run [--mode all\|auth\|record\|verify]` | 自动探测鉴权画像、在仓库外 `../parity-e2e` 自动安装并一键跑通 Playwright 双端黑盒对拍（退出码 `0/2/3/4/5`，其中 CLI 用法错误同样返回 `2`） |
| `report` | 生成 `.parity/SUMMARY.md` 量化复盘报告 |

---

## 三大技术栈原生支持矩阵

| 能力 | React | Vue (2/3) | Open Web Components (Lit/定制) |
| --- | --- | --- | --- |
| 模板与分支 AST 扫描 | JSX `&&` / `??` / 三元 | `.vue` `<template>` `v-if` / `v-else-if` / `v-show` + `contracts`（`v-model` / `v-for` / `slot`） | `html\`...\`` `when()` / `?attr=${...}` / `&&` / `??`（含嵌套模板） |
| 状态/事件副作用提取 | Redux `dispatch` & `connect()` | Vuex `StoreDispatch` / `$emit` & `emit` `ComponentEvent`（含 payload 归一化） | `dispatchEvent(new CustomEvent(...))`（含 `detail`/`bubbles`/`composed`） |
| 运行时 `preflight` 体检 | 5 条 React 18 / Zustand 规则 | 4 条 Vue 3 AST 规则（响应性/完整 `watch`/重赋值/废弃 API） | 5 条 Open-WC/Lit AST 规则（`updated` 死循环、逐资源监听清理、`composed` 等） |
| 定向单测识别 | Jest / Vitest | Vitest / Jest | `@web/test-runner` + `@open-wc/testing` |

---

## 跨编辑器兼容与独立裁判协议

- **`.github/prompts/*.prompt.md`** 是 **VS Code Copilot Agent 入口文件**；底层全部基于开放标准 `SKILL.md` + 零依赖 Node ESM CLI。
- **独立裁判硬红线**：对于 **`RUN_RECHECK`**（独立裁判交叉复审），**严禁同一会话回退执行（no same-session fallback）**——修复者与裁判必须在不同会话或独立子进程上下文中隔离执行，确保交叉验证真实有效：
  - **VS Code Copilot Agent**：使用全新 `runSubagent` 派发 `worker-recheck.md`。
  - **Claude Code**：使用独立 Task / 子代理会话或新开 CLI 会话加载 `.github/skills/migration-parity/references/worker-recheck.md`。
  - **Codex**：通过独立子进程 / 新会话执行 `codex` 任务加载 `worker-recheck.md`，仅传模块名与必要状态路径。
  - **Cursor**：在新的独立 Agent Chat / Background Agent 会话中加载 `worker-recheck.md`。
  - **Antigravity**：使用 `invoke_subagent`（或新开独立会话）执行 `worker-recheck.md`。
  - 若当前环境无法启动独立子代理或新会话，必须暂停输出待复审模块清单并提示用户另开全新会话完成 `RUN_RECHECK`，**绝不允许在同一会话内自行 `mark-verified`**。

## 安全与合规设计
- 全程**不读取或输出任何 `.env*` 明文密钥值**；
- 每次显式 `git add` 之后、`git commit` 之前先运行 `node .github/skills/migrate-core/scripts/migrate.mjs guard-commit`；命中内部名称清单文件（退出码 `2`）时立即 `git reset HEAD -- <清单文件>` 移除并停止提交，守卫自身失败（如 git 不可用，退出码 `3`）按 fail-closed 同样停止提交；
- 严禁 `--no-verify` 跳过仓库 `commit-msg` hook，严禁自动 `git push`；
- Playwright 严格运行在业务仓库外的独立目录 `../parity-e2e`，不污染业务仓库依赖。

## 开发态自检与开源中性化守卫

本仓库自带零运行时依赖的自检脚本（根目录 `package.json`）：

```bash
npm test          # node --test tests/*.test.mjs
npm run lint      # scripts/lint-repo.mjs：.mjs 语法、.json/JSONC 校验、中性化扫描、.env* 与本机路径拦截、被跟踪清单文件（[terms-leak]）拦截
npm run typecheck # scripts/typecheck-repo.mjs：parity-e2e.spec.ts 类型校验 + 全量 .mjs AST 解析
```

**开源中性化守卫**：仓库内**不保存任何组织私有字样**（包括禁用词表本身），由四层组成：

- 内置通用规则：拦截内部口吻的通用表述、`.env*` 入库与本机绝对路径（规则本身不含任何具体组织名称）；
- 通用结构守卫：套件脚本不得硬编码项目专属鉴权路由，只允许 `/login`、`/signin`、`/oauth`、`/callback`、`/auth/callback`、`/sso` 等通用默认值，其余必须来自 `.parity/project-rules.json` 的 `authRoutePatterns`；
- 本地词表（可选、不入库）：环境变量 `FMK_NEUTRALITY_TERMS`（JSON 字符串数组）**存在即完全覆盖**；缺省时自动合并仓库根目录 `.neutrality-terms.local.json`（已在 `.gitignore` 忽略）与本机内部名称清单（默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`，可用 `FMK_NEUTRALITY_HOME` 覆盖目录），`lint` 与测试会按该词表扫描 `.github/`、`README.md`、`CHANGELOG.md`、`.parity/`、`.vscode/`；
- 提交拦截与防泄漏守卫：`migrate.mjs guard-commit` 与 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs quarantine` / `parity.mjs restore-patch` / `parity.mjs mark-fixed` / `parity.mjs dirty-check` / `parity.mjs next` 均调用同一 fail-closed 守卫（命中退出码 `2`，git 失败退出码 `3`），`npm run lint` 的 `[terms-leak]` 检查也会拒绝被 git 跟踪的清单文件（见下方「内部名称清单」）。

## 内部名称清单

探测业务项目（`probe-exemplar` / `probe-legacy`）时，工具会自动识别可能属于内部专有的名称，并在**本机、仓库之外**生成一份「内部名称清单」，供 `npm run lint` 与测试的自检使用。

- **什么时候生成**：第一次运行 `probe-exemplar` 或 `probe-legacy` 时自动生成；再次探测只做并集。
- **识别哪些名称**：被探测项目 `package.json` 的名称与依赖里的私有 scope、`repository` / `homepage` 与 git remote 的主机及 owner/repo 段、自定义元素标签前缀与内部标签、自定义基类及其来源模块、源码里出现的非公共主机名（如内网域名）、`.npmrc` 的 registry 主机行。通用词（`login` / `user` / `api` / `src` / `components` 等）、过短候选与纯数字一律不入清单。
- **放在哪里**：默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`（顶层 JSON 字符串数组），可用环境变量 `FMK_NEUTRALITY_HOME` 覆盖目录；同目录下另有 `neutrality-terms.state.json` 记录曾经自动识别过的候选。
- **目录必须在仓库之外（强制）**：生成前先用 realpath 解析清单目录的真实路径（含 symlink），只要它落在**任何** git 仓库工作树内（工具仓库、当前项目、每个被探测项目及其 worktree，以及**清单目录自身所属的仓库**），探测直接失败并给出中文提示，绝不创建目录、绝不写入任何文件。清单目录自身的判定直接用文件系统向上查找 `.git`（目录或 worktree 指针文件），不依赖 git 可执行文件，git 不可用时同样生效。
- **终端输出不泄露本机绝对路径**：人工模式下 stderr 只打印缩写路径（清单目录位于使用者主目录下时显示为 `~/...`）或仅文件名加「本机、仓库之外」的说明，同时仍会打印清单条目本身与「可手动增删」的指引；`--json` 模式只报数量。
- **为什么不会上传**：清单写在仓库之外，任何 `git add -A` 都拿不到它；同时探测会幂等地把三个清单文件名（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）追加进 `.git/info/exclude`（仓库内确有清单文件时再补根 `.gitignore`），`migrate.mjs guard-commit` 与 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs quarantine` / `parity.mjs restore-patch` / `parity.mjs mark-fixed` / `parity.mjs dirty-check` / `parity.mjs next` 会拦截任何进入暂存区或工作区的清单文件，`npm run lint` 也会拒绝被 git 跟踪的清单文件。守卫按 fail-closed 设计：git 调用失败一律非零退出并报错，绝不当作「没有清单」放行；路径解析使用 `-z`（NUL 分隔），带引号、换行或重命名的特殊文件名同样无法绕过。
- **怎么手动增删**：直接编辑该 JSON 数组即可。手动添加的条目永远保留；手动删除的自动条目不会在下次探测时被重新加回。清单或状态文件损坏时探测会报错并保留原文件，不会静默覆盖。
- **安全边界**：识别过程对被探测项目严格只读，绝不读取 `.env*`，也不会把作者姓名或邮箱写进清单；`.npmrc` 按行流式读取，内存中同一时刻只有当前一行，任何含鉴权关键字（`auth`、`token`、`passw`、`secret`、`cert`、`key`）的行整行立即丢弃，不进入任何待处理文本。

## License

[MIT](./LICENSE)

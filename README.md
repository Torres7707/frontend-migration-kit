# frontend-migration-kit

双源驱动、零外部第三方运行时依赖的**前端升级重构全生命周期 Agent Skills 套件**，原生覆盖 **React / Vue / Open Web Components（含基于 `open-wc` / Lit 定制的团队内部框架）**，重点打磨 **`Vue → Open-WC`** 与 **`React → Open-WC`** 两条迁移动线。

> **核心公式：`目标新项目 = 架构与写法(已知标杆新项目) × 100% 业务逻辑(老项目)`**

本仓库整合升级自 `copilot-migration-parity`（`v2.5.1`），把原本的「事后双分支对账、清障与黑盒验收」打包进后半段内核，并在前半段补齐 **标杆探测 → 老项目依赖 DAG 探测 → 双源迁移蓝图 → Wave 0→4 逐波次迁移与 Codemod** 全链路。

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
| `.github/skills/migrate-core/scripts/lib/` | 9 个零外部依赖模块：`fs-git` / `vue-sfc` / `openwc-ast` / `stack-detect` / `dep-graph` / `exemplar-prober` / `legacy-prober` / `blueprint` / `codemod` |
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
| `codemod <module> [--force]` | 对纯 JS/TS 非 UI 模块执行确定性 CJS→ESM 机械转换 |
| `wave-next [--json]` | 按 Wave 0→4 与 `parity` 桥接状态调度下一步动作（含 `BOOTSTRAP_BLOCKED` / `DEPENDENCY_BLOCKED` / 跳过 `RETRY_LATER`） |
| `start-migrate <mod>` / `mark-migrated <mod> [--new-paths a,b]` | 登记模块迁移起止并同步路径至 `.parity/modules.json` |
| `block-module <mod> --reason <msg>` | 登记迁移阶段模块阻塞状态（避免无限卡死波次循环） |
| `status` / `report` | 查看波次看板 / 生成 `.migrate/SUMMARY.md` |

### `parity.mjs`（`node .github/skills/migrate-core/scripts/parity.mjs`）
| 子命令 | 说明 |
| --- | --- |
| `init [--round1-fixed]` / `adopt` / `verify-map [--strict-new]` | 初始化/收编与老分支文件 100% 覆盖门禁（`--strict-new` 严检未归属新文件） |
| `dirty-check` | 检查工作区未提交脏文件（自动排除 `.parity/` 与 `.migrate/` 过程产物） |
| `next [--json]` / `status` / `audit <mod>` / `diagnose` / `verify-diagnosis <mod>` | 状态机调度与多栈（React/Vue/Open-WC）双向 AST 核查 |
| `run-tests <mod>` | 执行本模块定向关联单测并生成可核验回执（要求实际通过测试数 > 0） |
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
- 严禁 `--no-verify` 跳过仓库 `commit-msg` hook，严禁自动 `git push`；
- Playwright 严格运行在业务仓库外的独立目录 `../parity-e2e`，不污染业务仓库依赖。

## 开发态自检与开源中性化守卫

本仓库自带零运行时依赖的自检脚本（根目录 `package.json`）：

```bash
npm test          # node --test tests/*.test.mjs
npm run lint      # scripts/lint-repo.mjs：.mjs 语法、.json/JSONC 校验、中性化扫描、.env* 与本机路径拦截
npm run typecheck # scripts/typecheck-repo.mjs：parity-e2e.spec.ts 类型校验 + 全量 .mjs AST 解析
```

**开源中性化守卫**：仓库内**不保存任何组织私有字样**（包括禁用词表本身），由三层组成：

- 内置通用规则：拦截内部口吻的通用表述、`.env*` 入库与本机绝对路径（规则本身不含任何具体组织名称）；
- 通用结构守卫：套件脚本不得硬编码项目专属鉴权路由，只允许 `/login`、`/signin`、`/oauth`、`/callback`、`/auth/callback`、`/sso` 等通用默认值，其余必须来自 `.parity/project-rules.json` 的 `authRoutePatterns`；
- 维护者本地词表（可选、不入库）：把组织私有字样写进仓库根目录的 `.neutrality-terms.local.json`（已在 `.gitignore` 忽略），或用环境变量 `FMK_NEUTRALITY_TERMS`（JSON 字符串数组）传入；`lint` 与测试会按该词表扫描 `.github/`、`README.md`、`CHANGELOG.md`、`.parity/`、`.vscode/`。

## 内部名称清单

探测业务项目（`probe-exemplar` / `probe-legacy`）时，工具会自动识别可能属于内部专有的名称，并在**本机、仓库之外**生成一份「内部名称清单」，供 `npm run lint` 与测试的自检使用。

- **什么时候生成**：第一次运行 `probe-exemplar` 或 `probe-legacy` 时自动生成；再次探测只做并集。
- **识别哪些名称**：被探测项目 `package.json` 的名称与依赖里的私有 scope、`repository` / `homepage` 与 git remote 的主机及 owner/repo 段、自定义元素标签前缀与内部标签、自定义基类及其来源模块、源码里出现的非公共主机名（如内网域名）、`.npmrc` 的 registry 主机行。通用词（`login` / `user` / `api` / `src` / `components` 等）、过短候选与纯数字一律不入清单。
- **放在哪里**：默认 `<homedir>/.frontend-migration-kit/neutrality-terms.json`（顶层 JSON 字符串数组），可用环境变量 `FMK_NEUTRALITY_HOME` 覆盖目录；同目录下另有 `neutrality-terms.state.json` 记录曾经自动识别过的候选。
- **目录必须在仓库之外（强制）**：生成前先用 realpath 解析清单目录的真实路径（含 symlink），只要它落在**任何** git 仓库工作树内（工具仓库、当前项目、每个被探测项目及其 worktree），探测直接失败并给出中文提示，绝不创建目录、绝不写入任何文件。
- **为什么不会上传**：清单写在仓库之外，任何 `git add -A` 都拿不到它；同时探测会幂等地把三个清单文件名（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）追加进 `.git/info/exclude`（仓库内确有清单文件时再补根 `.gitignore`），`migrate.mjs guard-commit` 与 `bootstrap-done` / `mark-migrated` / `wave-next` / `parity.mjs quarantine` / `parity.mjs restore-patch` 会拦截任何进入暂存区或工作区的清单文件，`npm run lint` 也会拒绝被 git 跟踪的清单文件。守卫按 fail-closed 设计：git 调用失败一律非零退出并报错，绝不当作「没有清单」放行；路径解析使用 `-z`（NUL 分隔），带引号、换行或重命名的特殊文件名同样无法绕过。
- **怎么手动增删**：直接编辑该 JSON 数组即可。手动添加的条目永远保留；手动删除的自动条目不会在下次探测时被重新加回。清单或状态文件损坏时探测会报错并保留原文件，不会静默覆盖。
- **安全边界**：识别过程对被探测项目严格只读，绝不读取 `.env*`，也不会把作者姓名或邮箱写进清单；`.npmrc` 按行流式读取，内存中同一时刻只有当前一行，任何含鉴权关键字（`auth`、`token`、`passw`、`secret`、`cert`、`key`）的行整行立即丢弃，不进入任何待处理文本。

## License

[MIT](./LICENSE)

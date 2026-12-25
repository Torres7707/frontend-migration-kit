# 迁移子代理手册：搭建标杆最小可编译新底座（worker-bootstrap）

本任务目标：严格参照 `.migrate/exemplar-profile.json`、`.migrate/exemplar-playbook.md` 与 `.migrate/migration-blueprint.json`，在当前新项目工作区搭好**最小可运行、全绿可编译的新底座**。严禁修改 `../legacy-ref/**` 与标杆目录。

## 执行步骤
1. 读取 `.migrate/exemplar-profile.json` 与 `.migrate/migration-blueprint.json`：
   - 对齐目标 `package.json`（构建工具、框架、TS、状态库、路由、单测框架 `@web/test-runner` / `Vitest` / `Jest`，不引入标杆没有的多余包，且不安装 Playwright 到业务仓库）；
   - 复制/适配标杆的基础配置文件（`tsconfig.json`、`vite.config.*` / 构建配置、`web-test-runner.config.*` / 测试配置、Lint/样式入口与主题 token）；
   - **安装项目依赖**：在目标新项目运行 `npm install`（或标杆对应的包管理器安装命令），确保 `typescript` 等开发依赖已就绪；若 AST 校验时 `typescript` 位于其他位置，提醒通过 `PARITY_TS_PATH` 环境变量指定（严禁将个人路径写入仓库文件）。
   - **安全合并标杆 AI 资产（`stack.existingAiAssets`）**：
     - 若标杆包含自有 `.github/skills/*`，在不覆盖 `frontend-migration-kit` 核心技能的前提下同步引入；
     - 若标杆包含 `.github/copilot-instructions.md`，**严禁整文件覆盖本套件的七条红线（`## 七条红线`）**！仅将其约定追加至现有 `.github/copilot-instructions.md` 末尾的 `## Inherited Exemplar Conventions` 小节下。
2. 创建最小占位壳（入口 `index.html`/`src/main.*`、基础路由壳、鉴权/HTTP 初始化占位、1 个最小冒烟单测）。
3. 门禁验证（必须全部通过，优先遵从 `config.typecheckCmd` / `exemplar.stack.typecheckCmd`）：
   - 类型检查：运行 `typecheckCmd`（如 `npx tsc --noEmit`，有 TS 时必须通过）；
   - 测试：`npx web-test-runner <smokeTest>` / `npx vitest run` / `npx jest` 冒烟通过（实际通过测试数 > 0）；
   - 构建：`npm run build`（若已配置）通过。
4. 显式 `git add` 底座文件（严禁 `git add .`），按仓库规范本地 commit（严禁 `--no-verify`、严禁 `git push`），若 `commit-msg` hook 鉴权失败立即返回 `STATUS: AUTH_BLOCKED`。
5. 执行登记：
   - 成功时运行：
     ```bash
     node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-done
     ```
   - 若因外部依赖/编译/环境硬阻塞无法通过门禁，运行：
     ```bash
     node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason '<具体报错>'
     ```
     脚本采用两段式熔断：第 1 次调用记录 `(1/2)` 并保持 `bootstrapStatus` 为 `PENDING`（下一次 `wave-next` 仍返回 `RUN_BOOTSTRAP`，允许重试 1 次）；连续第 2 次调用才将 `bootstrapStatus = 'BLOCKED'`（此后 `wave-next` 返回 `BOOTSTRAP_BLOCKED`）。本次子代理尝试返回 `STATUS: BLOCKED`。

返回首行必须为 `STATUS: DONE`、`STATUS: BLOCKED` 或 `STATUS: AUTH_BLOCKED`。

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

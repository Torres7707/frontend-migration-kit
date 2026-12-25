# 迁移子代理手册：单模块按标杆样板与蓝图迁移（worker-migrate）

本任务目标：把当前波次的 1 个模块从 `../legacy-ref` 迁移至新项目。严格遵守：**架构与代码写法跟标杆（`.migrate/exemplar-profile.json`），100% 业务逻辑跟老项目（`../legacy-ref`）**。

## 执行步骤
1. 登记开始：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs start-migrate <模块名>
   ```
2. 阅读上下文（极简按需读）：
   - 对应 `adapterReferences`（如 `adapters-vue.md` + `adapters-openwc.md` 或 `adapters-react.md` + `adapters-openwc.md`）；
   - `.migrate/exemplar-playbook.md` 中本角色对应的 **Golden 样板文件**（`goldenSnippets` / `extraSnippets`，只学基类继承、标签前缀、HTTP/状态封装与单测写法，绝不抄标杆业务）；
   - `.migrate/migration-blueprint.json` 的 `componentReuseMap`：遇到 **`REUSE_CANDIDATE`** 时**必须先逐项核验 `props` / `events` / `slots`（含 `scoped-slot`）契约是否等价**；仅当 `contractVerified === true`（标记为 **`REUSE_EXEMPLAR_COMPONENT`**）时才强制复用标杆组件，否则自行迁移实现；
   - 老模块源码 `module.oldPaths`（如已运行 `codemod`，直接在已生成文件上做 TS 类型与细节补齐）。
3. 编写目标代码与**同框架定向单测**：
   - 1:1 保留老模块所有条件分支、默认值、接口 URL/query/body 字段、提示文案与副作用（除非在 `.parity/allowed-diffs.md` 登记 `diffId` 豁免）；
   - 按目标新项目单测框架编写核心分支与接口入参单测：
     - Open-WC：`@web/test-runner` + `@open-wc/testing`（`fixture`, `html`, `expect`）；
     - React/Vue：`Vitest` 或 `Jest`；
   - 严禁 `skip` 或 mock 被测函数本身，严禁出现“零测试通过”。
4. 门禁校验（遵从 `typecheckCmd` + 定向单测 + 防连坐铁律）：
   - 类型检查：按 `.parity/config.json` / `.migrate/exemplar-profile.json` 的 `typecheckCmd` 执行（如有 TS，如 `npx tsc --noEmit`）；
   - 定向单测（严禁使用跳过测试的空跑参数，必须核验实际通过测试数 > 0；桥接 `.parity/` 后亦可运行 `node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd '<定向单测命令>'`，**必须显式传测试命令**，脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`）：
     - Open-WC：`npx web-test-runner <本模块测试文件...>`
     - Jest：`npx jest --findRelatedTests <改动文件...>`（以及本模块直接对应的 `*.test.*`）
     - Vitest：`npx vitest related --run <改动文件...>`（以及本模块直接对应的 `*.test.*`）
   - `npm run build`（若已配置）。
5. 门禁全绿后显式 `git add <源码与单测文件...>`（严禁 `git add .`），遵循 `recentCommitSubjects` 本地 commit（严禁 `--no-verify`、严禁 `git push`）。若外部 `commit-msg` hook 鉴权失败，立即返回 `STATUS: AUTH_BLOCKED`。
6. 登记完成（如实际写入路径与蓝图建议不同，传 `--new-paths` 更新）：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs mark-migrated <模块名> [--new-paths path1,path2]
   ```
   若遇不可自愈硬阻塞，调用：
   ```bash
   node .github/skills/migrate-core/scripts/migrate.mjs block-module <模块名> --reason '<精确原因>'
   ```

返回首行必须为 `STATUS: MIGRATED`、`STATUS: BLOCKED` 或 `STATUS: AUTH_BLOCKED`（4 行内附 commit hash 与实际通过单测数）。

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

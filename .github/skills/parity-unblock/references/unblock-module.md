# 清障子代理手册：单模块解封与规范提交（unblock-module）

本任务目标：严格以老分支（`../legacy-ref`）为唯一业务基准，解封当前这一个 `BLOCKED` 模块，通过门禁后完成规范的本地原子 commit 并调用 `mark-fixed`。

## 按队列类型执行修复

### 情况 0：`RESUME_FIX` 或 `REOPENED`（断点续修 / 独立裁判打回补修）
- 若为 `RESUME_FIX`：先执行 `git status --short` 与 `git diff` 审阅上次中断留下的改动，**不要重新运行 `restore-patch`**；方向正确则继续收尾，半成品严重损坏则仅回滚当前模块改动后对照 `.parity/<模块名>-diagnosis.md` 重修。
- 若为 `REOPENED`：**不要重新运行 `restore-patch`**；直接运行 `start-fix <模块名>`，重点对照 `.parity/<模块名>-diagnosis.md` 末尾新增的 `🔄 二轮交叉复审打回补修` 段落精准补齐，然后进入门禁校验与提交。

### 情况 A：`ENV_OR_HOOK_WITH_PATCH`（有 `.parity/quarantine/` 补丁或受 hook 阻塞）
1. 先运行恢复补丁命令（若 `patchFile` 或 `untrackedBackupDir` 非空）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs restore-patch <模块名>
   ```
   *(若命令退出码为 `3` 提示三方合并冲突：严禁盲目重试；按输出列表以 `../legacy-ref` 为唯一基准解决 `<<<<<<<` 冲突标记，或执行 `git checkout -- <冲突文件>` 丢弃半成品后对照 `.parity/<模块名>-diagnosis.md` 干净重修。)*
2. 运行 `node .github/skills/migrate-core/scripts/parity.mjs start-fix <模块名>`。
3. 对照 `.parity/<模块名>-diagnosis.md` 与 `blockHistory` 逐项收尾：
   - 核对补丁是否遗漏测试更新（如缺失的回归单测则按新分支单测框架补齐）；
   - 排除补丁或工作区中不该入库的临时生成报告/产物文件；
   - 若补丁内涉及新文件映射遗漏，核实归属后再处理。

### 情况 B：`SHARED_TEST_OR_TYPE`（无补丁、受模块外单测或共享类型拖累）
1. 运行 `node .github/skills/migrate-core/scripts/parity.mjs start-fix <模块名>`。
2. 先核查当前代码与最近提交是否已经包含该模块 `.parity/<模块名>-diagnosis.md` 中的全部修复，并运行本模块定向单测与之前报错的关联单测：
   - 若全部已对齐且验证测试通过数 > 0，无需强造空提交，直接执行步骤 3（`mark-fixed`）；
   - 若仍有漏修或残留失败，精准补齐后进入提交门禁。

### 情况 C：`DEEP_LOGIC`（无补丁的复杂业务逻辑/异步回调竞态硬骨头）
1. 运行 `node .github/skills/migrate-core/scripts/parity.mjs start-fix <模块名>`。
2. 读取 `.parity/<模块名>-diagnosis.md` 与 `blockHistory` 提及的老分支原代码行号，重点逐条还原异步回调顺序、延迟返回防串数据、并发提交锁、边界条件与接口参数（老分支是唯一标准，严禁质疑或“优化”老行为）。
3. 针对这些复杂异步/边界分支补齐新分支框架下的回归单测（保留原有全部有效单测，严禁 `skip` 或 mock 掉被测函数）；若确需联动修改本模块之外的共享类型或测试 setup 文件，允许一并修改并在提交时显式 `git add`。

## 门禁校验与提交（3 种情况共用）
1. 依次运行以下 3 项校验（以 `.parity/config.json` 为准）：
   - 类型检查：运行 **`config.typecheckCmd`**（如有 TS，如 `npx tsc --noEmit`，退出码为 0）；
   - **定向关联单测（严禁在单模块阶段跑不带过滤的全量测试，必须核验实际通过测试数 > 0）**：
     优先调用：
     ```bash
     # 必须显式传测试命令（脚本不会自动读取 .parity/config.json 的 unitTest.runCmd）
     node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd '<定向单测命令>'
     # 或直接透传 argv：run-tests <模块名> -- npx vitest related --run <本模块改动及新增文件...>
     ```
     对应各栈底层定向命令：
     - Open-WC：`npx web-test-runner <本模块对应测试文件...>`；
     - Jest：`npx jest --findRelatedTests <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
     - Vitest：`npx vitest related --run <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
     - 若本模块尚无任何可执行的关联测试，先补齐最小回归单测直至实际通过数 > 0。
   - 构建校验：运行 `config.buildCmd`（如 `npm run build`，若项目配置了 build 脚本）通过。
   - **防连坐铁律**：若某个失败测试文件既不在本模块 `newPaths` 内、也未引用本模块改动文件（属于全库无关的历史遗留红灯套件或 `KNOWN_UNRELATED_FAILURES`），**严禁因此将本模块 `quarantine` 标为 `BLOCKED`**！只须确保本模块关联测试、`config.typecheckCmd` 与 `config.buildCmd` 通过后正常提交并 `mark-fixed`，在返回摘要里备注该无关失败文件名即可。
2. **仅当本模块自身存在无法解决的物理硬阻塞，或本模块自身门禁连续修复 2 次仍失败时**：
   严禁强行提交脏代码！立即执行：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs quarantine <模块名> --permanent --reason '<精确到文件:行号与报错>'
   ```
   保留 `.patch` 备份并直接结束本子代理任务（不要调用 `mark-fixed`）。
3. 门禁全绿后：
   - 运行 `git status --short`，若存在改动则仅显式 `git add` 本模块源码、联动共享底座文件与单测文件（**严禁 `git add .`**，严禁暂存 `.parity/` 过程文件）；
   - 按 `recentCommitSubjects` 所示仓库提交规范执行本地 commit（**严禁 `--no-verify`、严禁 `git push`**）；
   - 若本次为 `commit-msg` hook 鉴权再次失败（如 SSO / OIDC / IdP / 401/403 鉴权失败）导致无法提交，立即保留修改运行：
     ```bash
     node .github/skills/migrate-core/scripts/parity.mjs quarantine <模块名> --auth-blocked --reason 'AUTH_BLOCKED: commit-msg hook 鉴权失败: <报错>'
     ```
     （会无损备份 `.patch` 保持 `RETRY_LATER`，绝不误标永久 `BLOCKED`），并立即返回 `STATUS: AUTH_BLOCKED` 让总控熔断停机等待用户恢复登录；
   - 成功提交（或确认无需空提交）后运行：
     ```bash
     node .github/skills/migrate-core/scripts/parity.mjs mark-fixed <模块名>
     ```

最后返回 4 行内摘要，**首行必须为固定状态码**：
- `STATUS: FIXED`、`STATUS: BLOCKED` 或 `STATUS: AUTH_BLOCKED`
- commit hash（如有）、实际通过单测数与备注（如无关历史红灯文件名）

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

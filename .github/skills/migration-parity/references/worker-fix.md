# 子代理手册 B：1:1 行为修复 + 新分支单测同步 + 原子提交（RUN_FIX / RESUME_FIX / RUN_RETRY_FIX）

本任务目标：严格以老分支为唯一标准答案，清零当前模块未豁免差异，按新分支单测框架同步单测，过门禁后完成本模块独立原子本地 `git commit`。

## 步骤 1：现场恢复、二刷补丁加载与登记开始
1. **若为 `RESUME_FIX`**（上次中断遗留未提交改动）：先运行 `git status --short` 与 `git diff` 检查当前模块已改内容；方向正确则接着修完，若半成品已大面积损坏则对当前模块 `newPaths` 执行 `git checkout -- <newPaths...>` 从头修。
2. **若为 `RUN_RETRY_FIX`**（常规模块全部跑完后的**收尾二刷攻坚轮**）：
   - 先仔细阅读 `next --json` 传入的 `lastBlockReason`（上次卡住的具体原因与报错栈）；
   - 如存在 `patchFile` 或 `untrackedBackupDir`，可运行以下命令一键恢复上次已写好的半成品代码与新增单测，在此基础上只针对报错卡点换思路修复（若上次补丁思路本身错误，也可不恢复补丁直接基于当前干净代码重修剩余未核销项）：
     ```bash
     node .github/skills/migrate-core/scripts/parity.mjs restore-patch <模块名>
     ```
     *(若命令退出码为 `3` 提示三方合并冲突：严禁盲目重试；按输出列表以 `../legacy-ref` 为唯一基准解决 `<<<<<<<` 冲突标记，或执行 `git checkout -- <冲突文件>` 丢弃半成品后对照 `.parity/<模块名>-diagnosis.md` 干净重修。)*
3. 在终端运行：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs start-fix <模块名>
   ```
4. 读取 `.parity/config.json`（获取 `unitTest`、`typecheckCmd`、`buildCmd`）、`.parity/<模块名>-diagnosis.md`（若含 `🔄 二轮交叉复审打回补修` 重点处理打回项）以及 `.parity/allowed-diffs.md`（若存在）。
   - *(说明：`.parity/<模块名>-diagnosis.md` 中的 Markdown 复选框仅作人工阅读备注，真实流转状态与核销结果一律以 `.parity/state.json` 及 `parity.mjs` 子命令为准。)*

## 步骤 2：按老分支 1:1 修复业务代码（禁止质疑老分支）
- 逐条修复所有 `🔴 MISSING`（及 `REOPEN` 打回项），1:1 还原老分支判断条件、执行顺序、默认值、接口 URL/query/body 字段和报错提示；
- 逐条清理未在 `.parity/allowed-diffs.md` 注册 `diffId` 豁免的所有 `🟠 EXTRA`；
- **铁律**：老分支就是唯一基准。无论老代码看起来是否像历史 Bug，一律无条件按老分支还原，严禁保留新分支擅自添加的“优化/兜底”；
- 严禁改动 `../legacy-ref/**`、`.github/skills/**` 或模块范围外的无关业务代码。

## 步骤 3：按新分支单测框架同步更新与补充单测
- 按照 `.parity/config.json` 中的 `unitTest` 配置及新分支现有 `*.test.*` / `*.spec.*` 文件的目录、命名与 mock 约定编写/更新单测；
- 严禁安装新的测试依赖，严禁照搬老分支过时的 Enzyme / React 14 测试写法；
- 更新因清理 `🟠 EXTRA` 而受影响的既有单测断言，并为本次修复的 `🔴 MISSING` 与关键分支/接口入参/状态流转补充回归单测；
- 严禁使用 `skip`、删除有效断言或 mock 掉被测函数本身。

## 步骤 4：提交前硬门禁、「好坏剥离先落袋」与 `.patch` 备份挂起
依次运行以下校验（以 `.parity/config.json` 中检测到的命令为准）：
1. 类型检查：运行 `config.typecheckCmd`（如配置了 `npx tsc --noEmit`，退出码为 0）；
2. **定向关联单测（严禁在单模块阶段跑不带过滤的全量测试，必须核验实际通过测试数 > 0）**：
   优先调用（**必须显式传测试命令**，脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd 'npx vitest related --run <本模块改动及新增文件...>'
   # 或直接透传 argv（同样不走 shell）：
   # node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> -- npx vitest related --run <本模块改动及新增文件...>
   ```
   *(`--cmd` 会被拒绝执行含 shell 元字符（`; & | ^ ( ) < > % !`、`$(`、反引号、换行）的命令；需要管道/重定向时请改用脚本文件 + `-- <argv...>` 传参。)*
   对应底层定向命令参考：
   - Open-WC：`npx web-test-runner <本模块对应测试文件...>`；
   - Jest：`npx jest --findRelatedTests <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
   - Vitest：`npx vitest related --run <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
   - **防连坐铁律**：若报错来自与本模块完全无关的其他模块遗留红灯测试文件（未引用本模块改动文件），**严禁因此将本模块 `quarantine`**，仅在回报摘要中注明该无关失败文件名；若本模块尚无任何通过的测试，请先补齐有效单测再提交。
3. 构建校验：运行 `config.buildCmd`（如 `npm run build`，若项目配置了 build 脚本）通过。

### 若部分条目卡住或连续 2 次未过门禁（严禁让已修好部分白费！）
1. **好坏剥离、可过门禁项优先落袋**：
   若本模块有 10 条差异，其中 9 条已修通、仅 1 条因物理阻塞或复杂类型冲突卡住门禁：先暂存/剥离卡住的那 1 条改动，**把能通过上述全部 3 项硬门禁的 9 条连同对应单测先执行显式 `git add` 与 `git commit` 落袋保存**，并在 `.parity/<模块名>-diagnosis.md` 的人工备注中记录已处理条目（复选框仅为人类阅读提示）。
2. **卡住部分自动打 `.patch` 备份并挂起（首轮进 `RETRY_LATER`，二刷仍败才进 `BLOCKED`）**：
   保留（或重新写上）卡住的那部分未提交改动，运行：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs quarantine <模块名> --reason '<写清卡住的条目ID、文件:行号与完整报错原因>'
   ```
   *(注：若确认为 100% 缺少外部老依赖包或后端接口已下线、二刷也绝无可能自愈的硬阻塞，可加 `--permanent` 直接归入最终 `BLOCKED`。)*
   `quarantine` 会**先自动把未提交改动与新增单测完整备份到 `.parity/quarantine/`**，再回滚工作区保持全绿：首轮挂为 `RETRY_LATER`（等大盘跑完后自动派全新子代理二刷攻坚），二刷仍未通过才最终写入 `.parity/blocked-report.md`。调用 `quarantine` 后直接结束当前子代理任务（不要再调 `mark-fixed`）。

## 步骤 5：全部通过时显式 `git add`、原子本地 Commit 与登记完成
门禁全部通过且无遗留未修项后：
1. 运行 `git status --short`，仅显式暂存本模块修改的业务源码与更新/新增的单测文件：
   ```bash
   git add <业务源码文件...> <单测文件...>
   ```
   **严禁 `git add .`**，严禁暂存 `.parity/` 下的过程报告，**严禁执行 `git push`**。
2. 若有暂存改动，执行原子本地提交（**严格自适应仓库提交规范**：若 `next --json` 传入的 `recentCommitSubjects` 非空，或先跑 `git log -n 5 --no-merges --format=%s` 检查仓库已有前缀规范如工单号 `#12345 fix(parity/<模块名>): ...`，必须遵循该格式；严禁使用 `--no-verify` 跳过 `commit-msg` hook）：
   ```bash
   git commit -m '<遵循 recentCommitSubjects 的标题，默认 fix(parity/<模块名>): align legacy behavior and sync unit tests>' -m 'Resolved items from .parity/<模块名>-diagnosis.md'
   ```
   - 若因外部 `commit-msg` hook / SSO / OIDC / IdP / `401` / `403` 鉴权失效导致提交失败，立即保留当前改动运行：
     ```bash
     node .github/skills/migrate-core/scripts/parity.mjs quarantine <模块名> --auth-blocked --reason 'AUTH_BLOCKED: commit-msg hook 鉴权失败: <报错>'
     ```
     （无损备份 `.patch` 保持 `RETRY_LATER`，绝不误标永久 `BLOCKED`），并立即返回 `STATUS: AUTH_BLOCKED` 通知总控熔断停机！
3. 通知状态机登记修复完成（随后交由独立裁判执行 `recheck` → `mark-verified`）：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs mark-fixed <模块名>
   ```
4. 向主控返回摘要（不超过 5 行），**首行注明 `STATUS: FIXED` / `STATUS: BLOCKED` / `STATUS: AUTH_BLOCKED`**，附 commit hash 与实际通过单测数。

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

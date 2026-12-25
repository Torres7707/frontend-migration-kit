# 清障子代理手册：环境预检与共性底座清零（unblock-shared）

本任务目标：在批量解封 `BLOCKED` 模块之前，先一次性排掉**共性环境阻塞与公共底座红灯**，避免后面每个模块重复撞同一堵墙。

## 步骤 1：外部提交鉴权预检（若阻塞记录含 `hook` / `commit-msg` / `SSO` / `OIDC` / `IdP` / `401` / `403`）
1. 阅读 `unblock-plan` 传入的 `hasCommitMsgHook` 与 `recentCommitSubjects`（记住仓库真实提交信息格式，例如工单前缀规范）。
2. 若历史阻塞涉及 `commit-msg` hook（如外部认证 CLI、SSO / OIDC / IdP、401/403 鉴权失败、条件访问拒绝等），检查 `.git/hooks/commit-msg` 或 `.husky/commit-msg` 的鉴权依赖，在只读/无破坏前提下测试当前鉴权是否已恢复（如 `git commit --dry-run` 或对应 CLI 的 status/whoami 命令）。
3. **红线**：严禁使用 `--no-verify` 或修改/删除仓库 `commit-msg` hook。若外部登录态或网络策略**仍然失效**，立即停止并返回 `AUTH_BLOCKED: <需要用户恢复的具体登录/权限说明>`，不要继续修改业务代码。

## 步骤 2：全局类型检查与共享失败单测复核
1. 读取 `.parity/config.json` 确认 `typecheckCmd`、`unitTest.runCmd`、`buildCmd`。
2. 实跑一次 **`config.typecheckCmd`**（如配置了 `npx tsc --noEmit`）核实当前是否仍有全局 TS 报错（注意：历史报错可能早已被后续模块修好）。
3. **一次性跑 1 遍全量单测摸底**（按 `.parity/config.json` 的 `unitTest.runCmd`，如 `npx web-test-runner` / `npx jest` / `npx vitest run` / `npm test`），一次性揪出全库所有当前仍红的测试文件（包括 `blockHistory` 里未提及的历史红灯套件），避免后续单模块子代理反复被无关红灯拖红。

## 步骤 3：仅修复共性底座问题（若有）
- 若存在真实的全局 TS 配置/类型声明缺失、测试 setup mock 缺失（如 `matchMedia`、`ResizeObserver`、`localStorage` 等）或公共工具/共享单测本身的共性根因，集中一次性修复并确保 `config.typecheckCmd` 与这些共享单测全绿；
- 按 `recentCommitSubjects` 规范格式显式 `git add` 公共底座文件并做 1 笔本地提交（如 `fix(parity/shared): resolve shared type and test setup blockers`，**严禁 `--no-verify`、严禁 `git push`**）；
- 若某个全量红灯测试文件确实依赖后续 `DEEP_LOGIC` 模块修复而暂时无法在阶段 1 单独修绿，将其文件名写入返回摘要的 `KNOWN_UNRELATED_FAILURES` 列表（不要擅自 `skip`）；
- 若检查后发现 `typecheckCmd` 和全量单测已经全绿（全是历史旧报错），不做任何改动与空提交。

## 返回格式（不超过 8 行）
明确返回：
- `STATUS: OK` 或 `STATUS: AUTH_BLOCKED`（若失效写明用户唯一需执行的登录动作）
- 当前 `typecheckCmd` 与全量单测基线实测结果
- `KNOWN_UNRELATED_FAILURES`：若仍有暂未修绿的跨模块遗留失败测试文件，列出文件名（无则写 `无`）
- 是否产生了共性底座修复 commit（及 commit hash）
- 仓库提交信息格式摘要（供后续模块修复子代理复用）

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

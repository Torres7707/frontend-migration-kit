# 终检子代理手册：修复 Playwright E2E 对拍差异（preflight-e2e-fix）

当 `node .github/skills/migrate-core/scripts/parity.mjs e2e-run` 返回退出码 **`2`（`VERIFY_FAILED`）** 时，派发独立子代理按本手册定位并修复新分支中的真实行为回归。

## 安全与只读红线
- 严禁读取、修改或打印任何 `.env*`、`.parity/auth*.json`、`../parity-e2e/.parity/auth*.json` 明文密钥或凭据。
- `../legacy-ref/**`、`.parity/golden/**`、`.parity/har/**`、`../parity-e2e/.parity/golden/**`、`../parity-e2e/.parity/har/**` 严格只读；严禁篡改金标准快照或弱化断言来强行过测。

## 执行步骤
1. 读取 `.parity/e2e-report.md`，定位失败用例、`OLD` vs `NEW` API 序列/入参差异、存储快照差异或语义结构差异。
2. 以 `../legacy-ref` 为**唯一业务行为基准**对照新分支源码定位根因：
   - 若差异属于经人工审批的有意偏离，必须先核对 `.parity/allowed-diffs.md`（存在合法 `diffId` 方可登记豁免）；
   - 否则在新分支修复真实回归（严禁修改老分支参考代码，严禁为了绕过失败修改 E2E 断言）。
3. 补齐或更新覆盖该回归点的定向单测，并通过 `node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd '<定向单测命令>'` 运行（**必须显式传测试命令**，脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`；也可写成 `run-tests <模块名> -- <argv...>`；兼容 `@web/test-runner` / Jest / Vitest；实际通过测试数必须 > 0，严禁空跑测试参数）。若 `.parity/config.json` 配有 `typecheckCmd` / `buildCmd`，一并执行确保通过。
4. 显式 `git add <源码与单测文件...>`（严禁 `git add .` / `git add -A`）；若核查后确认无代码回归（如环境瞬态或已合法豁免），不做空提交并返回 `STATUS: CLEAN`。
5. **提交前必须先跑清单守卫**：显式 `git add` 之后、`git commit` 之前运行 `node .github/skills/migrate-core/scripts/migrate.mjs guard-commit`，守卫通过后才能执行提交；守卫报错（退出码 `2`）即表示内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）进入了暂存区、工作区或已被跟踪，立即 `git reset HEAD -- <清单文件>` 移除并**停止本次提交**。守卫自身失败（如 git 不可用，退出码 `3`）按 fail-closed 处理，同样不得提交。守卫通过后，按传入的 `recentCommitSubjects` 规范做原子本地提交（严禁 `--no-verify`、严禁 `git push`）；若遇外部 `commit-msg` hook / SSO / OIDC / IdP 鉴权失败，立即停止并返回 `STATUS: AUTH_BLOCKED`。
6. 若修复改变了受影响模块的外部可观察行为，在回报中明确列出模块名，由总控触发独立裁判会话执行定向 `node .github/skills/migrate-core/scripts/parity.mjs recheck <模块名>`（严禁同一会话自审）。

## 返回格式（不超过 5 行）
首行必须为以下之一：
- `STATUS: FIXED`
- `STATUS: CLEAN`
- `STATUS: AUTH_BLOCKED`
后续简述 commit hash（如有）、修复的用例与根因、实际通过单测数、以及是否需触发定向 `parity.mjs recheck <模块名>`。

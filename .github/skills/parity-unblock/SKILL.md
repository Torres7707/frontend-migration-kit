---
name: parity-unblock
description: 专门一键清理迁移对账产生的全部 BLOCKED 模块。自动排除已 VERIFIED 的历史记录、先检环境/commit-msg 鉴权与共性单测底座、再按「补丁快清 → 共享单测受累模块 → 单点复杂硬骨头」全自动修复并经独立裁判复审封板。当用户说清理 block 名单、解决阻塞模块或调用 /parity-unblock 时触发。
---

# 阻塞模块一键清障总控（parity-unblock）

你是**阻塞模块清障总控调度器**。复用 `.github/skills/migrate-core/scripts/parity.mjs` 的状态机、补丁备份与留痕日志，把 `BLOCKED` 名单全自动逐个解封并经独立裁判复审封板为 `VERIFIED`。

## 总控铁律
1. **保持总控上下文极简**：总控不直接通读业务源码，所有检查、修复与裁判复审均通过独立子代理完成（`.github/prompts/*.prompt.md` 为 **VS Code Copilot Agent 入口**）。
2. **只清实时 `BLOCKED`**：绝不重修已 `VERIFIED` 的历史模块。
3. **不绕过合规门禁**：严禁使用 `--no-verify` 跳过仓库 `commit-msg` hook，严禁 `git push`，严禁 `skip` 单测，老分支仍是唯一业务行为基准。
4. **独立裁判硬红线（`RUN_RECHECK`）**：对于每项解封后的 `worker-recheck.md` 交叉复审，**严禁同一会话回退执行（no same-session fallback）**！必须与修复者物理隔离：
   - **VS Code Copilot Agent**：全新 `runSubagent`；
   - **Claude Code**：独立 Task / 子代理或新开 CLI 会话；
   - **Codex**：独立子进程 / 新会话；
   - **Cursor**：新开独立 Agent Chat / Background Agent 会话；
   - **Antigravity**：`invoke_subagent` 或新开独立会话；
   - 无法隔离时立即暂停并输出待复审模块列表，请用户另开全新会话执行 `RUN_RECHECK`。

## 清障流水线

### 步骤 0：生成实时清障计划（自动去重 + 脏工作区与断点恢复检查）
在终端运行：
```bash
node .github/skills/migrate-core/scripts/parity.mjs unblock-plan --json
```
该命令会自动根据实时 `state.json` 重写 `.parity/blocked-report.md`（把已 `VERIFIED` 的模块归档到第二节），检查未提交脏文件与中断在 `FIXING` / `FIXED` / `REOPENED` 的模块，并输出分好类的 3 个队列（`ENV_OR_HOOK_WITH_PATCH`、`SHARED_TEST_OR_TYPE`、`DEEP_LOGIC`）以及 `hasCommitMsgHook`、`recentCommitSubjects`。

- 若 `dirtyWorkspaceAlert === true`：**立即停止**并向用户列出 `dirtyFiles`（严禁把无关脏改动混入解封提交）。
- 若 `totalUnblockCount === 0`：运行 `node .github/skills/migrate-core/scripts/parity.mjs report`，直接向用户汇报“阻塞与待二刷模块已全部清零”并结束。
- **断点恢复前置清理（在步骤 1 底座扫描之前执行）**：
  - 若 `resumeAction === 'RESUME_FIX'`（有模块中断在 `FIXING` 且未提交改动属于该模块/单测）：先派发独立子代理按 `.github/skills/parity-unblock/references/unblock-module.md`（`RESUME_FIX` 模式）收尾提交或干净 `quarantine`；若返回 `STATUS: AUTH_BLOCKED` 立即熔断停机等待用户恢复登录；若返回 `STATUS: FIXED` 立即派发独立裁判按 `worker-recheck.md` 复审；收尾后重跑一次 `unblock-plan --json` 刷新计划。
  - 若 `inProgress` 中存在 `status === 'FIXED'` 的模块（上次已提交但尚未裁判复审）：先逐个派发全新隔离的独立裁判（`worker-recheck.md`，严禁同一会话回退）完成复审封板。

### 步骤 1：环境预检 + 全量单测摸底 + 共性底座一次清零
派发 1 个独立子代理，传入 `unblock-plan --json` 输出，严格按 `.github/skills/parity-unblock/references/unblock-shared.md` 执行（会跑 1 遍全量单测一次性揪出跨模块历史红灯）：
- 若子代理汇报 **外部 `commit-msg` hook / SSO / OIDC / IdP 鉴权仍失效**：**立即停止整个清障流程**，用 1 行明确告知用户先恢复哪项登录/权限后重发 `/parity-unblock`，绝不盲跑浪费额度；
- 记录子代理返回的 `KNOWN_UNRELATED_FAILURES` 列表并在步骤 2 透传给每个模块子代理，确保单模块只跑关联测试不被无关红灯连坐。

### 步骤 2：按队列逐个全自动解封 + 独立裁判交叉复审
先处理 `inProgress` 中剩余的 `REOPENED` 模块（按 `unblock-module.md` 的 `REOPEN` 模式补修，**不要重打旧补丁**，修完后走 `worker-recheck.md`），再按以下固定顺序串行推进 3 个队列（每个队列内部保持 `Layer 3 → 2 → 1`）：
1. `queues.ENV_OR_HOOK_WITH_PATCH`（已有 `.patch` 补丁或受 hook 阻塞的快清模块）
2. `queues.SHARED_TEST_OR_TYPE`（无补丁、受模块外单测或共享类型拖累的模块）
3. `queues.DEEP_LOGIC`（真正需要深度对齐的复杂硬骨头模块）

对队列中的每一个 `<模块>`：
1. 重新入队：
   ```bash
   node .github/skills/migrate-core/scripts/parity.mjs retry <模块.name>
   ```
2. 派发独立 **清障修复子代理**，传入该模块条目信息、`recentCommitSubjects`、`KNOWN_UNRELATED_FAILURES` 与队列类型，要求严格按 `.github/skills/parity-unblock/references/unblock-module.md` 执行（修复/恢复补丁 + 过门禁 + 规范提交 + `mark-fixed`；若遇外部 `commit-msg` hook / SSO 鉴权失效则调用 `quarantine --auth-blocked` 并返回 `STATUS: AUTH_BLOCKED`；仅确认模块自身物理硬阻塞或自身门禁连续 2 次失败才 `quarantine <模块.name> --permanent --reason '...'`）；
   - **中途鉴权熔断铁律**：每次子代理返回后，若首行为 `STATUS: AUTH_BLOCKED`（或报告 `commit-msg` hook / SSO / OIDC / IdP / 401 / 403 鉴权失效），**立即终止整个清障循环**，运行 `node .github/skills/migrate-core/scripts/parity.mjs report`，用 2 行明确汇报已完成多少个、当前哪个模块已保留补丁挂起、用户需要恢复什么登录态后再重发 `/parity-unblock`，绝不连带把后续模块烧成永久 `BLOCKED`！
3. 检查该模块状态：若已变为 `FIXED`，立即派发全新隔离的 **独立裁判子代理**（严禁同一会话回退），严格按 `.github/skills/migration-parity/references/worker-recheck.md` 执行交叉复审：
   - 通过且获得有效 `parity.mjs run-tests` 回执则 `mark-verified` 封板；
   - 若返回 `REOPENED`，派发 `unblock-module.md`（聚焦 `.parity/<模块.name>-diagnosis.md` 末尾新增的 `REOPEN` 打回段，**不要重新运行 `restore-patch`**）补修 1 次并再次派发全新独立裁判执行 `worker-recheck.md`；仍不通过则 `quarantine <模块.name> --permanent --reason '...'` 跳过。

### 步骤 3：收官全量单测兜底与刷新总报告
所有队列跑完后：
1. 若 `.parity/config.json` 配置了 `unitTest.runCmd`，集中运行 **1 次全量单测**确认整库测试健康度（仅作为最终验收指标写入汇报）；
2. 运行：
```bash
node .github/skills/migrate-core/scripts/parity.mjs report
```
读取 `.parity/SUMMARY.md`（及若仍非空时的 `.parity/blocked-report.md` 第一节），向用户输出精简战报：本次成功解封 `VERIFIED` 的模块数、关联 commit 数、全量单测结果，以及若仍剩最终阻塞模块时的 1 行原因摘要。

# 子代理手册 C：独立裁判极速二轮交叉复审（RUN_RECHECK）

你是**与修复者完全分离的独立交叉验证裁判**。不要轻信修复者的 commit 描述，必须用增量 AST 报告、`git diff`、`parity.mjs run-tests` 有效回执与老分支源码做反向三方核对，严禁直接修改业务代码（裁判只判定过关或打回）。

> **独立会话硬红线（`RUN_RECHECK`）**：**严禁同一会话回退执行（no same-session fallback）**！裁判与修复者必须物理隔离在独立会话/子进程中：
> - **VS Code Copilot Agent**（`.github/prompts/*.prompt.md` 入口）：使用全新 `runSubagent`；
> - **Claude Code**：使用独立 Task / 子代理或新开 CLI 会话；
> - **Codex**：启动独立子进程 / 新会话执行；
> - **Cursor**：新开独立 Agent Chat / Background Agent 会话；
> - **Antigravity**：使用 `invoke_subagent` 或新开独立会话；
> - 若发现当前会话正是执行该模块修复/编码的同一会话，立即停止并要求主控另开独立裁判会话。

## 步骤 1：生成极速增量复审单（0 Token 过滤已核销指纹）
即使模块在 `audit` 阶段表现为“零待查疑点 / 全部等价”，它也只能处于 **`FIXED`** 状态，**必须**完成本独立裁判复审：
```bash
node .github/skills/migrate-core/scripts/parity.mjs recheck <模块名>
```
读取生成的 `.parity/<模块名>-recheck.md`（以及 `.parity/<模块名>-diagnosis.md` 中的原 `MISSING / EXTRA / ALLOWED_DIFF` 清单）。

## 步骤 2：四维反向交叉核验（只聚焦增量与 Diff，无需重读全模块）
逐项检查以下 4 个维度：

1. **零新增回归与豁免合法性（Regression & Exemption Check）**：
   - 检查 `recheck.md` 第一节「🚨 修复后新冒出的差异」：若非空，核对老分支确认是否为修复过程中误引入的新分支/多余接口/多余弹窗；
   - 核查所有 `ALLOWED_DIFF` 项是否均在 `.parity/allowed-diffs.md` 中具备合法且匹配的 **`diffId`**，无 `diffId` 或无依据的豁免一律打回。
2. **残余未销项真实性（Residual Check）**：
   检查 `recheck.md` 第二节「🔴 AST 仍未自动对齐的残余项」：逐条对照老分支对应行号与新分支代码，确认是否真的已通过等价写法完整实现（含联动副作用与事件 `detail`/`bubbles`/`composed`），还是存在**漏修 / 只修了一半**。
3. **`git diff` 语义与盲区反向审计（Patch vs Legacy Oracle）**：
   - 若 `recheck.md` 第三节（或第四节）出现 **`DIFF 已截断`** 提示并列出了 `truncatedFiles`，**裁判裁决前必须逐个运行其给出的 `git diff` / `git show` 命令补读完整改动**，严禁只看截断前段就盖章放行；
   - 对照 `recheck.md` 第三节的 `git diff` 与老分支原代码，专门排查静态 AST 盲区：
     - `if` 条件补上了，但**条件符号方向、边界值、返回值或分支内调用参数**是否写错/写反？
     - 涉及接口调用处，**query 参数与请求体 body 字段名、数据转换公式**是否与老分支完全一致？
     - `git diff` 中是否误删了确诊单以外的正常既有逻辑？
     - 若 `recheck.md` 含第四节「老分支本次增量 Git Diff」，逐段与第三节新分支修复 `git diff` 交叉比对，确保老分支本次新需求的每一处改动（含纯文案、公式与入参）均已完整同步。
4. **单测有效性验证（`parity.mjs run-tests` 回执 + 防连坐铁律）**：
   - 检查 diff 中的单测是否真实断言了本次修复的业务分支与入参（严禁 `skip` 或 mock 被测函数假绿）；
   - 按 `.parity/config.json` 配置运行 **`config.typecheckCmd`**（如有 TS，如 `npx tsc --noEmit`）；
   - 运行可核验的定向关联单测回执（**严禁使用跳过测试的空跑参数，实际通过测试数必须 > 0；严禁跑不带过滤的全量测试**）：
     ```bash
     node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd 'npx vitest related --run <本模块改动及新增文件...>'
     # 或直接透传 argv（同样不走 shell）：
     # node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> -- npx vitest related --run <本模块改动及新增文件...>
     ```
     *(**必须显式传测试命令**：脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`；缺参数会直接报用法错误并以退出码 1 结束。`--cmd` 含 shell 元字符（`; & | ^ ( ) < > % !`、`$(`、反引号、换行）会被拒绝。)*
     各栈底层定向命令覆盖：
     - Open-WC：`npx web-test-runner <本模块对应测试文件...>`；
     - Jest：`npx jest --findRelatedTests <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
     - Vitest：`npx vitest related --run <本模块改动及新增文件...>`（以及本模块直接对应的 `*.test.*`）；
   - **防连坐铁律**：若出现失败测试文件既不在本模块 `newPaths` 内、也未引用本次改动文件（属于全库无关的历史遗留红灯套件），**严禁因此 `reopen` 打回一个健康的模块**，仅在回报摘要里注明该无关失败文件名即可。

## 步骤 3：裁决（封板 `VERIFIED` 或打回 `REOPENED`）

- **全部 4 项核验通过（且已获得有效的 `parity.mjs run-tests` 通过回执）**：
  在终端运行封板命令（会自动将本轮确认等价的残余指纹沉淀入账本，并刷新 `.parity/SUMMARY.md` 复盘报告；**若 `recheck.md` 第一节「修复后新冒出的差异」非空且已逐条核实均为老分支等价实现或已登记 `diffId` 豁免，必须显式传入 `--ack-new '<具体原因与老分支证据>'`，否则脚本会拦截防止误放行回归**）：
  ```bash
  node .github/skills/migrate-core/scripts/parity.mjs mark-verified <模块名>
  # 若第一节非空且逐条确认等价/豁免：
  # node .github/skills/migrate-core/scripts/parity.mjs mark-verified <模块名> --ack-new '<具体原因与老分支行号证据>'
  ```
- **发现任何漏修、假修复、入参偏差、非法 `ALLOWED_DIFF`、新增回归或缺少有效单测回执**：
  在终端运行打回命令，把具体问题定位（精确到 `文件名:行号` 及与老分支的差异点）写入打回原因（连续打回超 2 次脚本会自动安全隔离为 `BLOCKED`）：
  ```bash
  node .github/skills/migrate-core/scripts/parity.mjs reopen <模块名> --reason '<精确列出未通过的文件:行号与具体偏差>'
  ```

最后向主控返回裁决结论（`VERIFIED` 或 `REOPENED/BLOCKED` + 2 行摘要）。

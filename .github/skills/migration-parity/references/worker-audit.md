# 子代理手册 A：模块 AST 对账与 100% 疑点 ID 核查（RUN_AUDIT）

本任务**只读代码与提交诊断结果，严禁修改任何业务源码**。老分支是唯一行为基准。

## 步骤 1：运行模块 AST 对账
在终端运行：
```bash
node .github/skills/migrate-core/scripts/parity.mjs audit <模块名>
```
- 若脚本直接输出 `零待查疑点，直接盖章 VERIFIED`，立即结束任务向主控汇报。
- 否则打开 `.parity/<模块名>-audit.md`，查看所有剩余未核查的 `- [ ] [<ID>]` 条目（之前中断已保存过的条目已被脚本自动过滤，无需重查）。

## 步骤 2：按行号精读并增量落盘（防中断丢失）
逐条核查 `.parity/<模块名>-audit.md` 中的 `- [ ] [<ID>]`：
- **省 Token 读法**：只按报告给出的 `文件:行号` 读取对应老文件与新候选文件上下 **35~40 行**；涉及 API 调用时，必须同时核对老新两侧的 **query 参数与请求体 body 字段**；涉及 `REDUX` 时，核对老 reducer / thunk 联动副作用在新 Zustand store / service 中是否完整承接。
- **增量同步条目 `[LEGACY-DIFF-1]`**（当老分支拉取了新需求时自动出现）：逐段检查报告第八节「老分支本次增量 Git Diff」（涵盖文案、公式、入参字段、样式等无新增 `if` 的改动）是否已在新分支同步实现，若存在未同步改动判 `MISSING` 并在 `plan` 列出全部待迁改动；若已完全同步判 `EQUIVALENT` 并附上新分支 `文件:行号` 证据。
- **每核查完 10~15 条（或全部少于 15 条时一次性）**，写入临时 JSON 文件 `.parity/tmp-diagnosis-batch.json` 并调用脚本增量落盘（即使中途断连也不会丢失已审进度）：

```json
[
  {
    "id": "DEC-OLD-1",
    "verdict": "MISSING",
    "evidence": "老 Order.jsx:42 判断 order.isVip 走特批接口，新 Order.tsx:55 未做该判断",
    "plan": "在 src/pages/order/Order.tsx 提交前补齐 order.isVip 分支及对应入参"
  },
  {
    "id": "DEC-NEW-2",
    "verdict": "EXTRA",
    "evidence": "新 Order.tsx:61 新增 order.amount > 10000 拦截，老 Order.jsx 无此限制",
    "plan": "按老分支行为删除 amount > 10000 拦截判断"
  },
  {
    "id": "REDUX-1",
    "verdict": "EQUIVALENT",
    "evidence": "老 Order.jsx:88 dispatch(CANCEL_ORDER) <-> 新 useOrderStore.ts:34 cancelOrder 逻辑与入参完全等价"
  }
]
```

运行增量写入命令：
```bash
node .github/skills/migrate-core/scripts/parity.mjs diagnose <模块名> --input .parity/tmp-diagnosis-batch.json
```
*(注：只有 `.parity/allowed-diffs.md` 中人工明确登记豁免的条目才允许判 `ALLOWED_DIFF`；严禁擅自把新分支多出的校验或改写判为豁免。)*

## 步骤 3：100% 疑点 ID 覆盖硬门禁
全部条目提交后，删除 `.parity/tmp-diagnosis-batch.json` 并运行：
```bash
node .github/skills/migrate-core/scripts/parity.mjs verify-diagnosis <模块名>
```
- 若脚本报出 `缺失 ID`，补查缺失 ID 后再次 `diagnose` + `verify-diagnosis`，直到脚本退出码为 `0` 并生成 `.parity/<模块名>-diagnosis.md`。
- 向主控返回 `MISSING / EXTRA / EQUIVALENT` 数量摘要即可（不超过 5 行）。

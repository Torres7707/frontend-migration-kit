# 终检子代理手册：无分支契约单测（Golden Input → Output）补齐（preflight-contracts）

本任务目标：针对 `.parity/preflight-report.md` 第三节分配给你的第 3 层 / 第 2 层无分支热点函数（HTTP 请求参数组装、字段映射、默认值、计算公式），以 `../legacy-ref` 为唯一标准答案编写 **Golden Input → Output 契约单测**，并修正发现的隐蔽字段名/类型/公式偏差。

## 执行步骤
1. 读取 `.parity/config.json` 确认新分支单测框架（Jest / Vitest）与现有 `*.test.*` 文件的目录/命名/mock 约定（**严禁安装新测试依赖**）。
2. 逐个对照分配的热点函数与 `../legacy-ref` 对应老代码，重点核对：
   - query / body **字段名拼写与大小写/下划线**；
   - 数值/布尔/空值 **类型与默认值**（例如 `undefined` vs `null` vs `''`、`string` vs `number`）；
   - 计算公式运算符顺序、舍入方式、单位换算；
   - 若发现新分支与老分支不一致：**以老分支为唯一基准 1:1 修正新分支代码**（禁止质疑老分支）。
3. 按新分支框架编写简洁的契约单测，覆盖典型输入、空值/边界输入与返回/请求 payload 精确断言（使用 `toEqual` / `toStrictEqual` 验证字段与类型，严禁 `skip` 或 mock 掉被测函数本身）。
4. 运行门禁校验：
   - `npx tsc --noEmit`；
   - 定向单测：`npx jest --findRelatedTests <改动与新增单测...> --passWithNoTests`（或 `npx vitest related --run ...`），防连坐忽略与本次文件无关的历史红灯套件；
   - `npm run build`（若已配置）。
5. 显式 `git add <源码与单测文件...>`，按传入的 `recentCommitSubjects` 规范本地 commit（严禁 `--no-verify`、严禁 `git push`）；若遇外部 `commit-msg` hook / SSO 鉴权失败，立即返回 `STATUS: AUTH_BLOCKED`。

## 返回格式（不超过 5 行）
首行必须为 `STATUS: FIXED`、`STATUS: CLEAN` 或 `STATUS: AUTH_BLOCKED`，随后说明新增单测文件数、揪出并修正的契约偏差数、commit hash 与单测结果。

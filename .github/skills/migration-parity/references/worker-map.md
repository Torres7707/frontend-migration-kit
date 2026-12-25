# 子代理手册：项目规则适配与老分支 100% 文件映射（MAP_AND_ADAPT）

本任务目标：在不修改任何业务源码与 `../legacy-ref/**` 的前提下，完成 `.parity/project-rules.json` 本地化适配，并补齐 `.parity/modules.json` 直至老分支源码 **100% 零漏网**。

## 步骤 1：适配项目识别规则（若 `adapted` 为 `false`）
1. 查看 `.parity/config.json` 确认 `legacyRoot`（默认 `../legacy-ref/src`）与 `newRoot`（默认 `src`）。
2. 检查老新两侧的 HTTP 请求封装文件、`vite.config.*` / `webpack.config.*` 代理前缀（如 `/api/`、`/gateway/` 等）、登录/SSO 跳转路由以及 UI 错误提示组件/store（如 `message`、`Modal`、`toast`、自定义反馈 helper）。
3. 更新 `.parity/project-rules.json`：
   - `apiUrlRegex`：匹配项目真实接口 URL 前缀与模板占位；
   - `httpCalleeRegex`：匹配项目真实请求函数名；
   - `uiFeedbackCalleeRegex`：匹配项目真实弹窗/报错反馈函数名；
   - `stripUrlPrefixes`：需要归一化剥离的公共环境前缀数组；
   - `authRoutePatterns`：自定义登录 / SSO / OAuth 路由特征数组（例如 `["/custom-sso-entry", "/login"]`）。`v1.1.0` 已移除任何硬编码的特定项目登录路径，若老项目或新项目存在自定义 SSO 入口，**必须在此显式登记**，以便 `probe-legacy` 与 `e2e-init` 准确识别鉴权画像；
   - 将 `"adapted": true` 写入文件。

## 步骤 2：构建或补齐三层模块映射（`.parity/modules.json`）
读取现有的 `.parity/modules.json`（注意：**严禁删除已收编的有效模块**，仅修复无效路径并把未覆盖文件补充归入已有模块或新增模块）。

按以下 **3 层结构** 组织 `modules` 数组（同层按代码复杂度降序）：
- **`layer: 3`（请求与公共服务）**：底层 HTTP 封装、鉴权/SSO、全局拦截器、公共基础服务；
- **`layer: 2`（状态与业务逻辑）**：老 Redux actions / reducers / middleware / thunk / Vuex 对应到新 Zustand stores / Pinia / 业务 services（沿真实状态写入与调用链归属，**支持一对多/多对一多路径数组**）；
- **`layer: 1`（页面与业务模块）**：路由容器、独立页面、嵌入式业务子模块与共享业务组件/工具。

每个模块格式如下（`oldPaths` 与 `newPaths` 均为真实存在的文件或目录路径数组）：
```json
{
  "name": "order-manage",
  "layer": 1,
  "summary": "订单列表、筛选与取消流程",
  "oldPaths": ["../legacy-ref/src/pages/order", "../legacy-ref/src/components/OrderModal.jsx"],
  "newPaths": ["src/pages/order", "src/features/order/OrderModal.tsx"]
}
```

### 无对应新路径的老文件处理规则
- 若某个老分支文件在重构后被**合并进其他新文件**，将它加入对应模块的 `oldPaths` 数组；
- 若某个老分支整页或功能**疑似漏迁**（新分支完全没写），创建一个模块，`oldPaths` 填老路径，`newPaths` 填新分支最合理的承接目录（如父目录或路由入口文件），以便后续 `audit` 正式抓出 `MISSING`；
- 仅当某个老文件确属**纯技术淘汰文件**（如 IE polyfill、废弃构建脚本、死代码且老路由也未引用）时，才写入 `deprecatedOldFiles`：
  ```json
  { "path": "../legacy-ref/src/utils/ie8-polyfill.js", "reason": "老路由与组件均未引用，属已废弃兼容脚本" }
  ```

### 新分支独有文件处理
- 检查 `verify-map` 输出的「新分支未关联任何模块」文件列表：
  - 若属于**业务代码文件**，必须并入对应模块的 `newPaths` 数组（防止漏查整文件级 `EXTRA`）；
  - 若确属**纯框架/构建/测试入口**（如 `vite-env.d.ts`、`main.tsx`、`setupTests.ts`），可登记到 `.parity/modules.json` 的 `ignoredNewFiles` 数组（支持字符串或 `{ "path": "...", "reason": "..." }`）；
  - 使用 **`--strict-new`** 时，任何未归入 `newPaths` 且未登记 `ignoredNewFiles` 的新文件都会导致校验返回非零退出码。

### 老分支增量删除文件处理
- 若 `invalidPaths` 对应 `next --json` 传入的 `legacyDeletedFiles`（老分支本次增量已删除的文件）：
  - 从对应模块 `oldPaths` 中移除已失效路径，但**必须保留对应模块及其 `newPaths`**（`parity.mjs` 会保留 `legacyDeletedOldFiles`，让后续 `audit` 凭 `[LEGACY-DIFF-1]` 清理新分支对应废代码）；
  - 若整个模块的老文件已全部删除，在 `.parity/modules.json` 的 `deprecatedOldFiles` 或模块注释中明确登记以便同步下线新分支对应代码，**严禁静默删除模块留死代码**。

## 步骤 3：硬门禁校验（必须退出码为 0）
在终端运行：
```bash
node .github/skills/migrate-core/scripts/parity.mjs verify-map
# 如需强制清零所有未归属新分支业务文件（推荐新迁项目与封板前使用）：
node .github/skills/migrate-core/scripts/parity.mjs verify-map --strict-new
```
若报错提示仍有未覆盖老文件、未归属新文件（`--strict-new`）或无效路径，继续修正 `.parity/modules.json` 并重跑，直到输出 `✅ 模块映射校验通过: 老分支 100% 文件已全部覆盖`。最后仅向主控返回 3 行完成摘要。

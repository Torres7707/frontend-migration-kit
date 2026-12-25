# 终检子代理手册：生成仓库外 Playwright P0 语义用例（preflight-e2e）

本任务目标：在不修改业务仓库源码和 `package.json`（也不修改 `../legacy-ref/**`）的前提下，核对完善项目鉴权画像 `.parity/e2e-auth-profile.json`，并为 `../parity-e2e/parity-e2e.spec.ts` 生成 **5~10 条覆盖核心第 1 层主流程的语义操作用例**。

## 执行步骤
1. 读取自动生成的 `.parity/e2e-auth-profile.json`、`.parity/modules.json`（第 1 层核心页面）、`.parity/project-rules.json`（API 前缀与自定义认证路由），以及项目真实的路由守卫、登录/SSO 拦截器、`vite.config.*` / `webpack.config.*`：
   - **自定义 SSO/登录路由配置**：`v1.1.0` 已移除硬编码的特定项目登录路径；若项目使用自定义 SSO/登录入口，请先在 `.parity/project-rules.json` 的 **`authRoutePatterns`** 数组显式登记（如 `["/custom-sso-entry", "/login"]`），再重跑 `parity.mjs e2e-init` 确保自动识别生效；
   - 核实并按需补充 `.parity/e2e-auth-profile.json` 中的 `mechanisms`、`authRoutes`、`customAuthRoutes`、`loginHosts`、`sessionStorageKeys`、`localStorageKeys`、`readySelector`（如登录后主框架必定出现的选择器 `'main, [role="main"]'`）与 `devProxyPrefixes`；
   - **安全红线**：严禁读取 `.env*` 明文密钥，严禁把任何密码、token 值或密钥写入文件。
2. 编辑 `../parity-e2e/parity-e2e.spec.ts`（注意：保留文件顶部环境变量、跨端口 `localStorage`/`sessionStorage` 同步、登录跳回检测 `PARITY_AUTH_EXPIRED`、`freezeDeterminism`、`captureSemanticSnapshot` 降级逻辑与 `runWithCapture` 辅助函数，**不要删掉现有辅助逻辑**）：
   - 替换示例 `test(...)` 为 5~10 条核心 P0 流程（如：列表首次加载与筛选、分页切换、详情弹窗/抽屉打开、表单校验提示、新增/编辑提交前拦截等）；
   - 每个 `caseName` 使用简短唯一英文 kebab-case（如 `order-list-filter`）；
   - `rootSelector` 优先选用新旧页面都存在的稳定语义容器（如 `'main'` 或 `'[role="main"]'` 或 `'body'`）；
   - 所有交互优先使用语义定位器：`getByRole` / `getByLabel` / `getByText` / `getByPlaceholder`，**严禁依赖 CSS class 或编译哈希选择器**；
   - 对于老新分支按钮文案/占位符确实存在已知差异处，在用例注释中明确标出，方便人工首跑时核对。
3. **无需手动拼 `PARITY_API_MATCH` / `PARITY_API_GLOB`**：后续 `parity.mjs e2e-run` 会自动根据 `.parity/project-rules.json` 和 `.parity/e2e-auth-profile.json` 派生 `PARITY_API_REGEX` 并自动完成安装、服务起停、登录态采集与 `record → verify`。
4. 若当前环境未安装 `@playwright/test`，只做语法核对，**严禁为了跑校验去修改业务仓库 `package.json` 或强行拉取浏览器二进制**。

## 返回格式（不超过 6 行）
列出：
- 确认的鉴权方式（`mechanisms`、`authRoutePatterns`、`readySelector` 与是否需要交互登录）
- 已写入 `../parity-e2e/parity-e2e.spec.ts` 的 P0 用例名与对应路由

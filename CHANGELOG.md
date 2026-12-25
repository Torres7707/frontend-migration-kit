# CHANGELOG

## [v1.1.0] - 2026-12-25 — 全链路安全加固、严格封板、AST 精准度提升与跨平台支持

基于多视角系统性审计，在不破坏 `.github/` 套件 100% 零第三方运行时依赖的前提下，完成全部 **P0（10 项）**、**P1（18 项）** 与 **P2（7 类）** 整改，并补齐开发态静态检查与自动化测试底座。

### P0 关键安全与正确性修复（10 项全部修复）
- **P0-1 敏感凭据脱敏与权限保护**：统一 HAR（含 URL 编码表单、嵌套 `multipart/form-data` 与损坏载荷 fail-closed）、报告与 snippet 脱敏，完善 `.gitignore` 与敏感文件 `0600` 权限保护。
- **P0-2 移除 `shell: true` 与收紧命令/地址边界**：彻底消除 `shell: true`，收紧 `.vscode/settings.migration.example.json` 锚定正则 `allowList`（拦截危险 git 标志、元字符与嵌套引号走私）并限制默认仅接受回环 URL。
- **P0-3 工具目录脏工作区豁免**：`.migrate/` 与 `.parity/` 统一纳入豁免范围，新增 `parity.mjs dirty-check` 子命令（干净退出 `0`、脏工作区 `2`、git 错误 `3`）。
- **P0-4 Codemod 安全校验**：强制校验 `codemodEligible === true && wave === 0`、新旧路径数量一致、目标唯一性、`src/` 越界与 symlink 逃逸防护。
- **P0-5 E2E 录制写请求防护与阶段隔离**：`record` 默认拦截非幂等写请求，并在鉴权/录制/回放阶段间执行会话隔离与安全重登。
- **P0-6 全局 DAG 跨波次提升与依赖门禁**：引入 Tarjan SCC 凝聚图与跨波次 `effectiveWave` 提升，`wave-next` 与 `start-migrate` 强制校验前置 `dependsOn` 必须达到 `VERIFIED`。
- **P0-7 技术栈探测依赖优先与多栈支持**：`stack-detect` 改为依赖声明优先并输出 `frameworks` 多栈列表，避免 Emotion/单个 Web Component 包装误判。
- **P0-8 `mark-verified` 严格封板链路**：硬性要求状态为 `FIXED`、存在新鲜 `recheck` 快照、具备当前 `HEAD` 且 `passedCount > 0` 的 `run-tests` 回执、以 `fp` 为主键对账、校验 `.parity/allowed-diffs.md`（模块归属与登记，`adopt` 收编路径同样强制校验，未登记的 `ALLOWED_DIFF` 不再写入永久免审账本并把模块降级为 `AUDITED`），且零疑点审计仍必经独立裁判 `recheck`。
- **P0-9 `REUSE_CANDIDATE` 契约校验**：仅基于标杆 `definedElementTags` 执行分段边界匹配，默认标为 `REUSE_CANDIDATE`（`contractVerified: false`），经契约核验后再升级为 `REUSE_EXEMPLAR_COMPONENT`。
- **P0-10 `CustomEvent` 与频次差对账**：`CustomEvent` 对账 key 纳入归一化 `detail`/`bubbles`/`composed`，`diffByKey` 按调用频次输出 `countDiff` 差异。

### P1 核心工程能力与跨平台加固（18 项全部修复）
- **P1-1 双源信号入蓝图与三栈契约映射**：`legacy-prober` 提取 `legacyHead` 与模块级 `moduleSignals` 并透传至蓝图与 `wave-next`，支持 Vue/React/Open-WC 组件契约字段对比。
- **P1-2 阻塞与熔断流转**：新增 `block-module`、`bootstrap-fail` 连续失败熔断，且 `wave-next` 自动跳过 `RETRY_LATER` 模块。
- **P1-3 `syncParityBridge` 安全桥接**：保留用户既有 `.parity/config.json` 配置与水位线 `lastLegacyHead`，默认生成 `adapted: false` 的 `.parity/project-rules.json` 且不写入幽灵 `newPaths`。
- **P1-4 TS AST CJS→ESM 转换**：`codemod.mjs` 基于 TypeScript AST 安全转换静态 `require`/`module.exports`/`exports`，保留字符串字面量并将动态/混合/保留字/`__dirname`/`__filename`/`require.resolve` 交回 AI 迁移。
- **P1-5 Vue SFC 解析与预检升级**：精确解析顶层块并忽略 `<script>` 内伪 `<template>`，支持 Pinia `defineStore` 热点、完整 `watch` 回调体扫描及 AST 级 Vue 2 废弃 API 检测。
- **P1-6 Open-WC AST 深度覆盖**：支持嵌套 `html\`...\`` 模板、`ClassExpression`、装饰器/静态属性、精准 Light DOM 校验、`updated()` 守卫判定与成对资源清理计数。
- **P1-7 单测探测与解析增强**：支持 `PARITY_TS_PATH` 与 `@web/test-runner`，移除 Vitest/Jest 模板中的 `--passWithNoTests`，支持 Jest/Vitest/WTR/Node/Mocha 回执解析。
- **P1-8 `requireGit` 错误上抛**：非仓库或 git 执行失败统一抛出 `exitCode: 3`，避免静默吞错。
- **P1-9 `quarantine` / `restore-patch` 边界与原子化**：严格限定模块文件边界（含重命名与同目录测试）以保护无关文件，恢复补丁前拒绝覆盖已修改的未跟踪文件（除非 `--force`）。
- **P1-10 `e2e-init` 仓库外边界与覆写保护**：默认要求外部目录并始终拒绝 `--dir .`，存在业务 `package.json` 时即使传 `--force` 也拒绝覆写（须具备 `$parityE2e: true` 或 `parity-e2e-runner` 标识），并补齐 symlink 父目录越界拦截。
- **P1-11 `e2e-auth-profile.json` 深合并**：重跑探测时深合并并保留人工编辑的未知键、嵌套对象与非字符串项，支持 `--refresh-auth-profile` 显式刷新。
- **P1-12 运行时鉴权探测与双端隔离**：支持硬超时、全程 401/403 响应监听与新旧双端独立登录态存储（`auth-old.json` / `auth-new.json` 等）。
- **P1-13 确定性 E2E 匹配与归一化**：统一 `ApiMatcher`、冻结 `crypto.randomUUID()` 与 `Date` 等动态源、归一化动态字段并移除不稳定的 `networkidle` 等待。
- **P1-14 E2E 退出码、Golden 新鲜度与修复手册**：规范退出码 `0/2/3/4/5`，强制校验 golden `schemaVersion: 2` 及 `legacyHead` 新鲜度，新增 `preflight-e2e-fix.md` 排障指引。
- **P1-15 `run-e2e.mjs` 跨平台改造**：消除 POSIX 专属语法与单引号命令拼接，Windows `.cmd`/`.bat` 走受控转义与 `taskkill /T /F` 进程树清理。
- **P1-16 `.migrate/` 忽略策略与 README 拆分**：统一生成 `.migrate/.gitignore` 与 `.parity/.gitignore`，拆分并对齐 README 初始化指引。
- **P1-17 开源中性化与可配置鉴权路由**：清除特定组织/内部工具字样，将企业 SSO / OIDC / IdP 入口改为可配置 `authRoutePatterns` 并减少误报；私有字样不再以禁用词表形式留在仓库内，改由维护者本地词表（`.neutrality-terms.local.json` / `FMK_NEUTRALITY_TERMS`）提供，并新增「套件脚本不得硬编码项目专属鉴权路由」的通用结构守卫。
- **P1-18 多宿主独立裁判隔离协议**：在文档与流程规范中明确禁止同会话自审兜底，统一独立交叉复审隔离约束。

### P2 体验一致性与边界完善（7 类全部处理）
- **P2-1 `.mjs` 统一白名单**：`SOURCE_EXT_RE` 与文件遍历统一覆盖 `.mjs` 与 `.vue`。
- **P2-2 解析与去重精细化**：支持 JSONC `tsconfig.json`、AST 导入提取、symlink 循环保护、2-pass `.vue` URL 常量表、API `url+call` 去重、React 回调与 Vuex `StoreDispatch` 分类。
- **P2-3 原子写盘与只读保护**：`writeJson` 采用临时文件原子替换，严格拦截未知参数，`status` 默认只读（`--apply` 才落盘），`next --dry-run` 零副作用，启用 `core.quotepath=false`，重规划保留 `orphanedModules`。
- **P2-4 真实包名映射与样式契约**：蓝图输出真实 npm 包名（如 `@reduxjs/toolkit`、`@vaadin/router`、`@web/test-runner`、`dayjs`），`stack-detect` 识别 `shadow-dom-lit-css`。
- **P2-5 文档与脚本口径对齐**：全面对齐 `preflight`、退出码、技术栈覆盖、`dirty-check`、`allowed-diffs.md` 重检与 `reopen` 超 2 次转永久 `BLOCKED` 规则。
- **P2-6 断点续跑与复审闭环**：完善上下文断点恢复与 preflight 修复后重审路径。
- **P2-7 健壮性与脱敏细节**：完善 `try/finally` 资源清理、4xx/5xx 判未就绪、显式 `--reuse-running` 复用开关、Playwright 安装附加 `--ignore-scripts --no-audit --no-fund`、open `shadowRoot` 降级快照与 snippet 脱敏。

### 开发态验证底座
- 新增零运行时依赖的根目录 `package.json`（`v1.1.0`，`dependencies: {}`、`devDependencies: typescript`）。
- 新增 `scripts/lint-repo.mjs`（全量 `.mjs` 语法检查、`.json`/JSONC 校验、开源中性化扫描、`.env*` 泄漏拦截、本机路径拦截）与 `scripts/typecheck-repo.mjs`（`parity-e2e.spec.ts` 类型校验与全量 `.mjs` AST 解析校验）。
- 新增 `tests/` 自动化测试套件（覆盖安全基线、对账内核、双源迁移管道、E2E 跨平台、AST 与文档对齐、开源中性化及全流程端到端集成测试）；`.github/` 套件本身保持 **100% 零第三方运行时依赖**。
- 新增 `tests/helpers/neutrality.mjs`：本地中性化词表加载与「无硬编码项目专属鉴权路由」通用守卫，供 `lint` 与测试共用。

### 已知未实证盲区（4 项）
1. 真实大型业务仓库全流程端到端迁移演练待实机验证；
2. 真实企业 SSO 与复杂多步鉴权接口实盘交互待实机验证；
3. Windows 真机及非 VS Code 宿主环境待实机验证；
4. 复杂私有组件基类与混合技术栈仓库的实盘采样待补测。

## [v1.0.0] - 2026-12-25 — 双源驱动前端升级重构全生命周期套件首发

从 `copilot-migration-parity`（`v2.5.1`）演进扩展为独立开源仓库 `frontend-migration-kit`，保留原仓库继续服务存量对账项目，并在本仓库构建覆盖 **React / Vue / Open Web Components**（重点支持 **`Vue → Open-WC`** 与 **`React → Open-WC`**）的零依赖模块化套件。

### 新增能力
1. **模块化零依赖引擎（`.github/skills/migrate-core/scripts/lib/`）**：
   - `fs-git.mjs`：跨平台工具、`.vue`/`.js`/`.jsx`/`.ts`/`.tsx` 统一文件遍历、TS 按需解析与提交规范探测；
   - `vue-sfc.mjs`：零依赖 `.vue` SFC `<script>`/`<template>`/`<style>` 拆块器、Vuex 状态动作提取与 4 条 Vue 3 运行时体检规则；
   - `openwc-ast.mjs`：Open-WC / Lit `html\`...\`` 模板条件提取、`CustomEvent` 副作用识别、定制基类/标签前缀探测与 5 条 Open-WC/Lit 运行时体检规则；
   - `stack-detect.mjs`：自动识别 React / Vue / Open-WC / Vanilla、状态/路由/样式、`@web/test-runner` / Vitest / Jest 及可继承 AI 资产；
   - `dep-graph.mjs`：静态 `import/require` 依赖 DAG 构建、Tarjan 循环依赖检测、公共复用组件识别与 `Wave 0 → 4` 可编译拓扑排序；
   - `exemplar-prober.mjs` / `legacy-prober.mjs` / `blueprint.mjs` / `codemod.mjs`：双源只读探测（支持主标杆 + 补充范本、严格跳过 `.env*`）、迁移蓝图合同生成与纯逻辑模块 CJS→ESM 确定性搬运。
2. **新增 4 个前置与迁移 Skill（配齐斜杠入口与适配手册）**：
   - `/migrate-probe-exemplar`：学习标杆新项目的定制基类、私有标签前缀、单测与现有 Skills，挑选 Golden Few-Shot 写法样板；
   - `/migrate-probe-legacy`：探测待迁移老项目业务规模、DAG 波次、循环依赖与鉴权信号；
   - `/migrate-plan`：双源比对输出依赖替换表、高风险老包拍板清单与公共组件复用映射；
   - `/migrate-execute`：搭最小全绿新底座并按 `Wave 0 → 4` 逐模块迁移，自动桥接 `parity.mjs` 执行独立交叉复审封板。
3. **打包并升级 3 个存量验证 Skill（统一至 `migrate-core/scripts/parity.mjs`）**：
   - `/parity-auto`：新增 `.vue` SFC、Vuex、Open-WC `html\`...\`` 与 `CustomEvent` 双向 AST 对账，支持 `@web/test-runner`；
   - `/parity-unblock`：保留实时去重清障、断点恢复、定向单测防连坐与中途鉴权熔断；
   - `/parity-preflight`：升级支持 `--stack react|vue|openwc|all` 多栈运行时体检 + 仓库外 Playwright 一键 `e2e-run`（含鉴权画像探测与跨端口 `localStorage`/`sessionStorage` 同步）。

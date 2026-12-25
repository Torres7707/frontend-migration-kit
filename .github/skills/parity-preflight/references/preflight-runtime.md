# 终检子代理手册：多栈运行时反模式排查修复（React / Vue 3 / Open-WC）

本任务目标：核查并修复 `.parity/preflight-report.md` 分配给你的 `HIGH` / `MEDIUM` 运行时隐患。严格以 `../legacy-ref` 为业务行为基准，只修确认真实的风险，不盲目重构无关代码。

## A. React 14→18 / Zustand 规则
1. **`ZUSTAND_UNSHALLOW_OBJECT_SELECTOR`（HIGH）**：改为 `useShallow` 或拆为原子 selector，避免无限重渲染。
2. **`EFFECT_UNSTABLE_OR_MISSING_DEPS`（HIGH）**：补齐真实依赖数组、稳定内联引用，核对 `exhaustive-deps` 屏蔽点。
3. **`EFFECT_ASYNC_STALE_CLOSURE_OR_NO_CLEANUP`（HIGH）**：补 `cancelled` 标记或 `AbortController` 与 cleanup 清理函数。
4. **`EFFECT_STRICTMODE_NON_IDEMPOTENT`（MEDIUM）**：写请求/弹窗副作用确认幂等或加 `useRef` 守卫。
5. **`DIRECT_STATE_MUTATION_IN_HANDLER`（MEDIUM）**：禁止原地 `push/splice/sort`，改为不可变拷贝。

## B. Vue 2→3 规则
1. **`VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY`（HIGH）**：改为 `storeToRefs()` / `toRefs()` 防止丢失响应性（仅直接解构且只作调用的 Pinia action 安全）。
2. **`VUE_WATCH_ASYNC_NO_CLEANUP`（HIGH）**：补 `onCleanup` / `onWatcherCleanup` / `AbortController` 或取消标记。
3. **`VUE_REACTIVE_REASSIGN`（MEDIUM）**：改用 `ref()` 或 `Object.assign()`，禁止对 `reactive()` 整对象重赋值。
4. **`VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL`（MEDIUM）**：将 `beforeDestroy`/`destroyed`/`$listeners`/`$children`/`.sync` 迁移至 Vue 3 API。

## C. Open Web Components / Lit 规则
1. **`OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE`（HIGH）**：在 `updated()` 写响应式属性前包裹 `if (changedProperties.has('...'))`。
2. **`OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP`（HIGH）**：在 `disconnectedCallback()` 按资源/事件名成对清理 `addEventListener`/`setInterval`/`subscribe`。
3. **`OPENWC_MUTATE_REACTIVE_PROP_WITHOUT_UPDATE`（MEDIUM）**：返回新数组引用或显式调用 `this.requestUpdate()`。
4. **`OPENWC_CUSTOMEVENT_NOT_COMPOSED`（MEDIUM）**：Shadow DOM 内 `CustomEvent` 补齐 `{ bubbles: true, composed: true }`（注意 `createRenderRoot() { return this.foo; }` 不是 Light DOM）。
5. **`OPENWC_UNSCOPED_DOCUMENT_QUERY`（MEDIUM）**：改为 `this.renderRoot.querySelector(...)` / `@query(...)`。

## 行为变更核查
- 若修复可能改变模块外部可观察行为（如条件分支、事件 `bubbles`/`composed`/`detail`、请求时机、返回值或弹窗提示），**必须先核查 `.parity/allowed-diffs.md`（无合法 `diffId` 不得偏离老分支行为）**，并在提交后通知总控对该模块触发定向 **`node .github/skills/migrate-core/scripts/parity.mjs recheck <模块名>`**（由独立裁判会话复核）。

## 门禁与提交规范
1. 读取 `.parity/config.json`，运行 **`config.typecheckCmd`**（如有 TS，如 `npx tsc --noEmit`，退出码为 0）；
2. **定向关联单测（严禁裸跑全库无关测试，严禁空跑参数，实际通过测试数必须 > 0）**：
   优先调用 `node .github/skills/migrate-core/scripts/parity.mjs run-tests <模块名> --cmd '<定向单测命令>'`（**必须显式传测试命令**，脚本不会自动读取 `.parity/config.json` 的 `unitTest.runCmd`；也可写成 `run-tests <模块名> -- <argv...>` 直接透传 argv）；对应底层命令：
   - Open-WC：`npx web-test-runner <改动相关测试文件...>`
   - Jest：`npx jest --findRelatedTests <改动文件...>`
   - Vitest：`npx vitest related --run <改动文件...>`
   - **防连坐铁律**：与本次改动无关的历史红灯套件不阻断提交，仅在回报备注文件名即可；
3. 若项目配置了 `buildCmd`，跑 `config.buildCmd`（如 `npm run build`）通过；
4. 若有实质改动：显式 `git add <源码与单测文件...>`（严禁 `git add .`），按传入的 `recentCommitSubjects` 仓库提交规范做本地 commit（严禁 `--no-verify`、严禁 `git push`）；
   - 若外部 `commit-msg` hook / SSO / OIDC / IdP 鉴权失败，保留说明并立即返回 `STATUS: AUTH_BLOCKED`；
   - 若核查后全部确认为误报/已安全处理，不做空提交，返回 `STATUS: CLEAN`。

## 返回格式（不超过 5 行）
首行必须为以下之一：
- `STATUS: FIXED`
- `STATUS: CLEAN`
- `STATUS: AUTH_BLOCKED`
后续简述 commit hash（如有）、修复条数、实际通过单测数、是否需触发定向 `parity.mjs recheck <模块名>` 与备注。

## 提交前清单守卫（强制）
- 每次显式 `git add` 之后、`git commit` 之前，**必须**运行：
  ```bash
  node .github/skills/migrate-core/scripts/migrate.mjs guard-commit
  ```
- 内部名称清单文件（`.neutrality-terms.local.json`、`neutrality-terms.json`、`neutrality-terms.state.json`）**绝不入暂存区**；一旦守卫报错，立即 `git reset HEAD -- <清单文件>` 从暂存区移除，并**立即停止本次提交**。
- 清单内容只允许留在本机终端与仓库之外的本机目录，严禁写进任何提交、报告、日志或 `--json` 输出。

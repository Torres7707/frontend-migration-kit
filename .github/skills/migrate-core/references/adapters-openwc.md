# Open Web Components / 定制框架目标规范手册

本仓库**零硬编码任何私有定制基类、标签前缀或私服封装**。所有定制细节必须严格从 `.migrate/exemplar-profile.json` 与 `.migrate/exemplar-playbook.md`（标杆新项目探测结果）读取并遵守：

## 核心约定
1. **基类与标签前缀**：
   - 检查 `stack.customBaseClasses`（优先继承标杆项目正在使用的定制基类，而非裸 `LitElement`）；
   - 新注册的自定义元素标签必须遵循 `stack.customElementTagPrefix`（如标杆使用 `app-*` / `ui-*`）；
   - 继承标杆 AI 资产时请读取 `stack.existingAiAssets`，写法样板请读取 `goldenSnippets` 与 `extraSnippets`。
2. **公共组件复用与契约核验**：
   - `migration-blueprint.json` 的 `componentReuseMap` 中标记为 `REUSE_CANDIDATE` 的候选组件，**必须先逐项核验 `props`、`events`、`slots`（含 `scoped-slot`）契约等价性**；
   - 仅当 `contractVerified === true`（状态升级为 `REUSE_EXEMPLAR_COMPONENT`）时才强制复用，否则保留为波次自迁实现（避免接口不兼容强行套壳）。
3. **跨栈概念映射边界**：
   - **`props` / `emit` / `v-model`**：使用 `@property` / `static properties` + `CustomEvent`（含稳定 `detail` 结构）+ `.value` / `@input` 双向同步；
   - **`provide`/`inject` 与 `React.Context`**：对齐 `@lit/context` 或标杆基类注入；
   - **`scoped-slot`**：原生 `<slot>` 不自带参数回传，带参插槽改用 render callback 属性（如 `.renderRow=${(row) => html\`...\`}`）；
   - **路由守卫**：与 Vue/React 的 `beforeEach` / `beforeEnter` / `beforeRouteLeave` 对齐，保留鉴权重定向与离开确认。
4. **Shadow DOM 样式与主题契约**：
   - 宿主样式使用 `:host` / `:host(...)`，外部主题穿透使用 CSS Custom Properties（设计 token）与 `::part(...)`，插槽直系节点样式使用 `::slotted(...)`；
   - 老项目全局样式与 `:deep()` 覆写选择器无法穿透 Shadow DOM，严禁假设全局类名生效。
5. **事件与 Shadow DOM 安全边界**：
   - 跨 Shadow DOM 派发 `CustomEvent` 一律携带 `{ detail, bubbles: true, composed: true }`（Light DOM `createRenderRoot() { return this; }` 例外，`return this.foo;` 不是 Light DOM）；
   - 组件内查询 DOM 严禁使用 `document.querySelector` / `document.getElementById`，一律使用 `this.renderRoot.querySelector(...)` 或 `@query(...)`。
6. **生命周期与响应式安全**：
   - `updated(changedProperties)` 写响应式属性前必须判断 `if (changedProperties.has('...'))`；
   - `connectedCallback()` 注册的所有 `addEventListener` / `setInterval` / `subscribe` 必须在 `disconnectedCallback()` 按资源与事件名**逐项成对销毁**；
   - `@property` / `@state` 数组或对象更新须返回新引用（或显式调用 `this.requestUpdate()`）。
7. **单测框架（`@web/test-runner` + `@open-wc/testing`）**：
   - 照标杆 `goldenSnippets.unitTest`（及 `extraSnippets`）样板使用 `fixture(html\`<...></...>\`)`、`elementUpdated(el)`、`expect`；
   - 单模块定向执行：`npx web-test-runner <testFiles...>`（防连坐，严禁无过滤跑全库无关红灯测试，并确保实际通过测试数 > 0）。

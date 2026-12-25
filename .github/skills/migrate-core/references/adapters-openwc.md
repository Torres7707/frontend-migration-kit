# Open Web Components / 定制框架目标规范手册

本仓库**零硬编码任何公司内部基类、标签前缀或私服封装**。所有定制细节必须严格从 `.migrate/exemplar-profile.json` 与 `.migrate/exemplar-playbook.md`（标杆新项目探测结果）读取并遵守：

## 核心约定
1. **基类与标签前缀**：
   - 检查 `stack.customBaseClasses`（优先继承标杆项目正在使用的定制基类，而非裸 `LitElement`）；
   - 新注册的自定义元素标签必须遵循 `stack.customElementTagPrefix`（如标杆使用 `app-*` / `ui-*`）。
2. **公共组件复用**：
   - 优先使用 `migration-blueprint.json` 的 `componentReuseMap` 中已匹配的标杆/平台自定义组件标签，禁止重复手写等价基础组件。
3. **事件与 Shadow DOM 安全边界**：
   - 跨 Shadow DOM 派发 `CustomEvent` 一律携带 `{ detail, bubbles: true, composed: true }`（Light DOM `createRenderRoot() { return this; }` 例外）；
   - 组件内查询 DOM 严禁使用 `document.querySelector` / `document.getElementById`，一律使用 `this.renderRoot.querySelector(...)` 或 `@query(...)`。
4. **生命周期与响应式安全**：
   - `updated(changedProperties)` 写属性前必须判断 `if (changedProperties.has('...'))`；
   - `connectedCallback()` 注册的所有监听/定时器/`subscribe` 必须在 `disconnectedCallback()` 成对销毁；
   - `@property` / `@state` 数组或对象更新须返回新引用（或显式调用 `this.requestUpdate()`）。
5. **单测框架（`@web/test-runner` + `@open-wc/testing`）**：
   - 照标杆 `goldenSnippets.unitTest` 样板使用 `fixture(html\`<...></...>\`)`、`elementUpdated(el)`、`expect`；
   - 单模块定向执行：`npx web-test-runner <testFiles...>`（防连坐，严禁无过滤跑全库无关红灯测试）。

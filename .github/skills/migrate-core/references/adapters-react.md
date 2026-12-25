# React 适配器参考手册（React 14/16 → Open-WC / React 18+）

## A. React → Open Web Components（Lit / 定制基类）映射要点
| React 概念 | Open-WC / 标杆定制框架对应写法 | 迁移易错点 |
| --- | --- | --- |
| `props` | `@property(...)` / `static properties` / `static get properties()` | 对象/数组属性须替换引用或调用 `requestUpdate()` |
| `this.state` / `useState` | `@state()` 内部响应式字段 | 禁止原地 `push/splice` 后不换引用 |
| 受控输入 / 双向值绑定（类比 Vue `v-model`） | `.value=${this.val}` + `@input` / `@change`（或同步 `CustomEvent` 回传新值） | 保持受控/非受控语义、格式化与修饰时机一致 |
| `onChange` / 回调 prop（类比 Vue `emit`） | `this.dispatchEvent(new CustomEvent('...', { detail, bubbles: true, composed: true }))` | 漏写 `composed: true` 会被 Shadow DOM 阻断；保持 `detail` 字段结构一致 |
| `children` / render props（类比 Vue `scoped-slot`） | `<slot>` / 具名 `<slot name="...">`；带参 render prop 改用 `.renderItem=${(item) => html\`...\`}` 回调属性 | 不要在原生 `<slot>` 迁移中丢失父级消费子级数据的 `scoped-slot` 语义 |
| `React.Context` / `Provider` / `useContext`（类比 Vue `provide`/`inject`） | `@lit/context`（`createContext` / `@provide` / `@consume`）或标杆基类注入 | 保持默认值、嵌套 Provider 覆盖与更新订阅一致 |
| 路由守卫（类比 Vue `beforeEach` / `beforeEnter` / `beforeRouteLeave`） | 标杆路由拦截 / `onBeforeEnter` / `onBeforeLeave` | 逐条还原鉴权跳转、参数校验与未保存离开提示 |
| `componentDidMount` / `useEffect([])` | `connectedCallback()`（或 `firstUpdated()` 操作 DOM） | 必须先 `super.connectedCallback()`，并在 `disconnectedCallback()` 成对清理监听/定时器/订阅 |
| `componentDidUpdate` / `useEffect([dep])` | `updated(changedProperties)` | 必须包裹 `if (changedProperties.has('...'))`，严禁无条件写状态造成死循环 |
| JSX `cond && <El />` / 三元 | `html\`...\`` 中 `${cond ? html\`...\` : nothing}` 或 `when()` | 布尔属性需加 `?` 前缀（如 `?disabled=${cond}`），属性绑定 `.prop=${val}` |
| `connect(mapState, mapDispatch)` | 严格照 `.migrate/exemplar-profile.json` 标杆状态封装（Context / Store / 基类方法） | 不要漏迁老组件隐式 `this.props.<action>()` 调用 |
| 全局 CSS / CSS Modules / 覆写子选择器（类比 Vue `:deep()`） | Shadow DOM `static styles = css\`...\`` + `:host` / `:host(...)` / `::part(...)` / `::slotted(...)` + CSS Custom Properties（主题 token） | 老全局 CSS 与深层后代选择器不会穿透 Shadow DOM，须改用 `:host`、`::part()`、`::slotted()` 或 CSS 变量契约 |

## B. React 14/16 → React 18+（同栈升级）要点
- Class 生命周期改 `useEffect` 时必须检查异步竞态清理、依赖稳定性与 StrictMode 开发态双执行幂等性；
- Zustand 选择器返回对象/数组必须包裹 `useShallow` 或拆为原子选择器；
- 禁止原地修改 React state 数组/对象引用；
- `React.Context` 拆分高频与低频状态，避免大面积重渲染；路由守卫（对应 Vue `beforeEach` / `beforeEnter` / `beforeRouteLeave`）核对 `Navigate` / `loader` / `useBlocker` 行为等价。

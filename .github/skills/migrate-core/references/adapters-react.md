# React 适配器参考手册（React 14/16 → Open-WC / React 18+）

## A. React → Open Web Components（Lit / 定制基类）映射要点
| React 概念 | Open-WC / 标杆定制框架对应写法 | 迁移易错点 |
| --- | --- | --- |
| `props` | `@property(...)` 或 `static properties` | 对象/数组属性须替换引用或调用 `requestUpdate()` |
| `this.state` / `useState` | `@state()` 内部响应式字段 | 禁止原地 `push/splice` 后不换引用 |
| `onChange` / 回调 prop | `this.dispatchEvent(new CustomEvent('...', { detail, bubbles: true, composed: true }))` | 漏写 `composed: true` 会被 Shadow DOM 阻断 |
| `componentDidMount` / `useEffect([])` | `connectedCallback()`（或 `firstUpdated()` 操作 DOM） | 必须先 `super.connectedCallback()`，并在 `disconnectedCallback()` 清理监听/定时器 |
| `componentDidUpdate` / `useEffect([dep])` | `updated(changedProperties)` | 必须包裹 `if (changedProperties.has('...'))`，严禁无条件写状态造成死循环 |
| JSX `cond && <El />` / 三元 | `html\`...\`` 中 `${cond ? html\`...\` : nothing}` 或 `when()` | 布尔属性需加 `?` 前缀（如 `?disabled=${cond}`），属性绑定 `.prop=${val}` |
| `connect(mapState, mapDispatch)` | 严格照 `.migrate/exemplar-profile.json` 标杆状态封装（Context / Store / 基类方法） | 不要漏迁老组件隐式 `this.props.<action>()` 调用 |
| 全局 CSS / CSS Modules | Shadow DOM `static styles = css\`...\`` 或 CSS Custom Properties | 老全局样式不会穿透 Shadow DOM，公共样式变量须按标杆主题 token 对齐 |

## B. React 14/16 → React 18+（同栈升级）要点
- Class 生命周期改 `useEffect` 时必须检查异步竞态清理、依赖稳定性与 StrictMode 开发态双执行幂等性；
- Zustand 选择器返回对象/数组必须包裹 `useShallow` 或拆为原子选择器；
- 禁止原地修改 React state 数组/对象引用。

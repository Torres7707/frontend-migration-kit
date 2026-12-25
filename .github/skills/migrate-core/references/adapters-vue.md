# Vue 适配器参考手册（Vue 2/3 → Open-WC / Vue 3）

## A. Vue SFC → Open Web Components（Lit / 定制基类）映射要点
| Vue SFC 概念 | Open-WC / 标杆定制框架对应写法 | 迁移易错点 |
| --- | --- | --- |
| `<template>` `v-if` / `v-else-if` | `${cond ? html\`...\` : nothing}` / `when()` | 保持与原模板分支顺序与边界条件 1:1 等价 |
| `v-show="cond"` | `?hidden=${!cond}` 或 `style="display:${cond ? '' : 'none'}"` | 与 `v-if` 不同，`v-show` 节点仍保留在 DOM 中且保持内部状态 |
| `v-for="item in list"` | `list.map(...)` 或 `repeat(list, keyFn, tplFn)` | 有状态表单项必须提供稳定 key 避免复用串值 |
| `props` | `@property(...)` / `static properties` / `static get properties()` | 对象/数组属性须替换引用或调用 `requestUpdate()` |
| `:prop="val"` / `v-model` / `v-model:foo.mod` | `.prop=${val}` + `@input` / `@change` / `@update:foo` 双向同步 | 区分 HTML attribute 与 JS property（`.` 前缀传对象），修饰符（`.trim`/`.number`/`.lazy`）须 1:1 保留 |
| `@click="fn"` / `$emit('e', payload)` / `emit('e', payload)` | `@click=${this.fn}` / `dispatchEvent(new CustomEvent('e', { detail: payload, bubbles: true, composed: true }))` | Shadow DOM 跨层事件必须带 `bubbles: true, composed: true`，保持 `detail` 字段结构一致 |
| `<slot name="x">` / `scoped-slot`（`<slot :item="item">`） | `<slot name="x"></slot>`；作用域插槽改用 render callback 属性（如 `.renderItem=${(item) => html\`...\`}`）或约定事件 | 原生 `<slot>` 不自带数据回传能力，切勿丢失 `scoped-slot` 的参数契约 |
| `provide` / `inject`（跨层上下文） | 标杆 `React.Context` 对应模式或 `@lit/context`（`createContext` / `@provide` / `@consume`） | 保持默认值、响应更新时机与作用域边界一致 |
| 路由守卫（`beforeEach` / `beforeEnter` / `beforeRouteLeave`） | 标杆路由拦截器 / `onBeforeEnter` / `onBeforeLeave`（如 Vaadin Router / Lit Router） | 逐条还原鉴权重定向、未保存离开确认与中断导航逻辑 |
| `data` / `ref` / `computed` | `@state()` / getter 计算属性 | 数组/对象更新须使用不可变拷贝触发重渲染 |
| `watch` / `mounted` / `beforeDestroy` | `updated(changed)` / `connectedCallback` / `disconnectedCallback` | `updated` 内必须检查 `changed.has(...)`；定时器/监听必须在 `disconnectedCallback` 成对清理 |
| Vuex `$store.dispatch/commit` / `mapActions` | 严格遵循标杆项目的状态/服务层封装（AST 归类为 `StoreDispatch`） | 逐条核对 action 的联动副作用与 API 入参 |
| `<style scoped>` / `:deep(...)` | `static styles = css\`...\`` + `:host` / `:host(...)` / `::part(...)` / `::slotted(...)` + CSS Custom Properties（设计 token） | Shadow DOM 会隔离全局样式与 `:deep()`；宿主样式用 `:host`，插槽直系节点用 `::slotted()`，外部定制入口用 `::part()` 与 CSS 变量 |

## B. Vue 2 → Vue 3（同栈升级）要点
- 废弃 API 清理：`beforeDestroy` → `beforeUnmount`、`destroyed` → `unmounted`、`.sync` → `v-model:<prop>`、移除 `$listeners` / `$children`；
- Pinia / `defineProps` / `withDefaults(defineProps<...>(), ...)` 解构必须用 `storeToRefs()` / `toRefs()`，防止丢失响应性（仅直接解构并只作函数调用的 Pinia action 安全）；
- `reactive()` 变量严禁整对象重新赋值；`watch` / `watchEffect` 异步请求必须补 `onCleanup` / `onWatcherCleanup` / `AbortController` 或取消标记；
- `scoped-slot`（`slot-scope`）统一迁移为 `v-slot` / `#slotName="props"`；路由守卫 `beforeEach` / `beforeEnter` / `beforeRouteLeave` 检查返回值规范（替代旧 `next()` 误用）；`:deep()` 统一替换 `>>>` / `/deep/` / `::v-deep`。

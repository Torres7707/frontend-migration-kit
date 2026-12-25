# Vue 适配器参考手册（Vue 2/3 → Open-WC / Vue 3）

## A. Vue SFC → Open Web Components（Lit / 定制基类）映射要点
| Vue SFC 概念 | Open-WC / 标杆定制框架对应写法 | 迁移易错点 |
| --- | --- | --- |
| `<template>` `v-if` / `v-else-if` | `${cond ? html\`...\` : nothing}` / `when()` | 保持与原模板分支顺序与边界条件 1:1 等价 |
| `v-show="cond"` | `?hidden=${!cond}` 或 `style="display:${cond ? '' : 'none'}"` | 与 `v-if` 不同，`v-show` 节点仍保留在 DOM 中且保持内部状态 |
| `v-for="item in list"` | `list.map(...)` 或 `repeat(list, keyFn, tplFn)` | 有状态表单项必须提供稳定 key 避免复用串值 |
| `:prop="val"` / `v-model` | `.prop=${val}` + `@input` / `@change` 双向同步 | 字符串属性与 JS 对象属性须区分（`.` 前缀传属性对象） |
| `@click="fn"` / `$emit('e', payload)` | `@click=${this.fn}` / `dispatchEvent(new CustomEvent('e', { detail: payload, bubbles: true, composed: true }))` | Shadow DOM 跨层事件必须带 `bubbles: true, composed: true` |
| `<slot name="x">` | `<slot name="x"></slot>` | 保持具名插槽名与默认回退内容一致 |
| `data` / `ref` / `computed` | `@state()` / getter 计算属性 | 数组/对象更新须使用不可变拷贝触发重渲染 |
| `watch` / `mounted` / `beforeDestroy` | `updated(changed)` / `connectedCallback` / `disconnectedCallback` | `updated` 内必须检查 `changed.has(...)`；定时器/监听必须在 `disconnectedCallback` 清理 |
| Vuex `$store.dispatch/commit` / `mapActions` | 严格遵循标杆项目的状态/服务层封装 | 逐条核对 action 的联动副作用与 API 入参 |
| `<style scoped>` | `static styles = css\`...\`` | 迁出全局主题变量与老 UI 库覆写选择器 |

## B. Vue 2 → Vue 3（同栈升级）要点
- 废弃 API 清理：`beforeDestroy` → `beforeUnmount`、`destroyed` → `unmounted`、`.sync` → `v-model:<prop>`、移除 `$listeners` / `$children`；
- Pinia / `defineProps` 解构必须用 `storeToRefs()` / `toRefs()`，防止丢失响应性；
- `reactive()` 变量严禁整对象重新赋值；`watch` 异步请求必须补 `onCleanup` / `AbortController`。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveTypeScript } from './helpers/test-env.mjs';
import { buildNeutralityRules } from './helpers/neutrality.mjs';
import {
  parseVueSfc,
  extractVuexEffects,
  extractVueEmitEffects,
  scanVuePreflight
} from '../.github/skills/migrate-core/scripts/lib/vue-sfc.mjs';
import {
  extractOpenWcMetadata,
  extractOpenWcEffects,
  scanOpenWcPreflight
} from '../.github/skills/migrate-core/scripts/lib/openwc-ast.mjs';

const ts = resolveTypeScript();

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function collectMarkdownFiles(relDir) {
  const absDir = path.join(REPO_ROOT, relDir);
  const out = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) out.push(...collectMarkdownFiles(rel));
    else if (entry.name.endsWith('.md')) out.push(rel);
  }
  return out.sort();
}

function makeLocHelper(sf, relFile) {
  const locOf = (node) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    return { relFile, line, loc: `${relFile}:${line}`, scope: '(method)' };
  };
  const nextFingerprint = (kind, rf, scope, cat, key) => `${kind}:${rf}:${scope}:${cat}:${key}`;
  return { locOf, nextFingerprint };
}

// ============================================================================
// vue-sfc.mjs tests
// ============================================================================

test('parseVueSfc ignores fake <template> inside <script> and handles nested <template> and contracts', () => {
  const code = [
    '<script setup lang="ts">',
    '// Fake comment: <template><div>comment-fake</div></template>',
    'const sample = `<template><div>string-fake</div></template>`;',
    'const ok = true;',
    '</script>',
    '',
    '<template>',
    '  <div class="wrapper">',
    '    <input v-model="name" />',
    '    <CustomDialog v-model:open.trim="isOpen">',
    '      <template v-if="ok">',
    '        <ChildItem v-for="item in items" :key="item.id" @save="onSave" />',
    '      </template>',
    '      <slot></slot>',
    '      <slot name="header"></slot>',
    '      <slot name="row" :item="item"></slot>',
    '    </CustomDialog>',
    '  </div>',
    '</template>',
    '',
    '<script lang="ts">',
    'export const closingLiteral = "</template>";',
    '</script>',
    '',
    '<style scoped lang="scss">',
    '.wrapper { color: red; }',
    '</style>'
  ].join('\n');

  const sfc = parseVueSfc(code);
  assert.equal(sfc.scripts.length, 2);
  assert.equal(sfc.scripts[0].isSetup, true);
  assert.equal(sfc.scripts[0].isTs, true);
  assert.equal(sfc.templateStartLine, 7);
  assert.ok(sfc.template !== null, 'Expected real <template> block');
  assert.ok(!sfc.template.includes('string-fake'), 'Template must not be hijacked by <script> string');
  assert.ok(!sfc.template.includes('comment-fake'), 'Template must not be hijacked by <script> comment');
  assert.ok(sfc.template.includes('<template v-if="ok">'), 'Nested <template> must be preserved');
  assert.ok(sfc.template.includes('<slot name="row" :item="item"></slot>'), 'Template must not be truncated by later </template> string');
  assert.equal(sfc.templateDecisions.length, 1);
  assert.equal(sfc.templateDecisions[0].kind, 'vue-v-if');
  assert.equal(sfc.templateDecisions[0].line, 11);
  assert.equal(sfc.events.length, 1);
  assert.equal(sfc.events[0].event, 'save');
  assert.equal(sfc.events[0].line, 12);
  assert.ok(sfc.usedTags.includes('CustomDialog'));
  assert.ok(sfc.usedTags.includes('ChildItem'));
  assert.equal(sfc.styles.length, 1);
  assert.equal(sfc.styles[0].scoped, true);
  assert.equal(sfc.styles[0].lang, 'scss');

  assert.ok(sfc.contracts, 'Expected contracts field on parseVueSfc result');
  assert.deepEqual(
    sfc.contracts.vModels.map((m) => ({ prop: m.prop, expr: m.expr, modifiers: m.modifiers })),
    [
      { prop: 'modelValue', expr: 'name', modifiers: [] },
      { prop: 'open', expr: 'isOpen', modifiers: ['trim'] }
    ]
  );
  assert.deepEqual(
    sfc.contracts.vFors.map((f) => f.expr),
    ['item in items']
  );
  assert.deepEqual(
    sfc.contracts.slots.map((s) => s.name),
    ['default', 'header', 'row']
  );
  assert.ok(sfc.contracts.slots[2].props.includes('item'));
});

test('extractVuexEffects emits category StoreDispatch', () => {
  const code = `
    export default {
      methods: {
        load() {
          this.$store.dispatch('orders/fetch', { page: 1 });
          this.$store.commit('orders/setLoading', true);
        }
      }
    };
  `;
  const effects = extractVuexEffects(code, 1, 'src/pages/Orders.vue');
  assert.equal(effects.length, 2);
  for (const eff of effects) {
    assert.equal(eff.category, 'StoreDispatch');
  }
});

test('extractVueEmitEffects captures event name and normalized payload shape', () => {
  const code = `
    function notify(ctx, val) {
      $emit('save', { status: 'ok', id: 1 });
      emit('save', { id: 2, status: 'done' });
      this.$emit('close');
      ctx.emit('change', val);
    }
  `;
  const effects = extractVueEmitEffects(code, 1, 'src/components/Form.vue', ts);
  assert.equal(effects.length, 4);
  for (const eff of effects) {
    assert.equal(eff.category, 'ComponentEvent');
  }
  const byLine = effects.sort((a, b) => a.line - b.line);
  assert.equal(byLine[0].key, byLine[1].key, 'Object payload keys should be sorted identically');
  assert.match(byLine[0].key, /save.*\{id,status\}/);
  assert.match(byLine[2].key, /close.*none/);
  assert.match(byLine[3].key, /change.*ident/);
});

test('scanVuePreflight distinguishes reactive reassignment from == / === comparisons', () => {
  const code = [
    '<script setup lang="ts">',
    'let state = reactive({ count: 0 });',
    'if (state == null) console.log("eq");',
    'if (state === undefined) console.log("strict");',
    'state.count = 2;',
    'state = { count: 3 };',
    '</script>'
  ].join('\n');

  const findings = scanVuePreflight(code, 'src/Test.vue', { name: 'test', layer: 1 }, ts);
  const reassigns = findings.filter((f) => f.rule === 'VUE_REACTIVE_REASSIGN');
  assert.equal(reassigns.length, 1, `Expected 1 reassignment, got: ${JSON.stringify(reassigns)}`);
  assert.equal(reassigns[0].severity, 'MEDIUM');
  assert.equal(reassigns[0].line, 6);
});

test('scanVuePreflight avoids false positive on Pinia action-only destructuring and flags state/props destructuring', () => {
  const actionOnlyCode = [
    '<script setup lang="ts">',
    'const { fetchOrders, reset } = useOrderStore();',
    'async function load() {',
    '  await fetchOrders();',
    '  reset();',
    '}',
    '</script>'
  ].join('\n');
  const actionOnlyFindings = scanVuePreflight(actionOnlyCode, 'src/ActionsOnly.vue', { name: 'm', layer: 1 }, ts);
  assert.equal(
    actionOnlyFindings.filter((f) => f.rule === 'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY').length,
    0,
    `Action-only Pinia destructuring should not trigger HIGH: ${JSON.stringify(actionOnlyFindings)}`
  );

  const stateDestrCode = [
    '<script setup lang="ts">',
    'const { orders, fetchOrders } = useOrderStore();',
    'fetchOrders();',
    'console.log(orders);',
    '</script>'
  ].join('\n');
  const stateFindings = scanVuePreflight(stateDestrCode, 'src/StateRead.vue', { name: 'm', layer: 1 }, ts);
  const stateHigh = stateFindings.filter((f) => f.rule === 'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY');
  assert.equal(stateHigh.length, 1);
  assert.equal(stateHigh[0].severity, 'HIGH');

  const safeRefsCode = [
    '<script setup lang="ts">',
    'const { orders } = storeToRefs(useOrderStore());',
    'const { title } = toRefs(defineProps<{ title: string }>());',
    '</script>'
  ].join('\n');
  const safeFindings = scanVuePreflight(safeRefsCode, 'src/SafeRefs.vue', { name: 'm', layer: 1 }, ts);
  assert.equal(
    safeFindings.filter((f) => f.rule === 'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY').length,
    0
  );

  const withDefaultsCode = [
    '<script setup lang="ts">',
    'interface Props { title?: string }',
    "const { title = 'x' } = withDefaults(defineProps<Props>(), { title: 'y' });",
    'console.log(title);',
    '</script>'
  ].join('\n');
  const wdFindings = scanVuePreflight(withDefaultsCode, 'src/WithDefaults.vue', { name: 'm', layer: 1 }, ts);
  const wdHigh = wdFindings.filter((f) => f.rule === 'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY');
  assert.equal(wdHigh.length, 1);
  assert.equal(wdHigh[0].severity, 'HIGH');
});

test('scanVuePreflight scans full watch callback body beyond 650 chars', () => {
  const padding = Array.from({ length: 20 }, (_, i) => `  const step${i} = "padding-value-for-length-${i}";`).join('\n');
  const withCleanup = [
    '<script setup lang="ts">',
    'watch(source, async (id, _old, onCleanup) => {',
    '  const data = await fetch("/api/" + id);',
    padding,
    '  onCleanup(() => { console.log("cleanup", data); });',
    '});',
    '</script>'
  ].join('\n');
  assert.ok(withCleanup.length > 800);
  const cleanFindings = scanVuePreflight(withCleanup, 'src/WatchClean.vue', { name: 'm', layer: 1 }, ts);
  assert.equal(cleanFindings.filter((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP').length, 0);

  const withoutCleanup = [
    '<script setup lang="ts">',
    'watch(source, async (id) => {',
    padding,
    '  const data = await fetch("/api/" + id);',
    '  console.log(data);',
    '});',
    '</script>'
  ].join('\n');
  assert.ok(withoutCleanup.length > 800);
  const dirtyFindings = scanVuePreflight(withoutCleanup, 'src/WatchDirty.vue', { name: 'm', layer: 1 }, ts);
  const dirtyHigh = dirtyFindings.filter((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP');
  assert.equal(dirtyHigh.length, 1);
  assert.equal(dirtyHigh[0].severity, 'HIGH');
});

test('scanVuePreflight checks Vue 2 deprecated APIs via AST (ignoring comments/strings) and template .sync', () => {
  const code = [
    '<script lang="ts">',
    '// beforeDestroy $listeners $children',
    'const doc = "beforeDestroy and $children";',
    'export default {',
    '  beforeDestroy() {',
    '    console.log(this.$listeners);',
    '  }',
    '};',
    '</script>',
    '<template>',
    '  <!-- :ignored.sync="x" -->',
    '  <Child :visible.sync="show" />',
    '</template>'
  ].join('\n');

  const findings = scanVuePreflight(code, 'src/Legacy.vue', { name: 'm', layer: 1 }, ts);
  const dep = findings.filter((f) => f.rule === 'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL');
  assert.equal(dep.length, 3, `Expected 3 findings (beforeDestroy, $listeners, .sync), got: ${JSON.stringify(dep)}`);
  assert.deepEqual(
    dep.map((d) => d.line).sort((a, b) => a - b),
    [5, 6, 12]
  );
});

// ============================================================================
// openwc-ast.mjs tests
// ============================================================================

test('extractOpenWcMetadata handles nested html templates, filters non-WC classes, and supports decorators/static/ClassExpression', () => {
  const nestedCode = `
    import { LitElement, html } from 'lit';
    export class MyShell extends LitElement {
      @property count = 0;
      @state open = false;
      render() {
        return html\`<my-a>\${this.open ? html\`<my-b></my-b>\` : ''}</my-a>\`;
      }
    }
    const MyWidget = class extends HTMLElement {
      static properties = { label: { type: String } };
      static get properties() { return { mode: { type: String } }; }
    };
    customElements.define('my-widget', MyWidget);
    class FooService extends BaseService {
      get() { return 1; }
    }
  `;
  const meta = extractOpenWcMetadata(nestedCode, ts);
  assert.equal(meta.hasOpenWcSyntax, true);
  assert.ok(meta.usedCustomTags.includes('my-a'), `Expected my-a in ${JSON.stringify(meta.usedCustomTags)}`);
  assert.ok(meta.usedCustomTags.includes('my-b'), `Expected my-b in ${JSON.stringify(meta.usedCustomTags)}`);
  assert.ok(meta.definedTags.includes('my-widget'));
  assert.ok(!meta.baseClasses.some((b) => b.name === 'BaseService'), `FooService must not be in baseClasses: ${JSON.stringify(meta.baseClasses)}`);
  assert.ok(meta.baseClasses.some((b) => b.name === 'LitElement'));
  assert.ok(meta.baseClasses.some((b) => b.name === 'HTMLElement'));
  assert.ok(meta.reactiveProps.includes('count'));
  assert.ok(meta.reactiveProps.includes('open'));
  assert.ok(meta.reactiveProps.includes('label'));
  assert.ok(meta.reactiveProps.includes('mode'));

  const plainService = `
    export class FooService extends BaseService {
      fetchAll() { return []; }
    }
  `;
  const svcMeta = extractOpenWcMetadata(plainService, ts);
  assert.equal(svcMeta.hasOpenWcSyntax, false);
  assert.deepEqual(svcMeta.baseClasses, []);
});

test('scanOpenWcPreflight enforces accurate Light DOM check, reactiveProps-only updated(), ClassExpression, and per-resource cleanup counts', () => {
  const notLightDomCode = `
    import { LitElement } from 'lit';
    export class ShadowCard extends LitElement {
      createRenderRoot() {
        return this.foo;
      }
      updated() {
        this._cached = 1;
      }
      emitIt() {
        this.dispatchEvent(new CustomEvent('ping'));
        return document.querySelector('.inner');
      }
    }
  `;
  const sf1 = ts.createSourceFile('ShadowCard.ts', notLightDomCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f1 = scanOpenWcPreflight(ts, sf1, notLightDomCode, 'src/ShadowCard.ts', { name: 'card', layer: 1 });
  assert.equal(f1.filter((f) => f.rule === 'OPENWC_CUSTOMEVENT_NOT_COMPOSED').length, 1);
  assert.equal(f1.filter((f) => f.rule === 'OPENWC_UNSCOPED_DOCUMENT_QUERY').length, 1);
  assert.equal(f1.filter((f) => f.rule === 'OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE').length, 0, '0 reactive props should not false-positive in updated()');

  const lightDomCode = `
    import { LitElement } from 'lit';
    export class LightCard extends LitElement {
      createRenderRoot() {
        return this;
      }
      emitIt() {
        this.dispatchEvent(new CustomEvent('ping'));
        return document.querySelector('.inner');
      }
    }
  `;
  const sf2 = ts.createSourceFile('LightCard.ts', lightDomCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f2 = scanOpenWcPreflight(ts, sf2, lightDomCode, 'src/LightCard.ts', { name: 'card', layer: 1 });
  assert.equal(f2.filter((f) => f.rule === 'OPENWC_CUSTOMEVENT_NOT_COMPOSED').length, 0);
  assert.equal(f2.filter((f) => f.rule === 'OPENWC_UNSCOPED_DOCUMENT_QUERY').length, 0);

  const classExprAndListenersCode = `
    const MyPanel = class extends HTMLElement {
      static properties = { count: { type: Number } };
      connectedCallback() {
        window.addEventListener('resize', this.onResize);
        window.addEventListener('scroll', this.onScroll);
        setInterval(this.tick, 1000);
        setInterval(this.poll, 2000);
        this.bus.subscribe(this.onMsg);
        this.bus.subscribe(this.onOther);
      }
      disconnectedCallback() {
        window.removeEventListener('resize', this.onResize);
        clearInterval(this.t1);
        this.sub1.unsubscribe();
      }
      updated() {
        this.count = 1;
      }
    };
    customElements.define('my-panel', MyPanel);
  `;
  const sf3 = ts.createSourceFile('MyPanel.ts', classExprAndListenersCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f3 = scanOpenWcPreflight(ts, sf3, classExprAndListenersCode, 'src/MyPanel.ts', { name: 'panel', layer: 1 });
  assert.equal(f3.filter((f) => f.rule === 'OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE').length, 1);
  const cleanupFindings = f3.filter((f) => f.rule === 'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP');
  assert.equal(cleanupFindings.length, 3, `Expected 3 unbalanced cleanup findings, got: ${JSON.stringify(cleanupFindings)}`);

  const balancedCode = `
    export class CleanPanel extends HTMLElement {
      connectedCallback() {
        window.addEventListener('resize', this.onResize);
        window.addEventListener('scroll', this.onScroll);
        this.t1 = setInterval(this.tick, 1000);
        this.s1 = this.bus.subscribe(this.onMsg);
      }
      disconnectedCallback() {
        window.removeEventListener('resize', this.onResize);
        window.removeEventListener('scroll', this.onScroll);
        clearInterval(this.t1);
        this.s1.unsubscribe();
      }
    }
  `;
  const sf4 = ts.createSourceFile('CleanPanel.ts', balancedCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f4 = scanOpenWcPreflight(ts, sf4, balancedCode, 'src/CleanPanel.ts', { name: 'panel', layer: 1 });
  assert.equal(f4.filter((f) => f.rule === 'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP').length, 0);
});

test('extractOpenWcEffects embeds normalized detail, bubbles, and composed into key', () => {
  const code = `
    el.dispatchEvent(new CustomEvent('save', { detail: { status: 'ok', id: 1 }, bubbles: true, composed: true }));
    el.dispatchEvent(new CustomEvent('save', { detail: { id: 2, status: 'done' }, bubbles: true, composed: true }));
    el.dispatchEvent(new CustomEvent('save', { detail: { id: 1 }, bubbles: false, composed: false }));
    el.dispatchEvent(new CustomEvent('save'));
  `;
  const sf = ts.createSourceFile('evt.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const { locOf, nextFingerprint } = makeLocHelper(sf, 'src/evt.ts');
  const effects = extractOpenWcEffects(ts, sf, 'src/evt.ts', locOf, nextFingerprint);
  assert.equal(effects.length, 4);
  assert.equal(effects[0].key, 'customEvent(save|detail:{id,status}|b:1|c:1)');
  assert.equal(effects[1].key, 'customEvent(save|detail:{id,status}|b:1|c:1)');
  assert.equal(effects[2].key, 'customEvent(save|detail:{id}|b:0|c:0)');
  assert.equal(effects[3].key, 'customEvent(save|detail:none|b:0|c:0)');
});

test('vue-sfc AST avoids false positive on socket.destroyed / ws.destroyed while flagging Options-API hooks', () => {
  const code = [
    '<script lang="ts">',
    'export function checkSocket(socket: any, ws: any) {',
    '  if (socket.destroyed || ws.destroyed) return;',
    '}',
    'export default {',
    '  beforeDestroy() {},',
    '  destroyed() {',
    '    console.log(this.$listeners);',
    '  }',
    '};',
    '</script>'
  ].join('\n');

  const findings = scanVuePreflight(code, 'src/SocketComp.vue', { name: 'm', layer: 1 }, ts);
  const dep = findings.filter((f) => f.rule === 'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL');
  assert.deepEqual(
    dep.map((d) => ({ snippet: d.snippet, line: d.line })),
    [
      { snippet: 'beforeDestroy', line: 6 },
      { snippet: 'destroyed', line: 7 },
      { snippet: '$listeners', line: 8 }
    ]
  );
});

test('vue-sfc TS-less fallbacks extract emit events, scan full watch calls, and avoid socket.destroyed false positives', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-nots-'));
  try {
    const vueSfcUrl = pathToFileURL(
      path.join(REPO_ROOT, '.github/skills/migrate-core/scripts/lib/vue-sfc.mjs')
    ).href;
    const script = [
      `import { extractVueEmitEffects, scanVuePreflight } from ${JSON.stringify(vueSfcUrl)};`,
      'const emitCode = [',
      '  \'emit("save", { b: 1, a: 2 });\',',
      '  \'this.$emit("close");\',',
      '  \'ctx.emit("change", val);\',',
      '  \'// emit("commented", 1);\',',
      '  \'socket.emit("ignored", 1);\'',
      '].join("\\n");',
      'const emits = extractVueEmitEffects(emitCode, 1, "src/Form.vue");',
      'const pad = Array.from({ length: 22 }, (_, i) => `  const step${i} = "padding-value-for-length-${i}";`).join("\\n");',
      'const watchDirty = [',
      '  "<script setup>",',
      '  "watch(source, async (id) => {",',
      '  pad,',
      '  "  const data = await fetch(\\"/api/\\" + id);",',
      '  "  console.log(data);",',
      '  "});",',
      '  "</script>"',
      '].join("\\n");',
      'const watchClean = [',
      '  "<script setup>",',
      '  "watch(source, async (id, _old, onCleanup) => {",',
      '  "  const data = await fetch(\\"/api/\\" + id);",',
      '  pad,',
      '  "  onCleanup(() => console.log(data));",',
      '  "});",',
      '  "</script>"',
      '].join("\\n");',
      'const depCode = [',
      '  "<script>",',
      '  "if (socket.destroyed || ws.destroyed) {}",',
      '  "export default {",',
      '  "  beforeDestroy() {},",',
      '  "  destroyed() { console.log(this.$listeners); }",',
      '  "};",',
      '  "</script>"',
      '].join("\\n");',
      'console.log(JSON.stringify({',
      '  emits,',
      '  watchDirtyLen: watchDirty.length,',
      '  watchDirtyFindings: scanVuePreflight(watchDirty, "src/Dirty.vue", { name: "m", layer: 1 }),',
      '  watchCleanFindings: scanVuePreflight(watchClean, "src/Clean.vue", { name: "m", layer: 1 }),',
      '  depFindings: scanVuePreflight(depCode, "src/Dep.vue", { name: "m", layer: 1 })',
      '}));'
    ].join('\n');

    const env = { ...process.env };
    delete env.PARITY_TS_PATH;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: tmpDir,
      env,
      encoding: 'utf8'
    });
    assert.equal(res.status, 0, `TS-less subprocess failed:\nstdout=${res.stdout}\nstderr=${res.stderr}`);
    const out = JSON.parse(res.stdout);

    assert.equal(out.emits.length, 3, `Expected 3 emit effects, got: ${JSON.stringify(out.emits)}`);
    assert.deepEqual(
      out.emits.map((e) => ({ category: e.category, key: e.key })),
      [
        { category: 'ComponentEvent', key: 'emit(save|payload:{a,b})' },
        { category: 'ComponentEvent', key: 'emit(close|payload:none)' },
        { category: 'ComponentEvent', key: 'emit(change|payload:ident)' }
      ]
    );

    assert.ok(out.watchDirtyLen > 830, `Expected watchDirty > 830 chars, got ${out.watchDirtyLen}`);
    const dirtyWatch = out.watchDirtyFindings.filter((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP');
    assert.equal(dirtyWatch.length, 1, `Expected 1 dirty watch finding: ${JSON.stringify(out.watchDirtyFindings)}`);
    assert.equal(dirtyWatch[0].severity, 'HIGH');

    const cleanWatch = out.watchCleanFindings.filter((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP');
    assert.equal(cleanWatch.length, 0, `Expected 0 clean watch findings: ${JSON.stringify(out.watchCleanFindings)}`);

    const dep = out.depFindings.filter((f) => f.rule === 'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL');
    assert.deepEqual(
      dep.map((d) => ({ snippet: d.snippet, line: d.line })).sort((a, b) => a.line - b.line),
      [
        { snippet: 'beforeDestroy', line: 4 },
        { snippet: 'destroyed', line: 5 },
        { snippet: '$listeners', line: 5 }
      ]
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('openwc-ast normalizes shadowRoot/renderRoot listener pairs and keeps else branch unguarded in updated()', () => {
  const rootNormCode = `
    export class RootNormPanel extends HTMLElement {
      connectedCallback() {
        this.shadowRoot.addEventListener('click', this.onClick);
      }
      disconnectedCallback() {
        this.renderRoot.removeEventListener('click', this.onClick);
      }
    }
  `;
  const sf1 = ts.createSourceFile('RootNormPanel.ts', rootNormCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f1 = scanOpenWcPreflight(ts, sf1, rootNormCode, 'src/RootNormPanel.ts', { name: 'p', layer: 1 });
  assert.equal(
    f1.filter((f) => f.rule === 'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP').length,
    0,
    `shadowRoot/renderRoot pair should match: ${JSON.stringify(f1)}`
  );

  const elseBranchCode = `
    import { LitElement } from 'lit';
    export class ElseCard extends LitElement {
      @property count = 0;
      updated(changed) {
        if (changed.has('a')) {
          this.count = 1;
        } else {
          this.count = 2;
        }
      }
    }
  `;
  const sf2 = ts.createSourceFile('ElseCard.ts', elseBranchCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f2 = scanOpenWcPreflight(ts, sf2, elseBranchCode, 'src/ElseCard.ts', { name: 'c', layer: 1 });
  const elseHits = f2.filter((f) => f.rule === 'OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE');
  assert.equal(elseHits.length, 1, `else branch should be unguarded: ${JSON.stringify(elseHits)}`);
  assert.match(elseHits[0].snippet, /this\.count\s*=\s*2/);

  const elseIfCode = `
    import { LitElement } from 'lit';
    export class ElseIfCard extends LitElement {
      @property count = 0;
      updated(changed) {
        if (changed.has('a')) {
          this.count = 1;
        } else if (changed.has('b')) {
          this.count = 2;
        }
      }
    }
  `;
  const sf3 = ts.createSourceFile('ElseIfCard.ts', elseIfCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f3 = scanOpenWcPreflight(ts, sf3, elseIfCode, 'src/ElseIfCard.ts', { name: 'c', layer: 1 });
  assert.equal(
    f3.filter((f) => f.rule === 'OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE').length,
    0,
    `else if branch should remain guarded: ${JSON.stringify(f3)}`
  );
});

// ============================================================================
// Documentation & protocol alignment tests
// ============================================================================

test('docs align preflight, exit codes, stack coverage, dirty-check, and allowed-diffs recheck', () => {
  const preflightSkill = readRepoFile('.github/skills/parity-preflight/SKILL.md');
  assert.match(preflightSkill, /parity\.mjs dirty-check/);
  assert.doesNotMatch(preflightSkill, /运行 `git status --short`/);
  assert.match(preflightSkill, /React/);
  assert.match(preflightSkill, /Vue 3/);
  assert.match(preflightSkill, /Open-WC/);
  assert.match(preflightSkill, /--stack react\|vue\|openwc\|all/);
  for (const code of ['`0`', '`1`', '`2`', '`3`', '`4`', '`5`']) {
    assert.ok(preflightSkill.includes(code), `parity-preflight/SKILL.md missing exit code ${code}`);
  }
  assert.match(preflightSkill, /\.github\/skills\/parity-preflight\/references\/preflight-e2e-fix\.md/);
  assert.match(preflightSkill, /\.parity\/allowed-diffs\.md/);
  assert.match(preflightSkill, /parity\.mjs recheck/);

  const preflightPrompt = readRepoFile('.github/prompts/parity-preflight.prompt.md');
  assert.match(preflightPrompt, /React/);
  assert.match(preflightPrompt, /Vue 3/);
  assert.match(preflightPrompt, /Open-WC/);
  assert.match(preflightPrompt, /--stack/);
  assert.ok(preflightPrompt.includes('0/1/2/3/4/5'), 'parity-preflight.prompt.md should list exit codes 0/1/2/3/4/5');
});

test('docs remove --passWithNoTests, include @web/test-runner, and forbid same-session judge fallback', () => {
  const skillDocs = collectMarkdownFiles('.github/skills');
  assert.ok(skillDocs.length > 0);
  const passWithNoTestsHits = [];
  for (const rel of skillDocs) {
    const text = readRepoFile(rel);
    if (text.includes('--passWithNoTests')) passWithNoTestsHits.push(rel);
  }
  assert.deepEqual(passWithNoTestsHits, [], `--passWithNoTests still present in: ${passWithNoTestsHits.join(', ')}`);

  for (const rel of [
    '.github/skills/migration-parity/references/worker-recheck.md',
    '.github/skills/parity-preflight/references/preflight-contracts.md'
  ]) {
    const text = readRepoFile(rel);
    assert.match(text, /@web\/test-runner|web-test-runner/, `${rel} should mention @web/test-runner`);
    assert.match(text, /typecheckCmd/, `${rel} should honor config.typecheckCmd`);
    assert.match(text, /parity\.mjs run-tests/, `${rel} should reference parity.mjs run-tests`);
  }

  for (const rel of [
    'README.md',
    '.github/skills/migration-parity/SKILL.md',
    '.github/skills/migration-parity/references/worker-recheck.md',
    '.github/skills/parity-unblock/SKILL.md',
    '.github/skills/migrate-execute/SKILL.md'
  ]) {
    const text = readRepoFile(rel);
    assert.match(text, /Claude Code/, `${rel} should mention Claude Code`);
    assert.match(text, /Codex/, `${rel} should mention Codex`);
    assert.match(text, /Cursor/, `${rel} should mention Cursor`);
    assert.match(text, /Antigravity/, `${rel} should mention Antigravity`);
    assert.match(text, /RUN_RECHECK/, `${rel} should mention RUN_RECHECK`);
    assert.match(text, /严禁.*同一会话|禁止.*同一会话|same-session/, `${rel} should forbid same-session fallback for RUN_RECHECK`);
  }

  assert.match(readRepoFile('README.md'), /VS Code Copilot Agent/);
});

test('docs cover bootstrap, audit/recheck, reuse, adapters, execute, map, fix, and README alignment', () => {
  const bootstrap = readRepoFile('.github/skills/migrate-execute/references/worker-bootstrap.md');
  assert.match(bootstrap, /npm install/);
  assert.match(bootstrap, /PARITY_TS_PATH/);
  assert.match(bootstrap, /## Inherited Exemplar Conventions/);
  assert.match(bootstrap, /## 七条红线/);
  const copilotInstructions = readRepoFile('.github/copilot-instructions.md');
  assert.match(copilotInstructions, /^## 七条红线$/m);
  const redlineSection = copilotInstructions.split(/^## 七条红线$/m)[1].split(/^## /m)[0];
  assert.equal((redlineSection.match(/^\d+\.\s+\*\*/gm) || []).length, 7, 'copilot-instructions.md should have 7 numbered redline items');

  const audit = readRepoFile('.github/skills/migration-parity/references/worker-audit.md');
  assert.match(audit, /FIXED/);
  assert.match(audit, /recheck/);
  assert.match(audit, /run-tests/);
  assert.match(audit, /diffId/);
  assert.doesNotMatch(audit, /直接盖章 VERIFIED/);

  const recheck = readRepoFile('.github/skills/migration-parity/references/worker-recheck.md');
  assert.match(recheck, /diffId/);
  assert.match(recheck, /run-tests/);

  const plan = readRepoFile('.github/skills/migrate-plan/SKILL.md');
  const migrate = readRepoFile('.github/skills/migrate-execute/references/worker-migrate.md');
  const openwcAdapter = readRepoFile('.github/skills/migrate-core/references/adapters-openwc.md');
  for (const [label, txt] of [['plan', plan], ['worker-migrate', migrate], ['adapters-openwc', openwcAdapter]]) {
    assert.match(txt, /REUSE_CANDIDATE/, `${label} missing REUSE_CANDIDATE`);
    assert.match(txt, /contractVerified/, `${label} missing contractVerified`);
    assert.match(txt, /REUSE_EXEMPLAR_COMPONENT/, `${label} missing REUSE_EXEMPLAR_COMPONENT`);
  }

  const vueAdapter = readRepoFile('.github/skills/migrate-core/references/adapters-vue.md');
  const reactAdapter = readRepoFile('.github/skills/migrate-core/references/adapters-react.md');
  for (const [label, txt] of [['vue', vueAdapter], ['react', reactAdapter], ['openwc', openwcAdapter]]) {
    assert.match(txt, /v-model/, `${label} adapter missing v-model`);
    assert.match(txt, /provide.*inject|React\.Context/, `${label} adapter missing provide/inject or Context`);
    assert.match(txt, /scoped[- ]?slot/, `${label} adapter missing scoped-slot`);
    assert.match(txt, /beforeEach/, `${label} adapter missing router guard beforeEach`);
    assert.match(txt, /:host/, `${label} adapter missing :host`);
    assert.match(txt, /::part/, `${label} adapter missing ::part`);
    assert.match(txt, /::slotted/, `${label} adapter missing ::slotted`);
    assert.match(txt, /:deep/, `${label} adapter missing :deep`);
  }

  const execSkill = readRepoFile('.github/skills/migrate-execute/SKILL.md');
  assert.match(execSkill, /migrate\.mjs block-module/);
  assert.match(execSkill, /migrate\.mjs bootstrap-fail/);
  assert.match(execSkill, /BOOTSTRAP_BLOCKED/);
  assert.match(execSkill, /1\/2/, 'migrate-execute/SKILL.md should describe first bootstrap-fail as (1/2)');
  assert.match(execSkill, /第 2 次/, 'migrate-execute/SKILL.md should describe 2nd consecutive bootstrap-fail');
  assert.match(execSkill, /PENDING/, 'migrate-execute/SKILL.md should note bootstrapStatus stays PENDING after 1st failure');
  assert.match(execSkill, /DEPENDENCY_BLOCKED/);
  assert.match(execSkill, /RETRY_LATER/);
  assert.doesNotMatch(execSkill, /parity\.mjs audit` → `worker-audit/);

  const probeEx = readRepoFile('.github/skills/migrate-probe-exemplar/SKILL.md');
  for (const [label, txt] of [['probe-exemplar', probeEx], ['adapters-openwc', openwcAdapter]]) {
    assert.match(txt, /stack\.existingAiAssets/, `${label} missing stack.existingAiAssets`);
    assert.match(txt, /goldenSnippets/, `${label} missing goldenSnippets`);
    assert.match(txt, /extraSnippets/, `${label} missing extraSnippets`);
  }

  const workerMap = readRepoFile('.github/skills/migration-parity/references/worker-map.md');
  assert.match(workerMap, /authRoutePatterns/);
  assert.match(workerMap, /--strict-new/);
  assert.match(readRepoFile('.github/skills/parity-preflight/references/preflight-e2e.md'), /authRoutePatterns/);
  assert.match(readRepoFile('.github/skills/migration-parity/SKILL.md'), /--strict-new/);

  const workerFix = readRepoFile('.github/skills/migration-parity/references/worker-fix.md');
  assert.match(workerFix, /复选框|checkbox/);

  const readme = readRepoFile('README.md');
  assert.match(readme, /git init/);
  assert.match(readme, /\.vscode\/settings\.migration\.example\.json/);
  assert.match(readme, /git -C <老项目仓库路径> worktree add|git -C <old-repo> worktree add/);
  assert.match(readme, /PARITY_TS_PATH/);
  assert.match(readme, /修复 \+ 单测 \+ 原子 commit → mark-fixed → 独立裁判 recheck → mark-verified/);

  const parityAutoPrompt = readRepoFile('.github/prompts/parity-auto.prompt.md');
  assert.match(parityAutoPrompt, /上下文|context/);
  const paritySkill = readRepoFile('.github/skills/migration-parity/SKILL.md');
  for (const [label, txt] of [['parity-auto.prompt.md', parityAutoPrompt], ['migration-parity/SKILL.md', paritySkill]]) {
    assert.match(txt, /modules-map\.md/, `${label} should mention modules-map.md auto-adopt`);
    assert.match(txt, /adopt/, `${label} should cover parity.mjs adopt`);
    assert.match(txt, /--round1-fixed/, `${label} should cover --round1-fixed`);
    assert.doesNotMatch(
      txt,
      /先运行 `node \.github\/skills\/migrate-core\/scripts\/parity\.mjs init --round1-fixed` 无缝收编/,
      `${label} should not unconditionally run init --round1-fixed`
    );
  }
  assert.match(readRepoFile('.github/skills/parity-preflight/references/preflight-runtime.md'), /\.parity\/allowed-diffs\.md/);
  assert.match(readRepoFile('.github/skills/parity-preflight/references/preflight-runtime.md'), /parity\.mjs recheck/);
});

test('zero P1-17 banned terms reintroduced across .github and README.md', () => {
  // 组织私有字样不在仓库内硬编码，改由内置通用规则 + 维护者本地词表提供
  const denylist = buildNeutralityRules().map((rule) => rule.re);
  const files = execFileSync('git', ['ls-files', '--', '.github', 'README.md'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const violations = [];
  for (const rel of files) {
    const content = readRepoFile(rel);
    for (const re of denylist) {
      if (re.test(content)) violations.push(`${rel} matched ${re}`);
    }
  }
  assert.deepEqual(violations, []);
});

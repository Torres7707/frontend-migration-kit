/**
 * Zero-dependency Vue SFC parser & Vue 3 runtime preflight scanner.
 */

function countLinesBefore(text, index) {
  let count = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

export function parseVueSfc(code) {
  const scripts = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(code)) !== null) {
    const attrs = m[1] || '';
    const content = m[2] || '';
    const bodyStart = m.index + m[0].indexOf('>') + 1;
    scripts.push({
      content,
      startLine: countLinesBefore(code, bodyStart),
      isTs: /\blang\s*=\s*['"]ts(x)?['"]/i.test(attrs),
      isSetup: /\bsetup\b/i.test(attrs)
    });
  }

  let template = null;
  let templateStartLine = 1;
  const templateDecisions = [];
  const events = [];
  const usedTags = new Set();

  // Match outer <template>...</template> greedily up to last closing tag to support nested <template v-if>
  const tplOpen = code.match(/<template\b[^>]*>/i);
  if (tplOpen && tplOpen.index !== undefined) {
    const bodyStart = tplOpen.index + tplOpen[0].length;
    const tplCloseIdx = code.lastIndexOf('</template>');
    if (tplCloseIdx >= bodyStart) {
      template = code.slice(bodyStart, tplCloseIdx);
      templateStartLine = countLinesBefore(code, bodyStart);

      const dirRe = /\b(v-if|v-else-if|v-show)\s*=\s*(['"])([\s\S]*?)\2/g;
      let dm;
      while ((dm = dirRe.exec(template)) !== null) {
        const expr = (dm[3] || '').replace(/\s+/g, ' ').trim();
        if (!expr) continue;
        templateDecisions.push({
          kind: `vue-${dm[1]}`,
          raw: expr.slice(0, 140),
          line: templateStartLine + countLinesBefore(template, dm.index) - 1,
          scope: '(template)'
        });
      }

      const evtRe = /(?:@|v-on:)([a-zA-Z0-9_.:-]+)\s*=\s*(['"])([\s\S]*?)\2/g;
      let em;
      while ((em = evtRe.exec(template)) !== null) {
        events.push({
          event: em[1],
          handler: (em[3] || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          line: templateStartLine + countLinesBefore(template, em.index) - 1
        });
      }

      const tagRe = /<([A-Za-z][A-Za-z0-9-]*)[\s>/]/g;
      const htmlBuiltins = new Set([
        'div', 'span', 'p', 'a', 'button', 'input', 'select', 'option', 'textarea', 'form',
        'label', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'svg',
        'path', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'header', 'footer', 'main',
        'nav', 'aside', 'template', 'slot', 'component', 'transition', 'keep-alive', 'br', 'hr'
      ]);
      let tm;
      while ((tm = tagRe.exec(template)) !== null) {
        const tag = tm[1];
        if (!htmlBuiltins.has(tag.toLowerCase())) usedTags.add(tag);
      }
    }
  }

  const styles = [];
  const styleRe = /<style\b([^>]*)>/gi;
  let sm;
  while ((sm = styleRe.exec(code)) !== null) {
    const attrs = sm[1] || '';
    const langMatch = attrs.match(/\blang\s*=\s*['"]([^'"]+)['"]/i);
    styles.push({
      scoped: /\bscoped\b/i.test(attrs),
      lang: langMatch ? langMatch[1] : 'css'
    });
  }

  return {
    scripts,
    template,
    templateStartLine,
    templateDecisions,
    events,
    usedTags: [...usedTags],
    styles
  };
}

export function extractVuexEffects(code, startLine, relFile) {
  const effects = [];
  const patterns = [
    { re: /(?:this\.)?\$store\.dispatch\s*\(\s*([^,\n)]+)/g, label: (s) => `vuex.dispatch(${s.trim().slice(0, 80)})` },
    { re: /(?:this\.)?\$store\.commit\s*\(\s*([^,\n)]+)/g, label: (s) => `vuex.commit(${s.trim().slice(0, 80)})` },
    { re: /\bmapActions\s*\(\s*([^)\n]+)/g, label: (s) => `mapActions(${s.replace(/\s+/g, ' ').trim().slice(0, 80)})` },
    { re: /\bmapMutations\s*\(\s*([^)\n]+)/g, label: (s) => `mapMutations(${s.replace(/\s+/g, ' ').trim().slice(0, 80)})` }
  ];
  for (const { re, label } of patterns) {
    let m;
    while ((m = re.exec(code)) !== null) {
      const line = startLine + countLinesBefore(code, m.index) - 1;
      effects.push({
        category: 'ReduxDispatch',
        key: label(m[1] || ''),
        relFile,
        loc: `${relFile}:${line}`,
        line,
        scope: '(vuex)'
      });
    }
  }
  return effects;
}

export function scanVuePreflight(code, relFile, modInfo = { name: '(unmapped)', layer: null }) {
  const findings = [];
  const isVue = relFile.endsWith('.vue');
  const sfc = isVue ? parseVueSfc(code) : null;
  const scriptBlocks = isVue
    ? sfc.scripts
    : [{ content: code, startLine: 1, isTs: /\.tsx?$/i.test(relFile), isSetup: false }];

  const push = (rule, severity, line, snippet, advice) => {
    findings.push({
      rule,
      severity,
      file: relFile,
      line,
      loc: `${relFile}:${line}`,
      module: modInfo.name,
      layer: modInfo.layer,
      snippet: snippet.replace(/\s+/g, ' ').trim().slice(0, 120),
      advice
    });
  };

  for (const blk of scriptBlocks) {
    const src = blk.content;
    const baseLine = blk.startLine;

    // 1) VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY (HIGH)
    const destrRe = /\b(?:const|let)\s*\{[^}]+\}\s*=\s*(use[A-Z]\w*Store\s*\([^)]*\)|defineProps\s*(?:<[^>]+>)?\s*\([^)]*\))/g;
    let m;
    while ((m = destrRe.exec(src)) !== null) {
      const line = baseLine + countLinesBefore(src, m.index) - 1;
      if (!/\b(?:storeToRefs|toRefs)\s*\(/.test(m[0])) {
        push(
          'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY',
          'HIGH',
          line,
          m[0],
          '直接解构 Pinia store 或 defineProps 会丢失响应性，请改用 storeToRefs() / toRefs() 或直接通过对象属性访问'
        );
      }
    }

    // 2) VUE_WATCH_ASYNC_NO_CLEANUP (HIGH)
    const watchRe = /\b(watchEffect|watch)\s*\(/g;
    while ((m = watchRe.exec(src)) !== null) {
      const start = m.index;
      const snippetWindow = src.slice(start, start + 650);
      const hasAsync = /\bawait\b|\.then\s*\(|\bfetch\s*\(|\baxios\./.test(snippetWindow);
      const hasCleanup = /\b(onCleanup|onWatcherCleanup|AbortController|cancelled|canceled|ignore)\b/i.test(snippetWindow);
      if (hasAsync && !hasCleanup) {
        const line = baseLine + countLinesBefore(src, start) - 1;
        push(
          'VUE_WATCH_ASYNC_NO_CLEANUP',
          'HIGH',
          line,
          snippetWindow.split('\n')[0] || m[0],
          'watch/watchEffect 含异步请求但缺少 onCleanup/onWatcherCleanup 或 AbortController，易引起竞态串数据'
        );
      }
    }

    // 3) VUE_REACTIVE_REASSIGN (MEDIUM)
    const reactiveVars = [];
    const rRe = /\blet\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*reactive\s*\(/g;
    while ((m = rRe.exec(src)) !== null) reactiveVars.push(m[1]);
    for (const v of reactiveVars) {
      const assignRe = new RegExp(`\\b${v}\\s*=\\s*(?!reactive\\b)`, 'g');
      let am;
      while ((am = assignRe.exec(src)) !== null) {
        const before = src.slice(Math.max(0, am.index - 8), am.index);
        if (/\blet\s+$/.test(before)) continue;
        const line = baseLine + countLinesBefore(src, am.index) - 1;
        push(
          'VUE_REACTIVE_REASSIGN',
          'MEDIUM',
          line,
          src.slice(am.index, am.index + 80).split('\n')[0],
          `对 reactive() 变量 [${v}] 整对象重新赋值会断开响应性，建议改用 ref() 或 Object.assign()`
        );
      }
    }

    // 4) VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL (MEDIUM)
    const depScriptRe = /\b(beforeDestroy|destroyed|\$listeners|\$children)\b/g;
    while ((m = depScriptRe.exec(src)) !== null) {
      const line = baseLine + countLinesBefore(src, m.index) - 1;
      push(
        'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
        'MEDIUM',
        line,
        m[0],
        `检出 Vue 2 已废弃 API [${m[1]}]，在 Vue 3 中需迁移为 beforeUnmount/unmounted/v-bind="$attrs"/模板 ref`
      );
    }
  }

  if (sfc && sfc.template) {
    const syncRe = /:[a-zA-Z0-9_-]+\.sync\s*=/g;
    let sm;
    while ((sm = syncRe.exec(sfc.template)) !== null) {
      const line = sfc.templateStartLine + countLinesBefore(sfc.template, sm.index) - 1;
      push(
        'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
        'MEDIUM',
        line,
        sm[0],
        'Vue 3 已移除 .sync 修饰符，请改为 v-model:<prop>'
      );
    }
  }

  return findings;
}

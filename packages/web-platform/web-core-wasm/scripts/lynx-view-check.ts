// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `LynxViewElement` shell in a real Chrome, against a fake runtime: the page
// registers an instance factory that records every call, and the check reads
// the record and the element back through the DevTools protocol.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   node scripts/lynx-view-check.ts [--chrome <path>]
//
// The element's behaviour is that of web-core's `LynxView.ts`, so each
// assertion states an observable behaviour of that file: definition and the
// duplicate-definition error, attribute and property reflection, the
// `"false"` removal, property upgrade, the one render per task, the wait for
// a factory registered late, the dispose order, the cached native-module
// calls, the forwarding of each method to the instance with web-core's
// argument shapes, `reload()`, the inspector's `reset`, and the
// document-level rules inserted once, ahead of the page's sheets. Where the two
// differ it states this package's: rules in `injectStyleRules` are not applied
// and a render that finds some warns once.
//
// The runtime module the entry imports dynamically is mapped, through an
// import map, to a module that exports nothing, so the fake factory is the
// only one registered; `runtime-check.ts` checks the real runtime.
//
// A second page loads this client, with its real runtime, beside the built
// client of `@lynx-js/web-core`, and shows a compiled card of
// `web-core-wasm-fixtures` in an element of each.
//
// Nothing but Node and Chrome: a static server and `chrome.ts`'s DevTools
// client.

import path from 'node:path';

import {
  check,
  evaluate,
  lynxViewTag,
  mouse,
  type Point,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';

const webPlatform = path.resolve(import.meta.dirname, '../..');
const webCoreClient = path.join(webPlatform, 'web-core/dist/client_prod');
const CARD = '/basic-bindtap.web.bundle';
const INJECT_WARNING =
  `[${lynxViewTag}] this runtime does not apply injectStyleRules`;

/** A page with web-core's client and this one, and a view of each. */
const bothPage = `<!doctype html>
<html><head><meta charset="utf-8">
<link rel="stylesheet" href="/web-core/static/css/client.css">
<style>body { margin: 0 } lynx-view, ${lynxViewTag} { position: absolute; top: 0; width: 200px; height: 200px } ${lynxViewTag} { left: 300px }</style>
</head>
<body>
<script type="module">
window.consoleErrors = []
const originalError = console.error
console.error = (...args) => {
  window.consoleErrors.push(args.map(String).join(' '))
  originalError(...args)
}
window.consoleWarnings = []
const originalWarn = console.warn
console.warn = (...args) => {
  window.consoleWarnings.push(args.map(String).join(' '))
  originalWarn(...args)
}
await import('/web-core/static/js/client.js')
await import('/dist/client/index.js')
for (const tag of ['lynx-view', '${lynxViewTag}']) {
  const view = document.createElement(tag)
  view.url = '${CARD}'
  if (tag === '${lynxViewTag}') {
    view.injectStyleRules = [
      '#target { background-color: rgb(1, 2, 3) !important }',
      '#target { margin-top: 9px !important }',
    ]
  }
  document.body.append(view)
}
window.target = (tag) => document.querySelector(tag).shadowRoot?.getElementById('target')
window.shown = (tag) => {
  const element = target(tag)
  const { x, y, width, height } = element.getBoundingClientRect()
  return [x, y, width, height, getComputedStyle(element).backgroundColor]
}
window.ready = true
</script>
</body></html>`;

const page = `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">{ "imports": { "/dist/runtime/index.js": "/shim/runtime.js" } }</script>
<style>${lynxViewTag} { width: 100px; container-type: normal }</style>
</head>
<body>
<script type="module">
window.consoleErrors = []
const originalError = console.error
console.error = (...args) => {
  window.consoleErrors.push(args.map(String).join(' '))
  originalError(...args)
}
window.consoleWarnings = []
const originalWarn = console.warn
console.warn = (...args) => {
  window.consoleWarnings.push(args.map(String).join(' '))
  originalWarn(...args)
}
window.settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
window.log = []
window.inits = []
window.instances = []
window.slowFactory = false
let count = 0
window.fakeFactory = (init) => {
  const id = ++count
  window.inits.push(init)
  window.log.push(['create', id, init.url])
  const page = document.createElement('div')
  page.setAttribute('part', 'page')
  init.shadowRoot.append(page)
  const instance = {
    id,
    updateData(data, processorName) {
      window.log.push(['updateData', id, data, processorName])
      return new Promise((resolve) => setTimeout(() => { window.log.push(['updateData resolved', id]); resolve() }, 10))
    },
    updateGlobalProps(data) { window.log.push(['updateGlobalProps', id, data]); return Promise.resolve() },
    sendGlobalEvent(name, params) { window.log.push(['sendGlobalEvent', id, name, params]) },
    sendDevtoolEvent(type, data) { window.log.push(['sendDevtoolEvent', id, type, data]) },
    sendNativeModuleEvent(moduleName, data) { window.log.push(['sendNativeModuleEvent', id, moduleName, data]) },
    updateI18nResources(data, options) { window.log.push(['updateI18nResources', id, data, options]) },
    dispose() {
      window.log.push(['dispose', id, page.hasAttribute('l-disposed')])
      return new Promise((resolve) => setTimeout(resolve, 5))
    },
  }
  window.instances.push(instance)
  if (window.slowFactory) return new Promise((resolve) => setTimeout(() => resolve(instance), 30))
  return instance
}

const early = document.createElement('${lynxViewTag}')
early.id = 'early'
early.url = 'early.web.bundle'
early.globalProps = { g: 1 }
early.initData = { d: 1 }
early.transformVW = true
early.browserConfig = '{"pixelRatio":2}'
early.isProfiling = true
early.lynxGroupScope = 'page'
document.body.append(early)
window.sheetsBefore = document.adoptedStyleSheets.length

await import('/dist/client/index.js')
window.instanceModule = await import('/dist/client/instance.js')
window.ready = true
</script>
</body></html>`;

type Entry = [string, ...unknown[]];

async function takeLog(): Promise<Entry[]> {
  return evaluate<Entry[]>(
    `(() => { const taken = window.log; window.log = []; return taken })()`,
  );
}

async function run(): Promise<void> {
  // Definition.
  check(
    await evaluate<boolean>(
      `customElements.get('${lynxViewTag}')?.tag === '${lynxViewTag}' && customElements.get('${lynxViewTag}').lynxViewCount === 0`,
    ),
    'the element is defined with the statics tag and lynxViewCount',
  );
  same(
    await evaluate(`customElements.get('${lynxViewTag}').observedAttributes`),
    [
      'url',
      'src',
      'global-props',
      'init-data',
      'data',
      'browser-config',
      'transform-vw',
      'transform-vh',
      'transform-rem',
      'transform-sp',
      'mouse-drag-scroll',
    ],
    'observedAttributes',
  );
  check(
    (await evaluate<string[]>(`consoleErrors`)).length === 0,
    'no error on the first definition',
  );
  await evaluate(`import('/dist/client/lynx-view.js?again')`);
  same(await evaluate(`consoleErrors`), [
    `[${lynxViewTag}] has already been defined`,
  ], 'a second evaluation logs the duplicate definition');

  // Document-level rules: one <style>, the first child of <head>, ahead of
  // the page's own sheets. A second evaluation of the entry, and a copy of
  // the module loaded under another URL, find it and add none.
  await evaluate(`import('/dist/client/index.js?again')`);
  await evaluate(
    `import('/dist/client/document-style.js?copy').then((m) => m.installLynxViewDocumentStyle())`,
  );
  same(
    await evaluate(`(() => {
      const styles = document.querySelectorAll('style[data-lynx-view-document-style]')
      return [styles.length, document.head.firstElementChild === styles[0], styles[0]?.textContent.includes('--rpx-unit: calc(1cqw / 7.5)')]
    })()`),
    [1, true, true],
    'the document-level rules are one <style>, the first child of <head>, inserted once',
  );
  check(
    (await evaluate<number>(
      `document.adoptedStyleSheets.length - sheetsBefore`,
    )) === 0,
    'the entry adopts no sheet into the document',
  );
  same(
    await evaluate(`(() => {
      const plain = document.createElement('${lynxViewTag}')
      plain.style.display = 'block'
      const vh = document.createElement('${lynxViewTag}')
      vh.setAttribute('transform-vh', '')
      document.body.append(plain, vh)
      const answer = [plain.getBoundingClientRect().width, getComputedStyle(plain).containerType, getComputedStyle(vh).containerType]
      plain.remove()
      vh.remove()
      return answer
    })()`),
    [100, 'normal', 'size'],
    'a page rule of equal specificity wins over the package rules, and one of lower specificity loses',
  );
  check(
    (await evaluate<string>(
      `(() => { const v = document.createElement('${lynxViewTag}'); document.body.append(v); const d = getComputedStyle(v).display + '/' + getComputedStyle(v).containerName; v.remove(); return d })()`,
    ))
      === 'none/lynx-view',
    'the document sheet styles the host of a view',
  );
  await takeLog();

  // Properties set before the definition survive the upgrade; a view
  // connected before the factory exists waits for it.
  await evaluate(`settle()`);
  same(await takeLog(), [], 'no instance before a factory is registered');
  check(
    await evaluate<boolean>(
      `early.shadowRoot !== null && early.shadowRoot.mode === 'open'`,
    ),
    'render attached an open shadow root',
  );
  same(
    await evaluate(
      `[early.url, early.globalProps, early.initData, early.transformVW, early.getAttribute('transform-vw'), early.browserConfig, early.isProfiling, early.getAttribute('is-profiling'), early.lynxGroupScope, early.getAttribute('lynx-group-scope'), Object.prototype.hasOwnProperty.call(early, 'url')]`,
    ),
    [
      'early.web.bundle',
      { g: 1 },
      { d: 1 },
      true,
      '',
      { pixelRatio: 2 },
      true,
      '',
      'page',
      'page',
      false,
    ],
    'upgraded properties',
  );
  await evaluate(`instanceModule.setLynxViewInstanceFactory(fakeFactory)`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['create', 1, 'early.web.bundle']],
    'the waiting view renders once the factory is set',
  );
  same(
    await evaluate(`(() => { const i = inits[0]; return {
      host: i.host === early, shadowRoot: i.shadowRoot === early.shadowRoot, url: i.url, initData: i.initData, globalProps: i.globalProps,
      lynxGroupId: i.lynxGroupId ?? null, lynxGroupScope: i.lynxGroupScope, nativeModulesMap: i.nativeModulesMap ?? null,
      nativeModulesInitData: i.nativeModulesInitData ?? null, napiModulesMap: i.napiModulesMap ?? null, initI18nResources: i.initI18nResources,
      transformVW: i.transformVW, transformVH: i.transformVH, transformREM: i.transformREM, transformSP: i.transformSP, mouseDragScroll: i.mouseDragScroll,
      browserConfig: i.browserConfig, isProfiling: i.isProfiling, ssr: i.ssr, keys: Object.keys(i).length } })()`),
    {
      host: true,
      shadowRoot: true,
      url: 'early.web.bundle',
      initData: { d: 1 },
      globalProps: { g: 1 },
      lynxGroupId: null,
      lynxGroupScope: 'page',
      nativeModulesMap: null,
      nativeModulesInitData: null,
      napiModulesMap: null,
      initI18nResources: [],
      transformVW: true,
      transformVH: false,
      transformREM: false,
      transformSP: false,
      mouseDragScroll: false,
      browserConfig: { pixelRatio: 2 },
      isProfiling: true,
      ssr: false,
      keys: 19,
    },
    'init of the early view',
  );
  await evaluate(`early.remove()`);
  await evaluate(`settle()`);
  await takeLog();

  // Attribute to property.
  same(
    await evaluate(`(() => {
      const v = document.createElement('${lynxViewTag}')
      const out = {}
      v.setAttribute('url', 'u1'); out.url = v.url
      v.setAttribute('src', 's1'); out.src = [v.src, v.url]
      v.setAttribute('global-props', '{"a":1}'); out.globalProps = v.globalProps
      v.setAttribute('init-data', '{"b":2}'); out.initData = v.initData
      v.setAttribute('data', '{"c":3}'); out.data = [v.data, v.initData]
      v.setAttribute('browser-config', '{"pixelWidth":5}'); out.browserConfig = v.browserConfig
      for (const [attr, prop] of [['transform-vw', 'transformVW'], ['transform-vh', 'transformVH'], ['transform-rem', 'transformREM'], ['transform-sp', 'transformSP'], ['mouse-drag-scroll', 'mouseDragScroll']]) {
        v.setAttribute(attr, ''); out[prop] = v[prop]
      }
      v.setAttribute('is-profiling', ''); out.isProfiling = v.isProfiling
      v.setAttribute('lynx-group-id', '7'); out.lynxGroupId = v.lynxGroupId
      v.setAttribute('lynx-group-scope', 'page'); out.lynxGroupScope = v.lynxGroupScope
      v.removeAttribute('global-props'); out.globalPropsRemoved = v.globalProps
      v.removeAttribute('init-data'); out.initDataRemoved = v.initData
      v.removeAttribute('url'); out.urlRemoved = v.url ?? null
      v.removeAttribute('lynx-group-id'); out.groupRemoved = v.lynxGroupId ?? null
      v.removeAttribute('lynx-group-scope'); out.scopeRemoved = v.lynxGroupScope
      return out
    })()`),
    {
      url: 'u1',
      src: ['s1', 's1'],
      globalProps: { a: 1 },
      initData: { b: 2 },
      data: [{ c: 3 }, { c: 3 }],
      browserConfig: { pixelWidth: 5 },
      transformVW: true,
      transformVH: true,
      transformREM: true,
      transformSP: true,
      mouseDragScroll: true,
      isProfiling: true,
      lynxGroupId: 7,
      lynxGroupScope: 'page',
      globalPropsRemoved: {},
      initDataRemoved: {},
      urlRemoved: null,
      groupRemoved: null,
      scopeRemoved: 'document',
    },
    'attribute to property',
  );

  // Property to attribute, and the "false" removal.
  same(
    await evaluate(`(() => {
      const v = document.createElement('${lynxViewTag}')
      const out = {}
      for (const [attr, prop] of [['transform-vw', 'transformVW'], ['transform-vh', 'transformVH'], ['transform-rem', 'transformREM'], ['transform-sp', 'transformSP'], ['mouse-drag-scroll', 'mouseDragScroll'], ['is-profiling', 'isProfiling']]) {
        v[prop] = true; const on = v.getAttribute(attr)
        v[prop] = false; out[prop] = [on, v.getAttribute(attr)]
      }
      v.lynxGroupId = 3; out.lynxGroupId = v.getAttribute('lynx-group-id')
      v.lynxGroupId = undefined; out.lynxGroupIdRemoved = v.getAttribute('lynx-group-id')
      v.lynxGroupScope = 'page'; out.lynxGroupScope = v.getAttribute('lynx-group-scope')
      v.lynxGroupScope = undefined; out.lynxGroupScopeRemoved = v.getAttribute('lynx-group-scope')
      v.url = 'no-reflect'; out.urlAttribute = v.getAttribute('url')
      v.setAttribute('transform-vw', ''); v.setAttribute('transform-vw', 'false'); out.falseRemoves = [v.hasAttribute('transform-vw'), v.transformVW]
      v.setAttribute('is-profiling', ''); v.setAttribute('is-profiling', 'false'); out.falseRemovesProfiling = [v.hasAttribute('is-profiling'), v.isProfiling]
      v.setAttribute('title', 'false'); out.falseRemovesAny = v.hasAttribute('title')
      return out
    })()`),
    {
      transformVW: ['', null],
      transformVH: ['', null],
      transformREM: ['', null],
      transformSP: ['', null],
      mouseDragScroll: ['', null],
      isProfiling: ['', null],
      lynxGroupId: '3',
      lynxGroupIdRemoved: null,
      lynxGroupScope: 'page',
      lynxGroupScopeRemoved: null,
      urlAttribute: null,
      falseRemoves: [false, false],
      falseRemovesProfiling: [false, false],
      falseRemovesAny: false,
    },
    'property to attribute and the "false" removal',
  );
  same(
    await evaluate(
      `(() => { const v = document.createElement('${lynxViewTag}'); v.browserConfig = 'not json'; return [v.browserConfig ?? null, consoleErrors.at(-1).startsWith('Invalid browser-config')] })()`,
    ),
    [null, true],
    'an invalid browser-config string is reported and ignored',
  );

  // One render per task.
  await evaluate(`(() => {
    window.view = document.createElement('${lynxViewTag}')
    view.injectStyleRules = ['.injected { color: rgb(1, 2, 3) }', '.injected { margin: 1px }']
    view.nativeModulesMap = { M: '/m.js' }
    view.nativeModulesInitData = { M: { k: 1 } }
    view.napiModulesMap = { N: '/n.js' }
    view.initI18nResources = '[{"options":{"locale":"en","channel":"c"},"resource":{"hi":"hello"}}]'
    view.lynxGroupId = 4
    document.body.append(view)
    view.url = 'a.web.bundle'
    view.url = 'a2.web.bundle'
    view.initData = { x: 1 }
    view.globalProps = '{"y":2}'
  })()`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['create', 2, 'a2.web.bundle']],
    'url, initData and globalProps set in one task render once',
  );
  same(
    await evaluate(
      `(() => { const i = inits.at(-1); return [i.initData, i.globalProps, i.nativeModulesMap, i.nativeModulesInitData, i.napiModulesMap, i.initI18nResources[0].resource, i.lynxGroupId] })()`,
    ),
    [{ x: 1 }, { y: 2 }, { M: '/m.js' }, { M: { k: 1 } }, { N: '/n.js' }, {
      hi: 'hello',
    }, 4],
    'init values of the view',
  );
  same(
    await evaluate(
      `[view.injectStyleRules.length, view.shadowRoot.adoptedStyleSheets.length, consoleWarnings]`,
    ),
    [2, 0, [INJECT_WARNING]],
    'injectStyleRules are kept on the element and not adopted, and the render warns once',
  );

  // Forwarding to the instance.
  await evaluate(`(() => {
    view.updateData({ z: 1 }, 'proc', () => window.log.push(['callback']))
    view.updateGlobalProps({ g: 2 })
    view.setAttribute('global-props', '{"g":3}')
    view.sendGlobalEvent('evt', [1, 'two'])
    view.sendDevtoolEvent('type', 'payload')
    view.sendNativeModuleEvent('M', { k: 2 })
    view.updateI18nResources([{ options: { locale: 'fr', channel: 'c' }, resource: {} }], { locale: 'fr', channel: 'c' })
    view.data = '{"w":5}'
  })()`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [
      ['updateData', 2, { z: 1 }, 'proc'],
      ['updateGlobalProps', 2, { g: 2 }],
      ['updateGlobalProps', 2, { g: 3 }],
      ['sendGlobalEvent', 2, 'evt', [1, 'two']],
      ['sendDevtoolEvent', 2, 'type', 'payload'],
      ['sendNativeModuleEvent', 2, 'M', { k: 2 }],
      ['updateI18nResources', 2, [{
        options: { locale: 'fr', channel: 'c' },
        resource: {},
      }], { locale: 'fr', channel: 'c' }],
      ['updateData', 2, { w: 5 }, null],
      ['updateData resolved', 2],
      ['callback'],
      ['updateData resolved', 2],
    ],
    'methods forward with web-core argument shapes; the updateData callback runs after the instance promise',
  );
  same(await evaluate(`[view.initData, view.globalProps]`), [{ w: 5 }, {
    g: 3,
  }], 'element keeps the last data and globalProps');

  // Changing url disposes the old instance before the new one is created.
  await evaluate(`(() => {
    view.shadowRoot.adoptedStyleSheets = [new CSSStyleSheet()]
    view.url = 'b.web.bundle'
  })()`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['dispose', 2, true], ['create', 3, 'b.web.bundle']],
    'url change: dispose (with l-disposed) then create',
  );
  same(
    await evaluate(
      `[view.shadowRoot.adoptedStyleSheets.length, view.shadowRoot.querySelectorAll('[part="page"]').length, consoleWarnings]`,
    ),
    [0, 1, [INJECT_WARNING, INJECT_WARNING]],
    'the shadow root and its adopted sheets were emptied, and the second render warns again',
  );

  // Disconnect and reconnect.
  await evaluate(`view.remove()`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['dispose', 3, true]],
    'disconnect disposes with l-disposed on the page',
  );
  check(
    await evaluate<boolean>(
      `view.shadowRoot.childNodes.length === 0 && view.shadowRoot.adoptedStyleSheets.length === 0`,
    ),
    'disconnect empties the shadow root and its adopted sheets',
  );
  await evaluate(`view.sendGlobalEvent('after', [])`);
  same(await takeLog(), [], 'a disposed view forwards nothing');
  await evaluate(`document.body.append(view)`);
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['create', 4, 'b.web.bundle']],
    'reconnect renders again',
  );

  // An inspector on the view hears of each disposed card, before the next one.
  await evaluate(
    `view.inspector = { reset: (notify) => { window.log.push(['reset', notify]) } }`,
  );

  // reload() removes ssr and renders; ssr at first render is reported and removed.
  await evaluate(`view.setAttribute('ssr', ''); view.reload()`);
  check(
    !(await evaluate<boolean>(`view.hasAttribute('ssr')`)),
    'reload removes ssr',
  );
  await evaluate(`settle()`);
  same(
    await takeLog(),
    [['dispose', 4, true], ['reset', false], ['create', 5, 'b.web.bundle']],
    'reload disposes, tells the inspector and renders',
  );
  await evaluate(`delete view.inspector`);
  await evaluate(
    `(() => { window.ssrView = document.createElement('${lynxViewTag}'); ssrView.setAttribute('ssr', ''); ssrView.url = 'ssr.web.bundle'; document.body.append(ssrView) })()`,
  );
  await evaluate(`settle()`);
  same(await takeLog(), [['create', 6, 'ssr.web.bundle']], 'ssr view renders');
  same(await evaluate(`[inits.at(-1).ssr, ssrView.hasAttribute('ssr')]`), [
    true,
    false,
  ], 'ssr is reported to the factory and removed');
  await evaluate(`ssrView.remove()`);
  await evaluate(`settle()`);
  await takeLog();

  // A view disconnected while its factory is pending disposes the instance.
  await evaluate(
    `slowFactory = true; window.pending = document.createElement('${lynxViewTag}'); pending.url = 'p.web.bundle'; document.body.append(pending)`,
  );
  await evaluate(`settle(10)`);
  await evaluate(`pending.remove()`);
  await evaluate(`settle(60)`);
  same(
    await takeLog(),
    [['create', 7, 'p.web.bundle'], ['dispose', 7, true]],
    'an instance that arrives after disconnect is disposed',
  );
  await evaluate(`slowFactory = false`);

  // Native module calls made before a handler is assigned.
  same(
    await evaluate(`(async () => {
      const v = document.createElement('${lynxViewTag}')
      const first = v.onNativeModulesCall('m1', { a: 1 }, 'Mod')
      const second = v.onNativeModulesCall('m2', { a: 2 }, 'Mod')
      v.onNativeModulesCall = (name, data, moduleName) => name + ':' + moduleName + ':' + data.a
      return [await first, await second, v.onNativeModulesCall('m3', { a: 3 }, 'X')]
    })()`),
    ['m1:Mod:1', 'm2:Mod:2', 'm3:X:3'],
    'cached native module calls resolve once a handler is assigned',
  );

  await bothRuntimes();
}

/** Last, because it leaves the page the other statements read. */
async function bothRuntimes(): Promise<void> {
  const origin = await evaluate<string>('location.origin');
  await session.send('Page.navigate', { url: `${origin}/both` });
  await waitFor('window.ready === true', 'both clients');
  const views: [tag: string, x: number][] = [['lynx-view', 0], [
    lynxViewTag,
    300,
  ]];
  for (const [tag, x] of views) {
    const color = (value: string): string =>
      `target('${tag}') != null && shown('${tag}')[4] === '${value}'`;
    if (
      !(await waitFor(color('rgb(255, 192, 203)'), `the card of <${tag}>`))
    ) continue;
    same(
      await evaluate(`shown('${tag}')`),
      [x, 0, 100, 100, 'rgb(255, 192, 203)'],
      `with both clients in the page, <${tag}> shows its card`,
    );
    const at: Point = { x: x + 50, y: 50 };
    await mouse('mousePressed', at);
    await mouse('mouseReleased', at);
    await waitFor(color('rgb(0, 128, 0)'), `the tap on the card of <${tag}>`);
  }
  same(
    await evaluate(
      `[customElements.get('lynx-view') !== customElements.get('${lynxViewTag}'), consoleErrors]`,
    ),
    [true, []],
    'each client defines its own element and none reports an error',
  );
  same(
    await evaluate(
      `consoleWarnings.filter((text) => text.includes('injectStyleRules'))`,
    ),
    [INJECT_WARNING],
    `<${lynxViewTag}> showed its card without its injectStyleRules and warned once`,
  );
}

await runCheckPage({
  name: 'lynx-view check',
  needs: ['client/index.js'],
  html: page,
  serve: ({ pathname }) => {
    if (pathname === '/shim/runtime.js') {
      return { text: 'export {}\n', type: 'text/javascript; charset=utf-8' };
    }
    if (pathname === '/both') {
      return { text: bothPage, type: 'text/html; charset=utf-8' };
    }
    if (pathname === CARD) {
      return {
        file: path.join(
          webPlatform,
          'web-core-wasm-fixtures/dist/web-core-e2e',
          CARD,
        ),
      };
    }
    if (pathname.startsWith('/web-core/')) {
      return {
        file: path.join(webCoreClient, pathname.slice('/web-core/'.length)),
      };
    }
    return undefined;
  },
  run,
});

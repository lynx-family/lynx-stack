// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks `ts/runtime/web-view.ts` in headless Chrome: the events of the
// `<iframe>` (loads, messages of its own page and of no other), its
// attributes, `reload`, what it states against Chrome's own sheet, and that
// it ends with its node.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/web-view-check.ts [--chrome <path>]

import { evaluate, runCheckPage, same, waitFor } from './chrome-check.ts';

const page =
  `<!doctype html><script>parent.postMessage({ type: 'greeting', list: [1, 2] }, '*')</script>`;
let served = 0;

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import { WebView } from '/dist/runtime/web-view.js'
import { engineLayoutSheet } from '/dist/engine-layout.js'
window.stated = () => { const host = document.body.appendChild(document.createElement('div')); const root = host.attachShadow({ mode: 'open' }); root.adoptedStyleSheets = [engineLayoutSheet()]; const s = getComputedStyle(root.appendChild(document.createElement('iframe'))); return [s.borderTopWidth, s.borderTopStyle, s.overflow, s.overflowClipMargin] }
window.events = []
window.make = () => { window.frame = document.createElement('iframe'); return new WebView(frame, (name, detail, bubbles) => events.push([name, detail, bubbles])) }
window.settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms))
window.names = () => events.map(([name]) => name)
window.ready = true
</script>`;

async function run(): Promise<void> {
  await evaluate(
    `(window.view = make(), document.body.append(frame), settle().then(() => { frame.remove(); view.dispose() }))`,
  );
  same(await evaluate(`events`), [], 'a frame without a page loads nothing');
  await evaluate(
    `void (window.view = make(), view.parameterChanged('src', '/frame.html'), document.body.append(frame))`,
  );
  await waitFor(
    `names().includes('bindload') && names().includes('bindmessage')`,
    'the page of the src',
  );
  const url = await evaluate<string>(`location.origin + '/frame.html'`);
  same(await evaluate(`events.filter(([name]) => name.endsWith('message'))`), [
    ['message', {
      msg: { type: 'greeting', list: [1, 2] },
      data: { type: 'greeting', list: [1, 2] },
    }, true],
    ['bindmessage', { msg: { type: 'greeting', list: [1, 2] } }, true],
  ], 'the frame\'s message, under both names');
  same(
    await evaluate(`events.filter(([name]) => name.endsWith('load'))`),
    [['load', { url }, true], ['bindload', { url }, true]],
    'one load, with the absolute URL, under both names',
  );

  await evaluate(
    `(events.length = 0, void window.postMessage('own', '*'), settle())`,
  );
  same(
    await evaluate(`events`),
    [],
    'a message of the page itself is not the frame\'s',
  );

  await evaluate(`view.methods.reload({})`);
  await waitFor(`names().includes('bindload')`, 'the reload');
  same(served, 2, 'reload asks for the page again');
  same(
    await evaluate(`Object.keys(view.methods)`),
    ['reload'],
    'the UI methods',
  );

  await evaluate(
    `(events.length = 0, view.parameterChanged('html', '<script>parent.postMessage("from html", "*")</' + 'script>'))`,
  );
  await waitFor(
    `names().includes('message') && names().includes('load')`,
    'the page of the html',
  );
  same(
    await evaluate(`events.find(([name]) => name === 'message')[1].msg`),
    'from html',
    'html is shown in place of src',
  );
  await evaluate(`(events.length = 0, view.parameterChanged('html', 'false'))`);
  await waitFor(`names().includes('message')`, 'the src again');
  same(
    await evaluate(`[frame.hasAttribute('srcdoc'), frame.getAttribute('src')]`),
    [false, url],
    'the text false is no html',
  );
  await evaluate(
    `(view.parameterChanged('src', null), view.parameterChanged('class', 'x'))`,
  );
  same(
    await evaluate(`[frame.hasAttribute('src'), frame.hasAttribute('class')]`),
    [false, false],
    'src is taken away and no other attribute is the frame\'s',
  );

  same(
    await evaluate(`(() => {
      const [frame, plain] = ['iframe', 'x-plain'].map((tag) => document.body.appendChild(document.createElement(tag)))
      const [a, b] = [frame, plain].map((e) => getComputedStyle(e))
      const found = [...a].filter((name) => a.getPropertyValue(name) !== b.getPropertyValue(name) && !/^(width|height|inline-size|block-size|perspective-origin|transform-origin|overflow-(block|inline)|border-(block|inline)-.*)$/.test(name)).map((name) => name + ': ' + a.getPropertyValue(name))
      frame.remove(), plain.remove()
      return found.sort()
    })()`),
    ['bottom', 'left', 'right', 'top'].flatMap((
      side,
    ) => [`border-${side}-style: inset`, `border-${side}-width: 2px`]).concat([
      'overflow-clip-margin: content-box',
      'overflow-x: clip',
      'overflow-y: clip',
    ]),
    'Chrome\'s own rules for an <iframe>',
  );
  same(
    await evaluate(`stated()`),
    ['0px', 'solid', 'clip', 'content-box'],
    'what the view\'s sheet states',
  );

  await evaluate(
    `(async () => { events.length = 0; view.dispose(); frame.contentWindow.parent.postMessage('x', '*'); frame.remove(); await settle() })()`,
  );
  same(await evaluate(`events`), [], 'a disposed view reports nothing');
}

await runCheckPage({
  name: 'web view check',
  needs: ['runtime/web-view.js'],
  html,
  serve: (url) => {
    if (url.pathname !== '/frame.html') return undefined;
    served += 1;
    return { text: page, type: 'text/html; charset=utf-8' };
  },
  run,
});

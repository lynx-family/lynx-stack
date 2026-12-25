// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createContext, runInContext, runInNewContext } from 'node:vm';

import { expect, rstest, test } from '@rstest/core';

import { parseLynxXML, parseLynxXMLResources } from '@lynx-js/lynx-xml/parser';
import {
  groupLynxXMLResources,
  mergeLynxXMLScripts,
} from '@lynx-js/lynx-xml/transform';

import { transformIslandPage } from '../lib/rsbuild/page.js';
import {
  transformIslandResources,
  transformIslandScript,
} from '../lib/rsbuild/runtime-scripts.js';

test('the same runtime fixture works on a standalone page with the installed IIFE', async () => {
  const source = await readFile(
    new URL('./fixtures/runtime.lynxml', import.meta.url),
    'utf8',
  );
  const doc = parseLynxXMLResources(source);
  if (!doc.success || !doc.page) throw new Error('Expected a runtime page');
  const root = {};
  const label = {};
  const host = createContext({
    lynx: {},
    __GetPageElement: () => root,
    __GetElementUniqueID: node => node === root ? 7 : 42,
    __SetClasses: (node, value) => node.className = value,
    __GetChildren: node => node === root ? [label] : [],
    __SetAttribute: (node, name, value) => node[name] = value,
  });
  const runtimeFile = createRequire(import.meta.url).resolve(
    '@lynx-js/lynx-runtime/iife/mts',
  );
  for (const block of doc.resources) {
    if (block.kind !== 'main') continue;
    runInContext(
      block.src ? await readFile(runtimeFile, 'utf8') : block.content,
      host,
    );
  }
  host.renderPage(host.processData({ title: 'initial' }));
  expect(host.getPageData()).toEqual({ title: 'initial', processed: true });
  expect(root.className).toBe('ready-7');
  expect(label.className).toBe('42');
  expect(label.text).toBe('7/1/initial');
  host.updatePage(host.processData({ title: 'updated' }));
  expect(label.text).toBe('7/2/updated');
});

async function loadPage(body, section = 'main') {
  const doc = parseLynxXMLResources(
    `<lynx engine-version="4.2"><page/>${body}</lynx>`,
  );
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  const sections = groupLynxXMLResources(doc.resources);
  const scripts = transformIslandResources(
    sections[section],
    section,
    'card.lynxml',
  );
  const source = mergeLynxXMLScripts(
    scripts.map(block => block.content ?? 'external()'),
  );
  return transformIslandScript(source, section, sections, 'card.lynxml');
}

test('only scopes LynxRuntime and keeps the original host APIs in scripts', async () => {
  const source = await loadPage(`
    <script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/mts.js"/>
    <script thread="main">
      LynxRuntime.onRenderPage(() => globalThis.capture(lynx, __GetPageElement));
    </script>
  `);
  const capture = rstest.fn();
  const host = createContext({
    capture,
    lynx: {},
    __GetPageElement: () => ({}),
    module: { exports: {} },
  });
  const file = createRequire(import.meta.url).resolve(
    '../lib/iife/mts.js',
  );
  runInContext(await readFile(file, 'utf8'), host);
  host.require = rstest.fn(() => host);
  runInContext(source, host);
  expect(host.require).toHaveBeenCalledExactlyOnceWith(file);
  expect(source).not.toContain('__webpack_hash__');
  const renderer = host.module.exports.create();
  renderer.render({ container: {} }, {});
  expect(capture.mock.calls[0][0]).toBe(host.lynx);
  expect(capture.mock.calls[0][1]).toBe(host.__GetPageElement);
  renderer.dispose();
});

test('the two threads share a channel per file regardless of processing order', () => {
  const doc = parseLynxXMLResources(`
    <lynx engine-version="4.2">
      <page/>
      <script thread="main" src="https://cdn.example/@lynx-js/lynx-runtime/dist/iife/mts.js"/>
      <script thread="main">render()</script>
      <script thread="background" src="https://cdn.example/@lynx-js/lynx-runtime@1.0.0/dist/iife/bts.js"/>
      <script thread="background">listen()</script>
    </lynx>
  `);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  const sections = groupLynxXMLResources(doc.resources);
  for (const resource of doc.resources) Object.freeze(resource);
  for (const scripts of Object.values(sections)) Object.freeze(scripts);
  function channel(thread, file) {
    const blocks = transformIslandResources(sections[thread], thread, file);
    expect(blocks).toEqual(sections[thread].slice(1));
    const script = transformIslandScript(
      blocks[0].content,
      thread,
      sections,
      file,
    );
    const factory = rstest.fn();
    runInNewContext(script, {
      module: { exports: {} },
      require: () => ({ LynxIslandRuntime: factory }),
      __webpack_hash__: 'build',
    });
    return factory.mock.calls[0][1];
  }
  const background = channel('background', 'card.lynxml');
  expect(background).toMatch(/^@lynx-js\/islands:[a-f0-9]+:build$/);
  expect(channel('main', 'card.lynxml')).toBe(background);
  expect(channel('main', 'other.lynxml')).not.toBe(background);
});

test('only claims pages with the main-thread runtime package script first', async () => {
  const src = 'https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/mts.js';
  const runtime = `<script thread="main" src="${src}"/>`;
  const inline = '<script thread="main">draw()</script>';
  const bts = runtime.replace('main', 'background').replace('mts.js', 'bts.js');
  await expect(loadPage(bts, 'background')).rejects.toThrow(
    'requires a main-thread runtime',
  );
  await expect(loadPage(runtime + inline)).resolves.toContain(
    'function (LynxRuntime) {\ndraw()\n}',
  );
  const main = await loadPage(runtime + bts);
  const background = await loadPage(runtime + bts, 'background');
  expect(background).not.toContain('module.exports');
  expect(main).toContain('module.exports.create');
  expect(background).toContain('__webpack_hash__');
  expect(main.slice(main.indexOf('@lynx-js/islands:'))).toBe(
    background.slice(background.indexOf('@lynx-js/islands:')),
  );
  for (
    const other of [
      src.replace('mts.js', 'bts.js'),
      src.replace('lynx-runtime', 'lynx-runtime-extra'),
      src.replace('/iife', ''),
      'https://example.org/mts.js',
      'https://example.org/other.js?url=' + src,
    ]
  ) {
    await expect(loadPage(runtime.replace(src, other) + inline))
      .resolves.toBe('external()\n;\ndraw()');
  }
  await expect(loadPage(inline + runtime)).rejects.toThrow(
    'first synchronous',
  );
  await expect(loadPage(runtime.replace(' src=', ' async src=')))
    .rejects.toThrow('first synchronous');
  const versioned = runtime.replace('lynx-runtime/', 'lynx-runtime@1.2.3/');
  await expect(loadPage(runtime + versioned)).rejects.toThrow(
    'duplicate runtime',
  );
});

function compile(source) {
  const doc = parseLynxXML(source);
  if (!doc.success || !doc.page) throw new Error('Expected a declarative page');
  return transformIslandPage(
    doc.page,
    doc.mainThreadScript ?? '',
    'card.lynxml',
  );
}

test.each([
  'module.exports.marker = true;',
  'module.exports.create = null;',
  'if (enabled) registerIsland(makeRenderer);',
])('checks the actual factory at module evaluation for %s', script => {
  const output = compile(
    `<lynx engine-version="4.2"><page/><script thread="main">${script}</script></lynx>`,
  );
  expect(() =>
    runInNewContext(output, { enabled: false, module: { exports: {} } })
  ).toThrow('LynXML Island <page> requires a create function');
});

test('accepts a dynamically assigned factory', () => {
  const output = compile(
    `<lynx engine-version="4.2"><page/><script thread="main">
      Object.assign(module.exports, { create: makeRenderer });
    </script></lynx>`,
  );
  const entry = {};
  runInNewContext(output, {
    module: { exports: entry },
    makeRenderer: () => ({}),
  });
  expect(entry.create().render).toBeTypeOf('function');
});

test('the standalone counter renders into the existing declarative page', async () => {
  const file = new URL(
    '../../../examples/lynxml-external/xml/counter.lynxml',
    import.meta.url,
  );
  const doc = parseLynxXML(await readFile(file, 'utf8'));
  if (!doc.success || !doc.page || !doc.mainThreadScript) {
    throw new Error('Expected the declarative counter and its preview script');
  }
  const page = {};
  const label = {};
  const append = rstest.fn();
  const listen = rstest.fn();
  runInNewContext(doc.mainThreadScript, {
    lynx: { getEngine: () => ({ addEventListener: listen }) },
    __GetPageElement: () => page,
    __GetChildren: (root) => root === page ? [label] : [],
    __CreateRawText: (text) => text,
    __AppendElement: append,
  });
  expect(append).not.toHaveBeenCalled();
  const [event, render] = listen.mock.calls[0];
  expect(event).toBe('__RenderPage');
  render();
  expect(append).toHaveBeenCalledExactlyOnceWith(label, '0');
});

test('a direct factory gets an instance root without modifying the host context', () => {
  const source = `<lynx engine-version="4.2"><page/><script thread="main">
    module.exports.create = makeRenderer;
  </script></lynx>`;
  const output = compile(source);
  const root = { id: 1 };
  const host = Object.freeze({
    pageId: 7,
    container: { id: 2 },
    emit: rstest.fn(),
  });
  const props = { count: 1 };
  const append = rstest.fn();
  const remove = rstest.fn();
  const createView = rstest.fn(() => root);
  const renderer = Object.freeze({
    render: rstest.fn(() => {
      expect(append).toHaveBeenCalledExactlyOnceWith(host.container, root);
    }),
    update: rstest.fn(),
    onBackgroundReady: rstest.fn(),
    dispose: rstest.fn(),
  });
  const makeRenderer = rstest.fn(() => renderer);
  const entry = {};
  runInNewContext(output, {
    module: { exports: entry },
    makeRenderer,
    __CreateView: createView,
    __AppendElement: append,
    __GetParent: () => host.container,
    __ElementIsEqual: (a, b) => a === b,
    __RemoveElement: remove,
  });
  expect(Object.keys(entry)).toEqual(['create']);
  const instance = entry.create();
  expect(makeRenderer.mock.calls).toEqual([[]]);
  expect(makeRenderer.mock.contexts[0]).toBe(entry);
  expect(createView).not.toHaveBeenCalled();
  instance.render(host, props);
  expect(renderer.render).toHaveBeenCalledExactlyOnceWith(
    { ...host, root },
    props,
  );
  expect(host).not.toHaveProperty('root');
  instance.update(props);
  instance.onBackgroundReady(props);
  instance.dispose();
  expect(createView).toHaveBeenCalledExactlyOnceWith(host.pageId);
  expect(renderer.update).toHaveBeenCalledExactlyOnceWith(props);
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(props);
  expect(renderer.dispose.mock.calls).toEqual([[]]);
  expect(remove).toHaveBeenCalledExactlyOnceWith(host.container, root);
  for (const method of Object.values(renderer)) {
    expect(method.mock.contexts[0]).toBe(renderer);
  }
});

test.each(['removed', 'moved', 'same native parent'])(
  'checks ownership after user cleanup: %s',
  state => {
    const source = `<lynx engine-version="4.2"><page/><script thread="main">
      module.exports.create = () => ({ dispose: cleanup });
    </script></lynx>`;
    const root = {};
    const host = { pageId: 7, container: { id: 1 } };
    let parent;
    const remove = rstest.fn();
    const entry = {};
    runInNewContext(compile(source), {
      module: { exports: entry },
      __CreateView: () => root,
      __AppendElement: () => {
        parent = host.container;
      },
      __GetParent: () => parent,
      __ElementIsEqual: (a, b) => a.id === b.id,
      __RemoveElement: remove,
      cleanup() {
        parent = state === 'removed'
          ? undefined
          : { id: state === 'moved' ? 2 : 1 };
      },
    });
    const instance = entry.create();
    instance.render(host);
    instance.dispose();
    if (state === 'same native parent') {
      expect(remove).toHaveBeenCalledExactlyOnceWith(host.container, root);
    } else {
      expect(remove).not.toHaveBeenCalled();
    }
  },
);

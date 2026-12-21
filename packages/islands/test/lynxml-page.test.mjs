// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

import { expect, rstest, test } from '@rstest/core';

import { parseLynxXML } from '@lynx-js/lynx-xml/parser';

import { transformIslandPage } from '../lib/rsbuild/page.js';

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

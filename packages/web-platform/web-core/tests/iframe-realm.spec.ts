// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import { resolveObjectURL } from 'node:buffer';
import { afterEach, describe, expect, rstest, test } from '@rstest/core';
import { JSDOM } from 'jsdom';
import { createIFrameRealm } from '../ts/client/mainthread/createIFrameRealm.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { encode, type TasmJSONInfo } from '../ts/encode/index.js';

// Importing the worker script registers its message handler.
await import('../ts/client/decodeWorker/decode.worker.js');
const { templateManager } = await import(
  '../ts/client/mainthread/TemplateManager.js'
);

const windows: JSDOM[] = [];

afterEach(() => {
  rstest.unstubAllGlobals();
  for (const dom of windows.splice(0)) dom.window.close();
});

async function createRealm(scripts: Record<string, string>) {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });
  windows.push(dom);
  rstest.stubGlobal('document', dom.window.document);
  rstest.stubGlobal(
    'addEventListener',
    dom.window.addEventListener.bind(dom.window),
  );
  rstest.stubGlobal(
    'removeEventListener',
    dom.window.removeEventListener.bind(dom.window),
  );
  rstest.stubGlobal(
    'XMLHttpRequest',
    class {
      status = 200;
      responseText = '';
      open(_method: string, url: string) {
        if (!(url in scripts)) throw new Error('Missing script');
        this.responseText = scripts[url]!;
      }
      send() {}
    },
  );
  const pending = createIFrameRealm(dom.window.document.body);
  const iframe = dom.window.document.querySelector('iframe')!;
  dom.window.dispatchEvent(
    new dom.window.MessageEvent('message', {
      data: 'lynx:mtsready',
      source: iframe.contentWindow,
    }),
  );
  const realm = await pending;
  Object.assign(realm.globalWindow, {
    loadDependency: realm.loadScriptSync,
    XMLHttpRequest: globalThis.XMLHttpRequest,
  });
  return realm;
}

describe('iframe script exports', () => {
  test('keeps parent exports across nested loads', async () => {
    const source = `(function(module) {
      const child = loadDependency('shared');
      module.exports = { value: child.value, child };
    })(module);`;
    const realm = await createRealm({
      root: source,
      shared: '(function(module) { module.exports = { value: 42 }; })(module);',
    });
    const sentinel = { exports: { previous: true } };
    realm.globalWindow.module = sentinel;
    const result = realm.loadScriptSync('root');
    expect(result).toEqual({ value: 42, child: { value: 42 } });
    expect(realm.globalWindow.module).toBe(sentinel);
  });

  test('returns an async entry export after it synchronously loads a dependency', async () => {
    const realm = await createRealm({ shared: 'module.exports = 42;' });
    const pending = realm.loadScript('https://example.test/root.js');
    realm.globalWindow.eval(`(function(module) {
      module.exports = { value: loadDependency('shared') };
    })(module);`);
    realm.globalWindow.document.querySelector('script[src]')!.dispatchEvent(
      new realm.globalWindow.Event('load'),
    );
    expect(await pending).toEqual({ value: 42 });
  });

  test('keeps concurrent async entries separate when one loads a dependency', async () => {
    const realm = await createRealm({ shared: 'module.exports = 42;' });
    const first = realm.loadScript('https://example.test/first.js');
    const second = realm.loadScript('https://example.test/second.js');
    const scripts = realm.globalWindow.document.querySelectorAll('script[src]');
    realm.globalWindow.eval(`(function(module) {
      module.exports = { value: loadDependency('shared') };
    })(module);`);
    scripts[0]!.dispatchEvent(new realm.globalWindow.Event('load'));
    realm.globalWindow.eval('module.exports = "second";');
    scripts[1]!.dispatchEvent(new realm.globalWindow.Event('load'));
    expect(await first).toEqual({ value: 42 });
    expect(await second).toBe('second');
  });

  test('preserves outer exports when a dependency fails, and allows a later load', async () => {
    const realm = await createRealm({
      root: `try { loadDependency('missing'); } catch {}
        module.exports = 'recovered';`,
      next: `module.exports = 'next';`,
    });
    expect(realm.loadScriptSync('root')).toBe('recovered');
    expect(realm.loadScriptSync('next')).toBe('next');
  });
});

/** Loads a bundle in the worker and returns the main thread scripts it wrote. */
async function loadChunks(
  url: string,
  bundle: string | Uint8Array,
  overrideConfig: Record<string, string>,
): Promise<Record<string, string>> {
  rstest.stubGlobal(
    'fetch',
    async () => new Response(bundle as unknown as BodyInit),
  );
  await templateManager.fetchBundle(
    url,
    Promise.resolve({
      onPageConfigReady() {},
      onStyleInfoReady() {},
      onMTSScriptsLoaded() {},
      onBTSScriptsLoaded() {},
      backgroundThread: { markTiming() {} },
    } as unknown as LynxViewInstance),
    document.createElement('div'),
    false,
    false,
    false,
    false,
    overrideConfig,
  );
  const scripts: Record<string, string> = {};
  const chunkUrls = templateManager.getBundle(url)!.lepusCode!;
  for (const [name, chunkUrl] of Object.entries(chunkUrls)) {
    scripts[name] = await resolveObjectURL(chunkUrl)!.text();
  }
  return scripts;
}

function createLazyBundle(lepusCode: Record<string, string>): TasmJSONInfo {
  return {
    styleInfo: {},
    manifest: {},
    cardType: 'react',
    appType: 'DynamicComponent',
    pageConfig: {},
    lepusCode,
    customSections: {},
    elementTemplates: {},
  };
}

describe('main thread chunk of a lazy bundle loaded with __QueryComponent', () => {
  const formats = [
    ['binary', encode],
    ['JSON', (tasm: TasmJSONInfo) => JSON.stringify(tasm)],
  ] as const;

  async function run(format: string, bundle: string | Uint8Array) {
    const url = `http://example.com/query-${format}-${bundle.length}.bundle`;
    // The override of `LynxViewInstance.queryComponent`.
    const realm = await createRealm(
      await loadChunks(url, bundle, {
        enableCSSSelector: 'true',
        isLazy: 'true',
      }),
    );
    const errors: string[] = [];
    realm.globalWindow.addEventListener('error', event => {
      errors.push(event.message);
      event.preventDefault();
    });
    return { result: realm.loadScriptSync('root'), errors };
  }

  test.each(formats)(
    'an empty chunk of a %s bundle runs without an error',
    async (format, toBundle) => {
      expect(await run(format, toBundle(createLazyBundle({ root: '' }))))
        .toEqual({ result: undefined, errors: [] });
    },
  );

  test.each(formats)(
    'a chunk of a %s bundle gives its value',
    async (format, toBundle) => {
      const bundle = createLazyBundle({ root: '({ value: 42 })' });
      expect(await run(format, toBundle(bundle)))
        .toEqual({ result: { value: 42 }, errors: [] });
    },
  );
});

describe('main thread chunks of a bundle loaded with lynx.fetchBundle', () => {
  /** Decodes the chunks in the worker and returns the scripts it wrote. */
  function decodeChunks(
    url: string,
    lepusCode: Record<string, string>,
  ): Promise<Record<string, string>> {
    // The override of `LynxViewInstance.loadExternalBundle`.
    return loadChunks(url, encode(createLazyBundle(lepusCode)), {
      enableCSSSelector: 'true',
      isLazy: 'false',
      isExternalBundle: 'true',
    });
  }

  test('a lazy bundle gives the factory its consumer calls', async () => {
    const realm = await createRealm(
      await decodeChunks('http://example.com/lazy.bundle', {
        // The wrapper `ReactWebpackPlugin` puts around the main thread asset
        // of a lazy bundle.
        'main-thread': [
          '(function (globDynamicComponentEntry) {',
          '  const module = { exports: {} }',
          '  const exports = module.exports;',
          '"use strict";exports.ids=["lazy"],',
          'exports.entry=globDynamicComponentEntry;',
          '  ;return module.exports',
          '})',
        ].join('\n'),
      }),
    );
    const factory = realm.loadScriptSync('main-thread') as (
      entry: string,
    ) => unknown;
    expect(typeof factory).toBe('function');
    expect(factory('http://example.com/lazy.bundle')).toEqual({
      ids: ['lazy'],
      entry: 'http://example.com/lazy.bundle',
    });
  });

  test('a lazy bundle without main thread code gives an empty factory', async () => {
    const realm = await createRealm(
      await decodeChunks('http://example.com/background-only.bundle', {
        // The section `LynxTemplatePlugin` adds to such a bundle.
        'main-thread': '(function () {})',
      }),
    );
    expect(typeof realm.loadScriptSync('main-thread')).toBe('function');
  });

  // An entry of an external library with an explicit main thread layer keeps
  // its name, which may be the one a lazy bundle uses.
  test.each(['greeting__main-thread', 'main-thread'])(
    'an external library gives the exports of its `%s` chunk',
    async (name) => {
      const load = async (variant: string, code: string) => {
        const realm = await createRealm(
          await decodeChunks(`http://example.com/${name}-${variant}.bundle`, {
            [name]: code,
          }),
        );
        return realm.loadScriptSync(name);
      };
      expect(await load('exports', 'var value = 1;\nexports.value = value;'))
        .toEqual({ value: 1 });
      expect(
        await load(
          'module-exports',
          '"use strict";\nvar library = { value: 1 };\nmodule.exports = library;\n',
        ),
      ).toEqual({ value: 1 });
    },
  );
});

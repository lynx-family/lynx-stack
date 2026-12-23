// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createRsbuild } from '@rsbuild/core';

import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import { decode_napi, decode_wasm } from '@lynx-js/tasm';

const legacyHost = process.argv[2] === 'legacy';
const root = await mkdtemp(path.join(tmpdir(), 'island-inline-'));
const cwd = fileURLToPath(
  new URL('../../../../examples/lynxml-external', import.meta.url),
);
const xml = path.join(root, 'format.lynxml');
const label = path.join(root, 'label.lynxml');
const runtime = fileURLToPath(new URL('./runtime.lynxml', import.meta.url));
const paired = fileURLToPath(new URL('./paired.lynxml', import.meta.url));
const events = path.join(root, 'events.lynxml');
const explicitImport = path.join(root, 'explicit-import.lynxml');
const format = await readFile(path.join(cwd, 'xml/format.lynxml'), 'utf8');
const dependency = path.join(root, 'dependency.js');
await writeFile(
  dependency,
  `
if (typeof __ISLAND__ === 'undefined' || !__ISLAND__) {
  throw Error('DEPENDENCY_PREVIEW_SENTINEL');
}
`,
);
await writeFile(
  xml,
  format.replace(
    /<script thread="(main|background)">/g,
    `<script thread="$1" src="${pathToFileURL(dependency).href}"></script>\n$&`,
  ).replace(
    'module.exports.create = function () {',
    `if (!__ISLAND__) throw Error('PREVIEW_ONLY_SENTINEL');
  module.exports.create = function () {`,
  ),
);
// A static inline page needs neither a factory nor a background script.
await writeFile(
  label,
  `<lynx engine-version="4.2" config='{"longPressDuration":765}'>
<page><text>Inline page</text></page>
</lynx>`,
);
await writeFile(
  path.join(root, 'custom-emit.js'),
  `
export function emitIslandEvent(id, event) {
  globalThis.__customEmit = ['CUSTOM_EMIT_SENTINEL', id, event];
}
`,
);
await writeFile(
  events,
  `<lynx engine-version="3.9">
<script thread="main">
registerIsland(() => ({
  render(context) {
    context.emit?.({ type: 'pong', value: 1 });
  },
  update() {},
  dispose() {},
}));
</script>
</lynx>`,
);
await writeFile(
  explicitImport,
  `<lynx engine-version="3.9">
<script thread="main">
registerIsland(() => ({ render() {}, update() {}, dispose() {} }));
</script>
<script thread="background">
import {
  emitIslandEvent,
} from './custom-emit.js';
lynx.getCoreContext().addEventListener('explicit-ping', ({ data }) => {
  emitIslandEvent(data.instanceId, { type: 'explicit-pong', value: data.value });
});
</script></lynx>`,
);

try {
  let compilation;
  const builtLabelScripts = [];
  const build = await createRsbuild({
    cwd,
    rsbuildConfig: {
      mode: 'production',
      source: {
        entry: { main: './src/index.jsx' },
        define: {
          __LABEL_BUNDLE_URL__: '"label"',
          __MATH_BUNDLE_URL__: '"math"',
        },
      },
      environments: { lynx: {} },
      performance: { buildCache: { cacheDirectory: path.join(root, 'cache') } },
      output: {
        distPath: { root: path.join(root, 'dist') },
        cleanDistPath: true,
      },
      plugins: [
        pluginReactLynx({ engineVersion: '3.9' }),
        pluginIslands({
          inline: {
            format: xml,
            label,
            events,
            explicitImport,
            ...legacyHost ? {} : { runtime, paired },
          },
        }),
        {
          name: 'inspect-inline-compilation',
          setup(api) {
            api.modifyRspackConfig((_config, { appendPlugins }) => {
              if (legacyHost) {
                // Earlier rsbuild-plugin versions expose the XML loader alone.
                api.expose(
                  Symbol.for('@lynx-js/rsbuild-plugin:get-lynxml-document'),
                  undefined,
                );
              }
              appendPlugins([{
                apply(compiler) {
                  compiler.hooks.thisCompilation.tap(
                    'test:built-scripts',
                    current => {
                      current.hooks.buildModule.tap(
                        'test:built-scripts',
                        module => {
                          if (
                            module.matchResource?.startsWith(
                              `${label}.__island_`,
                            )
                          ) builtLabelScripts.push(module.matchResource);
                        },
                      );
                    },
                  );
                },
              }]);
            });
            api.onAfterBuild(({ stats }) => {
              compilation =
                ('stats' in stats ? stats.stats[0] : stats).compilation;
            });
          },
        },
      ],
    },
  });
  const buildOnce = async () => {
    builtLabelScripts.length = 0;
    const result = await build.build();
    await result.close();
  };
  await buildOnce();
  assert.equal(builtLabelScripts.length, 2);
  const getWarnings = attribute =>
    compilation.warnings.map(warning => warning.message)
      .filter(message =>
        message.includes(`[pluginIslands] Ignoring ${attribute}`)
      );
  const versionWarnings = getWarnings('engine-version');
  const configWarnings = getWarnings('config');
  if (legacyHost) {
    assert.deepEqual(versionWarnings, []);
    assert.deepEqual(configWarnings, []);
  } else {
    assert.equal(versionWarnings.length, 1, JSON.stringify(versionWarnings));
    assert(versionWarnings[0].includes('Ignoring engine-version "4.2"'));
    assert(versionWarnings[0].includes('label.lynxml'));
    assert(
      versionWarnings[0].includes(
        'main.lynx.bundle uses the host engineVersion "3.9"',
      ),
    );
    assert.equal(configWarnings.length, 1, JSON.stringify(configWarnings));
    assert(configWarnings[0].includes('label.lynxml'));
    assert(
      configWarnings[0].includes('main.lynx.bundle uses the host pageConfig'),
    );
    assert(configWarnings[0].includes('pluginLynxConfig()'));
  }
  const modules = [...compilation.modules];
  if (!legacyHost) {
    for (const thread of ['mts', 'bts']) {
      const iife = createRequire(import.meta.url).resolve(
        `../../lib/iife/${thread}.js`,
      );
      const bundled = modules.filter(module => module.resource === iife);
      assert.equal(bundled.length, 1, iife);
      assert.equal(bundled[0].loaders.length, 0);
      assert.equal(
        String(bundled[0].originalSource().source()),
        await readFile(iife, 'utf8'),
      );
    }
    for (
      const [file, thread, first, second] of [
        [runtime, 'main', 'let count = 0', '++count'],
        [
          paired,
          'background',
          'const page = LynxRuntime.bindPage()',
          'page.onDestroy',
        ],
      ]
    ) {
      const entry = modules.find(module =>
        module.matchResource === `${file}.__island_${thread}`
      );
      assert(entry);
      const source = String(entry.originalSource().source());
      assert.equal(source.match(/function\s*\(LynxRuntime\)/g)?.length, 1);
      assert(
        source.includes(first)
          && source.indexOf(first) < source.indexOf(second),
      );
      assert(
        !entry.loaders.some(({ loader }) => loader.includes('swc-loader')),
      );
      if (thread === 'main') {
        assert(source.includes('LynxRuntime.onRenderPage'));
        assert(source.includes('__GetPageElement'));
        assert(source.includes('__GetElementUniqueID'));
      }
    }
  }
  for (const file of [xml, label, events, explicitImport]) {
    assert(compilation.fileDependencies.has(file));
    for (const thread of ['main', 'background']) {
      const scripts = modules.filter(module =>
        module.matchResource === `${file}.__island_${thread}`
      );
      assert.equal(scripts.length, 1);
      if (file === label && thread === 'main') {
        const source = String(scripts[0].originalSource().source());
        assert(source.includes('Inline page'));
        assert(source.includes('module.exports.create'));
        assert(source.includes('__RemoveElement'));
      }
      assert(
        scripts[0].loaders.some(({ loader }) =>
          loader.split('?')[0].replaceAll('\\', '/').endsWith(
            'loaders/lynxml-loader.js',
          )
        ),
        JSON.stringify(scripts[0].loaders),
      );
    }
  }
  const getDependencyResources = file => {
    const mod = modules.find(module =>
      module.matchResource === `${file}.__island_background`
    );
    assert(mod);
    return [...compilation.moduleGraph.getOutgoingConnections(mod)]
      .map(connection => connection.module?.resource?.replaceAll('\\', '/'))
      .filter(Boolean);
  };
  const eventsDeps = getDependencyResources(events);
  assert(
    !eventsDeps.some(dep => dep.endsWith('/lib/emit-island-event.js')),
    JSON.stringify(eventsDeps),
  );
  const explicitDeps = getDependencyResources(explicitImport);
  assert(
    explicitDeps.some(dep => dep.endsWith('/custom-emit.js')),
    JSON.stringify(explicitDeps),
  );
  assert(
    !explicitDeps.some(dep => dep.endsWith('/lib/emit-island-event.js')),
    JSON.stringify(explicitDeps),
  );
  const template = await readFile(path.join(root, 'dist/main.lynx.bundle'));
  // Exercise the asynchronous Windows decoder on every platform.
  const decoders = process.platform === 'win32'
    ? [decode_wasm]
    : [decode_napi, decode_wasm];
  for (const decode of decoders) {
    const decoded = await decode(template);
    assert.equal(decoded['engine-version'], '3.9');
    assert.equal(
      JSON.parse(decoded['page-config']).longPressDuration,
      undefined,
    );
    const content = JSON.stringify(decoded);
    assert(content.includes('format-title'));
    assert(content.includes('toUpperCase'));
    assert(content.includes('pong'));
    assert(content.includes('explicit-pong'));
    assert(content.includes('CUSTOM_EMIT_SENTINEL'));
    assert(!content.includes('PREVIEW_ONLY_SENTINEL'));
    assert(!content.includes('DEPENDENCY_PREVIEW_SENTINEL'));
  }
  assert.deepEqual(
    compilation.getAssets()
      .filter(asset => asset.name.endsWith('.lynx.bundle'))
      .map(asset => asset.name),
    ['main.lynx.bundle'],
  );
  await buildOnce();
  assert.equal(
    builtLabelScripts.length,
    0,
    'unchanged inline modules must come from cache',
  );
  assert.deepEqual(getWarnings('engine-version'), versionWarnings);
  assert.deepEqual(getWarnings('config'), configWarnings);
  const previousLabel = await readFile(label, 'utf8');
  await writeFile(
    label,
    previousLabel.replace(/<lynx [^>]+>/, '<lynx engine-version="3.9">'),
  );
  await buildOnce();
  assert.deepEqual(getWarnings('engine-version'), []);
  assert.deepEqual(getWarnings('config'), []);
  console.info('inline-build-verified');
} finally {
  await rm(root, { recursive: true, force: true });
}

# Background-Thread External Bundles

Use Rslib to package plain TypeScript or JavaScript business logic into a
standalone bundle loaded on demand by the background thread. External modules
must use plain TypeScript or JavaScript — never use ReactLynx, JSX, Element
PAPI, or CSS inside them.

Distinguish this from `<script src>` in `.lynxml`: `<script src>` is part of the
document's startup program, whereas `lynx.fetchBundle` + `lynx.loadScript` load
a separately built bundle on demand on the background thread.

## 1. Author the Plain TS/JS Module

```ts
// src/utils/index.ts
export function add(left: number, right: number): number {
  return left + right;
}
```

## 2. Build with Rslib

Register `pluginLynx()` from `@lynx-js/rsbuild-plugin` (without
`pluginReactLynx()`) and target `LAYERS.BACKGROUND` from
`@lynx-js/lynx-bundle-rslib-config`:

```js
// utils.rslib.config.js
import {
  LAYERS,
  defineExternalBundleRslibConfig,
} from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'utils',
  source: {
    entry: {
      utils: {
        import: './src/utils/index.ts',
        layer: LAYERS.BACKGROUND,
      },
    },
  },
  plugins: [pluginLynx()],
  output: {
    distPath: {
      root: 'dist-external-bundle',
    },
  },
});
```

`source.entry` key `utils` must match the first argument to
`lynx.loadScript('utils', ...)`.

```json
{
  "scripts": {
    "build:bundle:utils": "rslib build --config utils.rslib.config.js"
  }
}
```

Serve the emitted `dist-external-bundle/utils.lynx.bundle` at a device-reachable
absolute URL. For a published producer example, see
[`@lynx-example/external-bundle`](https://www.npmjs.com/package/@lynx-example/external-bundle).

## 3. Load and Call on the Background Thread

Keep `fetchBundle`, `loadScript`, and loaded exports on the background thread,
and communicate UI results to the main thread through `LynxRuntime.bindPage()`.
Trigger non-essential `fetchBundle` calls on user interaction or after first
paint so startup is not blocked.

```js
// Background thread (BTS)
const page = LynxRuntime.bindPage();
const BUNDLE_URL = 'https://example.com/utils.lynx.bundle';

function loadUtils(onLoaded) {
  lynx.fetchBundle(BUNDLE_URL, {}).then(response => {
    if (page.isDestroyed()) return;
    if (response.code !== 0) {
      lynx.reportError(new Error(`fetchBundle failed: ${response.code}`));
      return;
    }

    let utils;
    try {
      // 'utils' matches the rslib entry key above.
      utils = lynx.loadScript('utils', { bundleName: response.url });
    } catch (error) {
      lynx.reportError(error);
      return;
    }

    if (page.isDestroyed()) return;
    onLoaded(utils);
  });
}

const stopRequest = page.onMessage(
  'external:compute',
  ({ left, right, revision }) => {
    loadUtils(utils => {
      if (page.isDestroyed()) return;
      page.sendMessage('external:result', {
        total: utils.add(left, right),
        revision,
      });
    });
  },
);

page.onDestroy(() => {
  stopRequest();
});
```

Replace the placeholder `example.com` URL with a real device-reachable absolute
URL. Always pass `response.url` as `bundleName`.

## 4. Apply Results on the Main Thread

Receive the serializable result on the main thread via `LynxRuntime.onMessage`,
guard against stale replies across reloads with a monotonic `revision`, update
Element PAPI nodes in place, and flush once:

```js
// Main thread (MTS)
let revision = 0;

const stopResult = LynxRuntime.onMessage('external:result', (payload) => {
  if (
    payload?.revision !== revision || typeof payload?.total !== 'number'
    || !resultRawText
  ) {
    return;
  }
  __SetAttribute(resultRawText, 'text', String(payload.total));
  LynxRuntime.flushElementTree();
});

LynxRuntime.onReload((_data, options) => {
  revision += 1;
  LynxRuntime.flushElementTree(options);
});

LynxRuntime.onDestroy(() => {
  stopResult();
});
```

<h2 align="center">@lynx-js/lynx-bundle-rslib-config</h2>

The package `@lynx-js/lynx-bundle-rslib-config` provides the configurations for bundling Lynx bundle with [Rslib](https://rslib.rs/).

## Usage

Use `defineExternalBundleRslibConfig` when you want to build a Lynx external
bundle that will later be loaded by `pluginExternalBundle`.

### Minimal example

```ts
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config'
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'

export default defineExternalBundleRslibConfig({
  id: 'comp-lib',
  source: {
    entry: {
      './App.js': './external-bundle/CompLib.tsx',
    },
  },
  plugins: [
    pluginReactLynx(),
  ],
  output: {
    externalsPresets: {
      reactlynx: true,
    },
    globalObject: 'globalThis',
  },
})
```

This produces an external bundle whose React-related requests are mapped to the
built-in `reactlynx` preset instead of a hand-written externals table.

### Custom presets

If your business bundle needs extra preset mappings, define them next to
`externalsPresets`:

```ts
export default defineExternalBundleRslibConfig({
  output: {
    externalsPresets: {
      reactlynx: true,
      lynxUi: true,
    },
    externalsPresetDefinitions: {
      lynxUi: {
        externals: {
          '@lynx-js/lynx-ui': ['LynxUI', 'UI'],
        },
      },
    },
  },
})
```

If you need to extend a built-in preset instead of defining a brand new one,
use `extends`:

```ts
export default defineExternalBundleRslibConfig({
  output: {
    externalsPresets: {
      reactlynxPlus: true,
    },
    externalsPresetDefinitions: {
      reactlynxPlus: {
        extends: 'reactlynx',
        externals: {
          '@lynx-js/lynx-ui': ['LynxUI', 'UI'],
        },
      },
    },
  },
})
```

Explicit `output.externals` still override preset-provided mappings.

### LynXML resources

Use a `.lynxml` file as a logical entry with `pluginLynx()`. For an entry named
`math`, the main and background scripts become the `math__main-thread` and
`math` modules. A missing background script yields an empty module. All
`<style>` blocks contribute to `math:CSS` in declaration order.

Each thread runs its scripts in declaration order. Inline scripts and scripts
loaded with `src` share top-level declarations within that thread. Each tag
runs once, even if the same URL appears twice. For example, if `setup.js`
defines `function add(a, b) { return a + b }`, a later script can call `add`
directly. Replace the base URL with your scripts directory.

```xml
<lynx engine-version="4.2">
  <base href="file:///project/scripts/"/>
  <style>.title { color: red; }</style>
  <script thread="main" src="./setup.js"></script>
  <script thread="background" src="./listeners.js"></script>
  <style>.title { color: blue; }</style>
  <script thread="main">console.log(add(1, 2))</script>
</lynx>
```

For `script src` and `style src`, use absolute URLs or declare a preceding
`<base href="..." />` for relative URLs. Rspack must support the URL scheme
at build time. Synchronous bundles reject `async` scripts with `src`.

The build combines each thread's scripts into one module. Its exports are
available through `lynx.loadScript`. Unlike separate classic scripts in HTML,
declarations can be hoisted across tags and a syntax error fails the build.
Relative module imports resolve from the XML entry. Stylesheets retain their
own base URLs.

For a single-entry external bundle, use the root `config` attribute to
override page defaults on Native and Web.

```xml
<lynx engine-version="3.9" config='{"enableNewGesture":true}'>
  <script thread="main" src="file:///project/scripts/math.js"></script>
</lynx>
```

Multiple entries in one bundle share a single `pageConfig`. Remove `config`
from each LynXML entry and set the shared options in `rslib.config.ts` with
`pluginLynxConfig`.

```ts
import { pluginLynxConfig } from '@lynx-js/config-rsbuild-plugin'
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config'
import { pluginLynx } from '@lynx-js/rsbuild-plugin'

export default defineExternalBundleRslibConfig({
  source: { entry: { math: './math.lynxml', label: './label.lynxml' } },
  plugins: [pluginLynx(), pluginLynxConfig({ enableNewGesture: true })],
})
```

Inline and imported documents leave the bundle's page settings unchanged.
To give each page independent settings,
[build a separate bundle per page](../../../examples/lynxml-external/rslib.config.js).

See the [LynXML external bundle example](../../../examples/lynxml-external/README.md)
for a native build and an Android check that calls both modules.

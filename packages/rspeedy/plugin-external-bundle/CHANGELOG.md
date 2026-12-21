# @lynx-js/external-bundle-rsbuild-plugin

## 0.8.0

### Minor Changes

- Opt into `externalsPresets.reactlynx.startupPreload` to load ReactLynx before application startup and keep imports synchronous. Early main-thread callbacks are replayed after startup. Preloading defaults to asynchronous loading on every platform unless `async` is explicitly set. ([#4597](https://github.com/lynx-family/lynx-stack/pull/4597))

### Patch Changes

- Updated dependencies [[`3c1e0fe`](https://github.com/lynx-family/lynx-stack/commit/3c1e0fe781e76fde8064abeb606495ad906b21eb), [`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794)]:
  - @lynx-js/externals-loading-webpack-plugin@0.7.0

## 0.7.1

### Patch Changes

- Export `@lynx-js/lynx-runtime/bts` (`LynxRuntimeBTS`) and `@lynx-js/lynx-runtime/mts` (`LynxRuntimeMTS`) from `@lynx-js/react-umd` and add them to the built-in `reactlynx` externals preset so external bundles share the same runtime module instance with ReactLynx. ([#4459](https://github.com/lynx-family/lynx-stack/pull/4459))

## 0.7.0

### Minor Changes

- Support `{ expr: string }` for `ExternalValue.libraryName` to select the library name or subpath array with a runtime JavaScript expression. ([#4473](https://github.com/lynx-family/lynx-stack/pull/4473))

### Patch Changes

- Increase the default synchronous external bundle loading timeout from 2 seconds to 5 seconds to match ReactLynx lazy bundle loading. Explicit `timeout` options continue to override the default. ([#4440](https://github.com/lynx-family/lynx-stack/pull/4440))
- Updated dependencies [[`8cd5e72`](https://github.com/lynx-family/lynx-stack/commit/8cd5e72900faae92a961b099bb839c1e81b780a3), [`4e3572c`](https://github.com/lynx-family/lynx-stack/commit/4e3572cd6352fd57cf5863409025c45402d3a796)]:
  - @lynx-js/externals-loading-webpack-plugin@0.6.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`d385d8c`](https://github.com/lynx-family/lynx-stack/commit/d385d8c7b37232b0e8be188c626543a15f3f1595)]:
  - @lynx-js/externals-loading-webpack-plugin@0.5.0

## 0.6.0

### Minor Changes

- Support standalone runtime URL resolvers evaluated on first import. String results preserve native synchronous loading, while Promise results support asynchronous URL delivery. Keep fixed URLs and bundlePath loading unchanged. ([#4370](https://github.com/lynx-family/lynx-stack/pull/4370))

### Patch Changes

- Add `@lynx-js/rspeedy` `^0.19.0` to the peer dependency range. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))
- Updated dependencies [[`ccb1dea`](https://github.com/lynx-family/lynx-stack/commit/ccb1dea9dbf3b52c5bdc47e39ca48ac93cd2b5d5), [`d35c6ef`](https://github.com/lynx-family/lynx-stack/commit/d35c6effebdb71a82acbac6f4e92cfbc0b85d664)]:
  - @lynx-js/externals-loading-webpack-plugin@0.4.0

## 0.5.0

### Minor Changes

- Support runtime `async` callbacks for external bundles, allowing applications to select asynchronous fetching on Harmony and synchronous fetching on other platforms in the same bundle. Callback externals use promise module semantics in both modes. ([#4277](https://github.com/lynx-family/lynx-stack/pull/4277))

### Patch Changes

- Updated dependencies [[`b919794`](https://github.com/lynx-family/lynx-stack/commit/b919794957b3cb6ec0dbd2a93a48c4d5b4168f2e), [`9a18b65`](https://github.com/lynx-family/lynx-stack/commit/9a18b657030172f9555048aab08bd5fae2bf3eb3)]:
  - @lynx-js/externals-loading-webpack-plugin@0.3.0

## 0.4.3

### Patch Changes

- Add `@lynx-js/rspeedy` `^0.18.0` to the peer dependency range. ([#3971](https://github.com/lynx-family/lynx-stack/pull/3971))

## 0.4.2

### Patch Changes

- Declare the build host as an optional peer dependency. `@rsbuild/core` covers a plain Rsbuild build, and `@lynx-js/rspeedy` covers an Rspeedy one, so whichever host is installed is version-checked. ([#3678](https://github.com/lynx-family/lynx-stack/pull/3678))

- **BREAKING CHANGE**: Require `@lynx-js/rspeedy` `^0.17.0` in the plugins that read the build engine config through `Symbol.for('@lynx-js/rsbuild-plugin:config')`, since the engine that ships with `0.16` does not expose it. The plugins that do not touch the engine keep their existing range and add `^0.17.0` to it. ([#3682](https://github.com/lynx-family/lynx-stack/pull/3682))

## 0.4.1

### Patch Changes

- Ship the refresh runtime in the shared external bundle so it is loaded once instead of per card. ([#3009](https://github.com/lynx-family/lynx-stack/pull/3009))

  `@lynx-js/react/refresh` was missing from both the `react-umd` entry and the `reactlynx` externals preset, so every card bundled its own copy. Each copy overwrites `options.debounceRendering` on the _shared_ ReactLynx runtime with a closure that defers through that card's own `Promise`. The last card loaded wins, and once it is destroyed its microtask queue stops draining — the lost flush leaves Preact's scheduling counter set, so no card in the shared context ever re-renders again.

  Only the development bundle carries it; the production bundle is unchanged in size.

## 0.4.0

### Minor Changes

- The `reactlynx` externals preset accepts `{ async: true }`, mounting ReactLynx as an awaited promise so async runtimes can load it via `fetchBundle().then` (the sync array form reads `React.memo` etc. off a pending promise and gets `undefined`). Externals presets resolve per environment (`environmentName` is available in the preset context): `lynx` / `lynx-*` environments use `react.lynx.bundle`, other environments (e.g. `web`) use the web-encoded `@lynx-js/react-umd/{dev,prod}-web` `react.web.bundle` — `async` only controls the mount form. ([#2934](https://github.com/lynx-family/lynx-stack/pull/2934))

### Patch Changes

- Updated dependencies [[`34318ea`](https://github.com/lynx-family/lynx-stack/commit/34318ea3432b6484a383707458ed9c4ee19e2097)]:
  - @lynx-js/externals-loading-webpack-plugin@0.2.1

## 0.3.0

### Minor Changes

- Support Rsbuild v2 in the external bundle plugin by replacing the removed `dev.setupMiddlewares` integration with [`server.setup`](https://rsbuild.rs/guide/upgrade/v1-to-v2#others) and registering local external bundle asset middleware only during dev server startup. ([#2603](https://github.com/lynx-family/lynx-stack/pull/2603))

## 0.2.0

### Minor Changes

- feat: support retrying `fetchBundle` on timeout via a new `retries` option (defaults to `0`). ([#2681](https://github.com/lynx-family/lynx-stack/pull/2681))

### Patch Changes

- Updated dependencies [[`069af04`](https://github.com/lynx-family/lynx-stack/commit/069af04f7afd5fc9944f46f1f1488aed03f03b57)]:
  - @lynx-js/externals-loading-webpack-plugin@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`3262ca8`](https://github.com/lynx-family/lynx-stack/commit/3262ca88e93f66a1b745d4cc12b98959d20e9413)]:
  - @lynx-js/externals-loading-webpack-plugin@0.1.1

## 0.1.0

### Minor Changes

- **BREAKING CHANGE**: ([#2370](https://github.com/lynx-family/lynx-stack/pull/2370))

  Simplify the API for external bundle builds by `externalsPresets` and `externalsPresetDefinitions`.

### Patch Changes

- Updated dependencies [[`7b7a0c6`](https://github.com/lynx-family/lynx-stack/commit/7b7a0c6ee35e32f9575436cb36b25f2931f43c05)]:
  - @lynx-js/externals-loading-webpack-plugin@0.1.0

## 0.0.4

### Patch Changes

- Updated dependencies [[`ed566f0`](https://github.com/lynx-family/lynx-stack/commit/ed566f0fe6a14ffae59d21bd2c5e5dd2755f28a4)]:
  - @lynx-js/externals-loading-webpack-plugin@0.0.5

## 0.0.3

### Patch Changes

- Updated dependencies [[`c28b051`](https://github.com/lynx-family/lynx-stack/commit/c28b051836ca4613470f6ed5ceaf56c3ab617ed3), [`4cbf809`](https://github.com/lynx-family/lynx-stack/commit/4cbf8096c5aeeb1636c2dd1bb8074bdaba73dfb1)]:
  - @lynx-js/externals-loading-webpack-plugin@0.0.4

## 0.0.2

### Patch Changes

- Add [`globalObject`](https://webpack.js.org/configuration/output/#outputglobalobject) config for external bundle loading, user can configure it to `globalThis` for BTS external bundle sharing. ([#2123](https://github.com/lynx-family/lynx-stack/pull/2123))

- Updated dependencies [[`959360c`](https://github.com/lynx-family/lynx-stack/commit/959360c82431669eb3adb5acc7a86177ce1d082c)]:
  - @lynx-js/externals-loading-webpack-plugin@0.0.3

## 0.0.1

### Patch Changes

- Introduce `@lynx-js/external-bundle-rsbuild-plugin`. ([#2006](https://github.com/lynx-family/lynx-stack/pull/2006))

  ```ts
  // lynx.config.ts
  import { pluginExternalBundle } from '@lynx-js/external-bundle-rsbuild-plugin'
  import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin'

  export default {
    plugins: [
      pluginReactLynx(),
      pluginExternalBundle({
        externals: {
          lodash: {
            url: 'http://lodash.lynx.bundle',
            background: { sectionPath: 'background' },
            mainThread: { sectionPath: 'mainThread' },
          },
        },
      }),
    ],
  }
  ```

- Updated dependencies [[`491c5ef`](https://github.com/lynx-family/lynx-stack/commit/491c5efac23e3c99914fb9270d0476aa5c0207f9)]:
  - @lynx-js/externals-loading-webpack-plugin@0.0.2

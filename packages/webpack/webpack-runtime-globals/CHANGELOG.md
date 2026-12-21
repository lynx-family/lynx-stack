# @lynx-js/webpack-runtime-globals

## 0.0.10

### Patch Changes

- Opt into `externalsPresets.reactlynx.startupPreload` to load ReactLynx before application startup and keep imports synchronous. Early main-thread callbacks are replayed after startup. Preloading defaults to asynchronous loading on every platform unless `async` is explicitly set. ([#4597](https://github.com/lynx-family/lynx-stack/pull/4597))

## 0.0.9

### Patch Changes

- Add the shared `lynxHMR` and `lynxHMRLoad` runtime globals used to coordinate dual-thread hot updates. ([#4279](https://github.com/lynx-family/lynx-stack/pull/4279))

## 0.0.8

### Patch Changes

- Move runtime attribute-name configuration to the page-scoped `lynx` object and ([#3718](https://github.com/lynx-family/lynx-stack/pull/3718))
  inject it from the host compilation through a standalone webpack plugin. Lazy
  and external bundles reuse the host-injected configuration without applying
  the plugin themselves. The runtime-config webpack plugin is published through
  its own DSL-neutral package entry and accepts arbitrary runtime configuration
  keys without depending on ReactLynx. The merged top-level configuration is
  shallow-frozen to prevent accidental mutation after host initialization.

## 0.0.7

### Patch Changes

- Add the lazy-bundle runtime globals the FetchBundle loader relies on: the ([#2584](https://github.com/lynx-family/lynx-stack/pull/2584))
  async-chunk id/mode maps (`lynx_aci` / `lynx_acm`) and the `processEvalResult`
  host hook.

## 0.0.6

### Patch Changes

- Add `lynxCacheEventsSetupList` and `lynxCacheEvents` to RuntimeGlobals. It will be used to cache Lynx native events until the BTS chunk is fully loaded, and replay them when the BTS chunk is ready. ([#1370](https://github.com/lynx-family/lynx-stack/pull/1370))

## 0.0.5

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

## 0.0.4

### Patch Changes

- 3bf5830: Add `lynxProcessEvalResult`.

## 0.0.3

### Patch Changes

- f5913e5: Add `RuntimeGlobals.lynxChunkEntries`.

  This is used in development for getting correct entry name in `hot-update.js` of lazy bundles.

## 0.0.2

### Patch Changes

- 51d94d0: Add `RuntimeGlobals.lynxAsyncChunkIds`.

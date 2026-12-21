# @lynx-js/cache-events-webpack-plugin

## 0.2.7

### Patch Changes

- Buffer early main-thread `updateGlobalProps` calls alongside `renderPage` during asynchronous startup and replay both in arrival order. ([#4599](https://github.com/lynx-family/lynx-stack/pull/4599))

- Preserve synchronous entry exports and replay cached events immediately when startup returns a plain value. Continue waiting for asynchronous entries to settle. ([#4603](https://github.com/lynx-family/lynx-stack/pull/4603))

- Opt into `externalsPresets.reactlynx.startupPreload` to load ReactLynx before application startup and keep imports synchronous. Early main-thread callbacks are replayed after startup. Preloading defaults to asynchronous loading on every platform unless `async` is explicitly set. ([#4597](https://github.com/lynx-family/lynx-stack/pull/4597))
- Updated dependencies [[`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794)]:
  - @lynx-js/webpack-runtime-globals@0.0.10

## 0.2.6

### Patch Changes

- Flush matching buffered `globalThis.loadDynamicComponent` calls before invoking `lynx.QueryComponent` callbacks that resolve while async entry startup is still pending, so dynamic component exports are populated without blocking top-level awaited imports or startup cleanup. ([#4554](https://github.com/lynx-family/lynx-stack/pull/4554))

## 0.2.5

### Patch Changes

- Replay first-screen Engine events and background App callbacks once the asynchronous entry has finished starting. ([#4483](https://github.com/lynx-family/lynx-stack/pull/4483))

## 0.2.4

### Patch Changes

- Keep main-thread `renderPage` calls cached until asynchronous entry startup finishes, even if ReactLynx registers its handler earlier. Flush the element tree after replay so the native first screen is committed without waiting for a background patch. ([#4350](https://github.com/lynx-family/lynx-stack/pull/4350))

## 0.2.3

### Patch Changes

- Initialize main-thread `SystemInfo` and `NativeModules` compatibility globals before async entry dependencies execute. This allows ordinary modules to access these globals while an external ReactLynx bundle is still loading, without changing the background thread's native bridge. ([#4322](https://github.com/lynx-family/lynx-stack/pull/4322))

## 0.2.2

### Patch Changes

- Updated dependencies [[`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d)]:
  - @lynx-js/webpack-runtime-globals@0.0.9

## 0.2.1

### Patch Changes

- Reach lynx-core's app object through `lynx.getApp()` instead of the ([#3553](https://github.com/lynx-family/lynx-stack/pull/3553))
  `lynxCoreInject` global the AMD wrapper injects. It is the same instance, so
  behavior is unchanged, and resolving it through `lynx` also stays correct once
  several cards share a runtime chunk. `@lynx-js/testing-environment` now exposes
  `lynx.getApp()` alongside the object it already provided.
- Updated dependencies [[`76126fc`](https://github.com/lynx-family/lynx-stack/commit/76126fcad0f16e649c372d22c013e90ad88640df)]:
  - @lynx-js/webpack-runtime-globals@0.0.8

## 0.2.0

### Minor Changes

- Cache and replay native calls for async-external entries on both threads. ([#2928](https://github.com/lynx-family/lynx-stack/pull/2928))

  An async-external entry renders startup as a plain `__webpack_require__(entry)` that the event-caching runtime (keyed on `RuntimeGlobals.startup`) never hooked, so calls made while the external ReactLynx bundle was still loading were lost. The plugin now requires `startup` for such async entry chunks: the background thread caches the same `tt` / performance / `globalThis` events as the chunk-split path, and the main thread caches the first-screen `renderPage` and replays it once loaded so the page is not left blank.

  `setupListTransformer` now receives a second `{ isMainThread }` argument (it runs once per thread), so custom cache events can be added to a single thread — e.g. `(setupList, { isMainThread }) => isMainThread ? setupList : [...setupList, myEvent]`. Existing single-argument transformers are unaffected.

### Patch Changes

- Updated dependencies [[`fec4237`](https://github.com/lynx-family/lynx-stack/commit/fec4237b2257455a40a68f33864fb713c147f7d4)]:
  - @lynx-js/webpack-runtime-globals@0.0.7

## 0.1.0

### Minor Changes

- **BREAKING CHANGE** ([#2803](https://github.com/lynx-family/lynx-stack/pull/2803))

  Drop webpack support — the plugins now target Rspack only. All public types come from `@rspack/core` instead of `webpack` (e.g. `Compiler`, `Compilation`, `LoaderContext`), and the `webpack` dependency is removed.

### Patch Changes

- Fix a memory leak in the cache-events runtime where the `tt` / `globalThis` method mocks were never uninstalled after all chunks loaded. ([#2774](https://github.com/lynx-family/lynx-stack/pull/2774))

  The mock functions installed on `globalThis.loadDynamicComponent` and `tt[...]` were left in place after `loaded` became `true`. Because they stayed reachable from `globalThis` / `tt`, their closures pinned the whole cache machinery (`lynx_ce`, `setupList`, the captured `tt` / `GlobalEventEmitter` and the original bound functions) for the entire app lifetime.

  The replay functions now restore the original methods (guarded so they only revert their own mocks), `onLoaded` clears `cleanupList`, and `setupList` is reset so the setup closures can be collected.

- Prefix Lynx runtime module names with `webpack/runtime/` (e.g. `Lynx async chunks` → `webpack/runtime/lynx async chunks`), matching the path-structured naming of the bundler's built-in runtime modules. The previous bare names had no path segment, so when they appear as a source-map `sources` entry under a `file://` module-filename template they collapsed into an invalid URL authority (the space-containing name became the host) and broke `SourceMapConsumer` parsing. ([#2642](https://github.com/lynx-family/lynx-stack/pull/2642))

## 0.0.3

### Patch Changes

- Cache `globalThis.loadDynamicComponent` in the cache events runtime and add tests covering tt methods, performance events, and globalThis replay behavior. ([#2343](https://github.com/lynx-family/lynx-stack/pull/2343))

## 0.0.2

### Patch Changes

- Fix that `__webpack_require__.lynx_ce` is incorrectly injected when lazy bundle is enabled. ([#1616](https://github.com/lynx-family/lynx-stack/pull/1616))

## 0.0.1

### Patch Changes

- Add new `LynxCacheEventsPlugin`, which will cache Lynx native events until the BTS chunk is fully loaded, and replay them when the BTS chunk is ready. ([#1370](https://github.com/lynx-family/lynx-stack/pull/1370))

- Updated dependencies [[`aaca8f9`](https://github.com/lynx-family/lynx-stack/commit/aaca8f91d177061c7b0430cc5cb21a3602897534)]:
  - @lynx-js/webpack-runtime-globals@0.0.6

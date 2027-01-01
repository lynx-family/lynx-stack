# @lynx-js/islands

## 0.3.1

### Patch Changes

- Updated dependencies [[`7e8e4e0`](https://github.com/lynx-family/lynx-stack/commit/7e8e4e06d2373b50dd1b14690a798952fec59477), [`d0f13cd`](https://github.com/lynx-family/lynx-stack/commit/d0f13cdd9670edf1738e845f3df98743658a70fd), [`3af6893`](https://github.com/lynx-family/lynx-stack/commit/3af689364decff61264f196f429f8d7c5bea448d), [`0862cd7`](https://github.com/lynx-family/lynx-stack/commit/0862cd76a5e9482b4aa4598449f49193db56c9c1)]:
  - @lynx-js/lynx-xml@0.6.0
  - @lynx-js/lynx-runtime@0.0.6

## 0.3.0

### Minor Changes

- Enable `pluginIslands()` to build inline and external LynXML Islands with a declarative `<page>`. A static page needs no script. Main scripts must assign `module.exports.create` or call `registerIsland(factory)`. The generic LynXML loader reports an error for pages without a configured transform. The generated renderer passes the instance's view as `context.root` to the LynXML render method and removes it on disposal, including after a failed mount. Existing hosts can load rebuilt bundles without a runtime upgrade. ([#4637](https://github.com/lynx-family/lynx-stack/pull/4637))

### Patch Changes

- Update the Lynx Islands skill with separate guides for producers and consumers. Show how to share one LynXML document between a native page and an Island, mount it in ReactLynx and implement custom renderers and host adapters. ([#4662](https://github.com/lynx-family/lynx-stack/pull/4662))

- Bind standard Lynx Runtime scripts in declarative LynXML to individual mounts. Inline and external Islands can share scripts with standalone pages and route messages between the main and background threads of each mount. Scripts on each thread share declarations in document order within a mount. ([#4658](https://github.com/lynx-family/lynx-stack/pull/4658))

  Use `createIsland` and `createBackgroundIsland` from `@lynx-js/islands/runtime` to create script renderers directly. The Islands plugin ships prebuilt factories for both threads.

  The host submits synchronous renderer updates. Scoped flush requests from later asynchronous work still submit independently.
- Updated dependencies [[`b642f0a`](https://github.com/lynx-family/lynx-stack/commit/b642f0a809a7c37c6e80db3f130f2fe883ce32cc), [`ad4eb81`](https://github.com/lynx-family/lynx-stack/commit/ad4eb81b994d0bced61a6e5c993c009a5312a6cd), [`0600351`](https://github.com/lynx-family/lynx-stack/commit/0600351107bf9b5e38eb0191e46327d941b2b215), [`c4627e2`](https://github.com/lynx-family/lynx-stack/commit/c4627e202fe00f2f81b79aadd30ca8112c2b338c), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`4c74064`](https://github.com/lynx-family/lynx-stack/commit/4c74064dff0578d52a926c949ab75d943a17fe44), [`3f84577`](https://github.com/lynx-family/lynx-stack/commit/3f845773d9b8b8957d24e23006834d2031374de9), [`c3a9e97`](https://github.com/lynx-family/lynx-stack/commit/c3a9e97cbf74737b448025e2cb947beb9a243aea)]:
  - @lynx-js/lynx-runtime@0.0.5
  - @lynx-js/lynx-xml@0.5.0

## 0.2.1

### Patch Changes

- Warn when an inline LynXML Island declares a root `config` attribute. The Island inherits its host's page settings, which you can configure with `pluginLynxConfig()` in the host build. ([#4561](https://github.com/lynx-family/lynx-stack/pull/4561))

## 0.2.0

### Minor Changes

- Support business events from an Island producer to its mounted host via `context.emit(event)` on `IslandRenderContext` and the ReactLynx `Island` `onEvent` prop. ([#4531](https://github.com/lynx-family/lynx-stack/pull/4531))

  `render(context, props)` receives `context.emit(event): Promise<Result | undefined>` on the main thread (supplied via the optional fifth `emit` argument to `mountIsland`, defaulting to a no-op that resolves to `undefined`). Producers can fire one-way notifications and receive updated host state back through `props`, or await the returned Promise to read a JSON-serializable value returned (or resolved) by the host's `onEvent(event)` handler—without requiring a background script, build plugin, or `GlobalEventEmitter` key.

  Use plain TypeScript interfaces for events: only a string `type` is required, and event and return-value payloads must remain JSON-serializable. `onEvent` and `onError` accept explicit `undefined`. `onEvent` runs on the background thread without a `this` receiver; synchronous exceptions and rejected Promises from `onEvent` report through `onError` (or `lynx.reportError` by default) and resolve `context.emit(event)` to `undefined`. Removing `onEvent`, switching entries, or unmounting cancels any pending `context.emit(event)` Promises to `undefined`, and adding or updating `onEvent` updates the event bridge on the existing mount without remounting the renderer.
- Add the `fallback` and `onMetrics` props to the ReactLynx `Island` component. ([#4529](https://github.com/lynx-family/lynx-stack/pull/4529))

  Export `IslandFallback`, `IslandFallbackState`, and `IslandMetrics` from `@lynx-js/islands/react`. `fallback` renders placeholder or error UI while an island bundle is loading or has failed to load or mount, accepting a static `ReactNode` or a render function receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }`. Calling `retry()` clears any cached download failure for the entry URL and retries loading and mounting the island, while background-only evaluation errors after a successful main-thread mount continue to report via `onError` without replacing mounted content.

  `onMetrics` emits a single merged snapshot per mount with background bundle load duration (`loadDuration`, `cacheHit`), native Lynx `PipelineEntry` rendering/layout/paint timings (`pipeline`, matched via `__lynx_timing_flag` and `lynx.performance.createObserver` using a custom flag or defaulting to `instanceId`, flushing on early unmount after load), or `error` on load/mount failure.

### Patch Changes

- Warn when an inline LynXML resource declares a different engine version from its host. Hosts using an older `@lynx-js/rsbuild-plugin` without LynXML document lookup skip this check. All hosts compile inline resources with the host bundle’s configured engine version. ([#4544](https://github.com/lynx-family/lynx-stack/pull/4544))

## 0.1.0

### Minor Changes

- Support inline Island entries compiled into the current host or external Rslib bundle. Configure LynXML ([#4481](https://github.com/lynx-family/lynx-stack/pull/4481))
  resources through `pluginIslands({ inline })` and reference them by ID, without
  importing XML as JavaScript or fetching a separate bundle. Preserve first-frame
  rendering, background readiness and independent instance lifecycles. External
  entries retain their exports and include the inline resources' styles. Registries
  stay local to each bundled Island runtime so independent bundles can reuse names.
- Add a runtime for embedding UI across Lynx DSLs and a ReactLynx host adapter with native view props and automatic resource loading. Pass the bundle URL and logical entry name together as `entry={{ url, name }}`. An already available resource renders with the host's first frame and starts background interactions on the same instance when ready. ([#4448](https://github.com/lynx-family/lynx-stack/pull/4448))

  Host adapters pass a native container handle to `mountIsland`. The runtime calls `render(context, props)` with the current page, its `pageId`, and that container. Producers can use `context.pageId` to create nodes and append them directly to `context.container`.

  Host adapters can pass an `isActive` callback to `initializeIslandBackground` to skip evaluating a background entry after unmount or replacement. The ReactLynx adapter uses this check and shares bundle downloads with other consumers.

  Expose cross-DSL host and producer guidance at `@lynx-js/islands/skill`, with a LynXML authoring reference.
- Add optional `entry.mode: 'sync' | 'async'` to `Island`, with asynchronous loading as the default. Synchronous mode waits up to five seconds for a Native bundle so the renderer can participate in the host's first frame. Requests and their results remain shared across modes; a timeout or a host without `wait()` continues loading asynchronously. ([#4480](https://github.com/lynx-family/lynx-stack/pull/4480))

  Host adapters can pass the same mode to `requestIslandBundle(url, mode)`. Background entry initialization and `onBackgroundReady` remain separate from bundle availability.
- Expose `pluginIslands()` from `@lynx-js/islands/rsbuild` to support module-local `registerIsland(factory)` in LynXML external bundle entries and define the boolean `__ISLAND__` build flag on both threads. The emitted factory follows the existing `create()` contract. ([#4472](https://github.com/lynx-family/lynx-stack/pull/4472))

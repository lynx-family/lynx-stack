# @lynx-js/islands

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

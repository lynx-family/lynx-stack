---
name: lynx-islands
description: Use @lynx-js/islands to embed UI across Lynx DSLs. Apply when consuming an island in a host, implementing a host adapter, or authoring a producer that exports an island renderer.
---

# Embed UI across Lynx DSLs

The host owns the container and its attributes. The producer owns the nodes it renders inside that container. Agree on a logical entry name and serializable props so each side can use its own DSL.

Load only trusted bundle URLs. Scripts run in the host's runtimes, styles apply to the host page, and events share the page context. The host forwards `className` as supplied. Choose CSS class and event names that avoid collisions with the host. Supply JSON-serializable props and a background section, which can be an empty module for a purely visual island.

## Integrate an island into a host

For a ReactLynx host, import `Island` from `@lynx-js/islands/react`. Pass `entry={{ url: bundleUrl, name: 'card' }}` to identify the bundle and its logical entry, and pass producer data as `props`. Put container attributes directly on `Island`. The component manages loading, mounting, updates and disposal.

**Callback and props constraints**: On `Island`, only `onError`, `onEvent`, `onMetrics`, and the render-function form of `fallback` accept Island callback functions (container-level native view attributes such as `bindtap` or `ref` still forward to the host `<view>`). Use `fallback` (a static `ReactNode` or `(state: IslandFallbackState) => ReactNode` receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }`) to render placeholder or error UI while an island is loading or has failed to load or mount, and call `retry()` to clear a cached download failure and retry. Use `onMetrics` to receive a single merged snapshot per mount containing background `loadDuration`, native Lynx `PipelineEntry` timing (via `__lynx_timing_flag` and `lynx.performance.createObserver`, flushed early on unmount before paint), or `error` on load/mount failure. `props` must contain only JSON-serializable basic data (strings, numbers, booleans, `null`, plain arrays, and plain objects). Do not pass functions, class instances, or other non-serializable values in `props` — `props` are serialized across threads for the main-thread `render` and `update` calls, so any function inside `props` is dropped and cannot be received inside the Island. To notify the host of business events, call `context.emit(event)` supplied to `render(context, props)` and handle those events in the host's `onEvent(event)` handler on the background thread. For UI state updates, prefer one-way data flow (`onEvent` updates host state and passes new `props` to `update(props)`). When the producer needs a direct reply, `context.emit(event)` returns a Promise that resolves to the JSON-serializable value returned (or resolved) by `onEvent`, or `undefined` when the host does not handle or reply to the event.

A host and producer can share a plain TypeScript interface with a string `type` and JSON-serializable fields; no index signature is needed. Keep `event` and return-value payloads JSON-serializable — the runtime does not validate them. `onEvent` runs on the background thread with no receiver. Synchronous exceptions and rejected Promises from `onEvent` are reported through `onError` or the default error reporter and resolve `context.emit(event)` to `undefined`. Removing `onEvent`, switching entries, or unmounting resolves any pending `context.emit(event)` Promises to `undefined`. Adding, updating, or removing `onEvent` updates the event bridge on the existing mount without remounting the renderer.

The optional `entry.mode` defaults to `'async'`: available bundles can render immediately, while pending bundles load without blocking. Set `mode: 'sync'` to wait up to five seconds on Native so an uncached bundle can join the first frame. A timeout or a host without `wait()` continues asynchronously. Waiting adds to render time and does not wait for background interactions.

Host adapters in other DSLs coordinate loading and mounting with the root exports from `@lynx-js/islands`.

1. During render, call `requestIslandBundle(url, mode)` with the entry's optional mode. When the main thread gets a bundle name, mount as soon as the container exists so the island can appear in the host's first frame. If the request is still pending, commit the container and keep loading.
2. On the background thread, call `initializeIslandBackground(url, name, () => active)` and set `active` to false on entry switch or unmount. Deliver the resolved bundle name and readiness to the main thread only while the container is still active.
3. On the main thread, call `mountIsland(bundleName, name, container, props, emit?)` once per mounted instance, passing a main-thread `emit(event)` callback if the host supports `onEvent` (and ignoring calls after entry replacement or disposal). Reuse an instance created on the first frame. Once it is mounted and the background entry has executed, call its optional `onBackgroundReady(props)` once with the latest props. Forward prop changes to `update` and call `dispose` on removal or replacement.

Other active consumers and later mounts can reuse the download. The two-argument form of `initializeIslandBackground` explicitly requests evaluation once the bundle is available.

## Implement a producer

Keep the producer's source format and build tooling native to its DSL. For a logical entry named `card`, the external bundle provides a background section `card` (or its mapping in `__sectionMap`), a main-thread section `card__main-thread` and an optional stylesheet `card:CSS`.

The compiled main-thread module exports `create()`. Return a fresh renderer per call. Keep node handles, listeners and interaction state on that instance so two hosts can mount the same module independently. TypeScript and JavaScript producers can use the exported `IslandModule<Props>`, `IslandRenderer<Props>`, `IslandRenderContext`, and `IslandEvent` types from `@lynx-js/islands`.

The host passes a native container to the runtime, which reads the current page at mount time and calls `render(context, props)`. The context supplies the native `page`, its `pageId`, the resolved `container`, and an `emit(event)` function returning a Promise of the host `onEvent` handler's return value (or `undefined`). Keep these handles on the main thread and release producer-held references when disposing the instance.

| Renderer method            | Producer responsibility                                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `render(context, props)`   | Mount into `context.container`, using `context.pageId` when creating native nodes. Save `context.emit` to notify the host's `onEvent` (and optionally await its return value). Create first-frame content synchronously from initial JSON-serializable props (never expect function props). |
| `update(props)`            | Apply the latest JSON-serializable props (including updated host state) to the same instance. Updates can arrive while background initialization is pending.                                                                                                                                |
| `onBackgroundReady(props)` | Start background-dependent work on the main thread once the background entry has executed.                                                                                                                                                                                                  |
| `dispose()`                | Detach owned nodes and listeners. Handle cleanup even if the initial render only partially completed.                                                                                                                                                                                       |

For shared main-thread render code, call `createInstance({ root, pageId: context.pageId })` from `@lynx-js/islands` once per mount with the producer's subtree root. Register listeners on that instance before calling `renderPage(props)`, forward replacement props with `updatePage(props)`, and call `destroy()` in `dispose` even after a partial mount.

For a local LynXML resource bundled with its consumer, configure
`pluginIslands({ inline: { label: './xml/label.lynxml' } })` in the current build and
use `entry={{ name: 'label' }}`. XML is a build resource, not a
JavaScript import. The two scripts and CSS join the current bundle; no resource URL
or loading mode is needed. Preserve the same renderer lifecycle and background
readiness contract. Read the build reference for configuration and limitations.

The same option works in external Rslib builds: a bundle loaded externally can
contain inline Islands of its own. An omitted URL or `'default'` resolves against
the calling runtime's registry. Keep that runtime bundled with its consumers so
independent bundles can reuse local resource names. Do not pass a name-only entry
to another bundle and expect it to retain its owner. Instance state is independent;
events and styles still share the page.

Load additional references as needed:

- [LynXML authoring](./references/lynxml.md): define the renderer and background interactions.
- [Build and host integration](./references/build.md): package a producer from any Lynx DSL for another host to mount; build helpers are optional.
- [Direct native preview](./references/lynxml-direct-preview.md): read only when the Island source needs to open directly in a native host for debugging.

## Start cross-thread interactions

A warm bundle can render before the background entry executes. On a cold load the background entry can execute before the main renderer mounts. For request/reply interactions, register the background request listener during entry evaluation. In `onBackgroundReady`, register the instance's reply listener before sending its first request. Correlate replies with the instance. If background setup is asynchronous, have the listener hold requests until setup finishes.

When testing an interactive producer, exercise both startup orders and mount two instances. Check that each gets its own first reply, prop updates reach the existing instance, and disposing one leaves the other working.

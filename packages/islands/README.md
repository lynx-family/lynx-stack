# @lynx-js/islands

Embed UI written in one Lynx DSL inside a host written in another. The host owns the page and the island's container. The embedded renderer owns the native nodes inside that container.

The [Lynx Islands skill](./skills/lynx-islands/SKILL.md), available at `@lynx-js/islands/skill`, covers host integration and the renderer lifecycle across DSLs. For a `.lynxml` producer, see the [LynXML authoring guide](./skills/lynx-islands/references/lynxml.md).

## ReactLynx host

Install `@lynx-js/islands` alongside `@lynx-js/react` and use the ReactLynx adapter:

```tsx
import { Island } from '@lynx-js/islands/react';

<Island
  entry={{ url: bundleUrl, name: 'card' }}
  props={{ title: 'Hello' }}
  className='card'
/>;
```

The required `entry` object contains a logical entry key (`name`). Supply a bundle URL (`url`) for an external resource, or omit it (equivalent to `'default'`) for a resource compiled with the calling Island runtime. This local resource can belong to a host page or to an external bundle. Its optional `mode` is `'async'` by default, or `'sync'` to wait for a Native external bundle. For a reusable configuration, import the `IslandEntry` type from `@lynx-js/islands/react`.

Native hosts require Lynx SDK 3.7 or later with `lynx.fetchBundle` and `lynx.loadScript`. On Lynx for Web, the client loads external styles with the bundle. Server-side rendering of external islands is unsupported. With a custom Rsbuild `source.include`, include `@lynx-js/islands` so `pluginReactLynx` transforms its JSX and main-thread functions.

Load bundle URLs from trusted producers. Their scripts execute in the host's runtimes, adopted styles affect the page, and events share the page context. The host forwards `className` as supplied. Producers can choose a CSS class prefix when they need style isolation. Use versioned event names for independently deployed producers.

Pass native view attributes to `Island`, including `id`, `className`, `style`, accessibility attributes, event handlers and refs. Use `props` for the producer's JSON-serializable data, `onError` to handle loading or rendering errors, `fallback` to render placeholder or error UI while the island bundle is loading or has failed to load or mount, and `onMetrics` to receive load and native pipeline timing once per mount. `fallback` accepts a static `ReactNode` or a render function receiving `{ status: 'loading' }` or `{ status: 'error', error, retry }` (`IslandFallbackState`). Calling `retry()` clears a cached download failure for the entry's URL and retries loading and mounting. A background script failure after the main renderer has mounted is still reported through `onError` without replacing the mounted content. When `onMetrics` is provided on hosts supporting `lynx.performance.createObserver`, `Island` reuses Lynx's native `PipelineEntry` timing by attaching a `__lynx_timing_flag` (or reusing a host-supplied one) and emits a single merged `IslandMetrics` snapshot once both background loading and first paint complete — or flushes on early unmount after load, on load/mount failure (`error`), or right after load when `createObserver` is unavailable.

Use `onEvent` for producer notifications. The host and producer must agree on the event shape: TypeScript only requires a string `type`; payloads must still be JSON-serializable and are not validated at runtime. A handler typed with a plain interface (including nested interfaces) needs no index signature. The host calls it on the background thread without a `this` receiver. On the producer side, call `context.emit(event)` on the main thread from the context supplied to `render(context, props)` — no background script, build plugin, or event key is required (the ReactLynx adapter bridges `context.emit` across threads using `runOnBackground` and, for async replies, `runOnMainThread`). `context.emit(event)` returns a Promise that resolves to the JSON-serializable value returned (or resolved) by `onEvent`, or `undefined` when the host has no `onEvent` handler, returns `undefined`, removes `onEvent`, switches entries, or unmounts before an async handler settles. For UI state updates, you can ignore the returned Promise and pass updated state back via `props` (`update(props)`). Synchronous exceptions and rejected Promises from `onEvent` go to `onError` (or `lynx.reportError` by default) and resolve `context.emit(event)` to `undefined`.

In the default asynchronous mode, available bundles can render in the host's first frame, while pending bundles load without blocking. When `fallback` is provided for an external bundle in `'async'` mode, the main thread still warms the cache on the first frame while rendering the fallback until the background thread resolves, preventing hydration teardown; use `mode: 'sync'` or an inline resource when combining `fallback` with first-frame rendering. Use `entry={{ url: bundleUrl, name: 'card', mode: 'sync' }}` to call Native `wait(5)` for a pending bundle so its content can participate in the first frame. The five-second wait budget adds resource loading time to rendering. If the wait times out, throws, or is unavailable (including on Web), the same request continues asynchronously; provide a host placeholder when needed. A pending request is shared across modes and waits at most once in each thread's runtime.

Synchronous loading waits for the bundle, not for background interactions. Create first-frame content from initial props in `render`, then start background-dependent work in `onBackgroundReady`.

`onBackgroundReady` runs once per mount with the latest props after the background entry has executed. It is a signal to start work, not a second props update. Use `update(props)` for changes to the data; these do not wait for readiness. Adding or removing `onEvent` updates the event bridge on the existing mount without remounting the renderer or re-running `onBackgroundReady`.

Choose the loading policy through `entry.mode`. The Island runtime passes the resource URL through unchanged and does not interpret URL query parameters as a loading mode.

Both threads request the resource during render. The background thread shares the download and evaluates the entry once for islands still waiting for it. If every island switches entries or unmounts during the download, the bundle stays cached for a later mount. An entry that has already executed keeps its page-level listeners for their registered lifetime.

Prop updates reuse the same renderer. Changing `entry.url` or `entry.name` disposes the previous renderer and mounts the new one in the same host view when its resource is ready. When `fallback` is provided, switching between fallback content and the mounted island replaces the host `<view>`, rebinding `ref` and `main-thread:ref`. Changing only `entry.mode` preserves the mounted renderer. Unmounting releases the current instance.

## Script runtimes

Use `@lynx-js/islands/runtime` to write a producer in JavaScript or TypeScript.
Compilers can generate the same module. Each mount runs setup once with its own
main-thread API, initial data, listeners and pending flush.

```ts
import { createIsland } from '@lynx-js/islands/runtime';

export const create = createIsland(runtime => {
  runtime.onRenderPage((props, options) => {
    // The host supplies the mount container as options.initPage.
    draw(options.initPage, props);
  });
  runtime.onUpdateData(update);
  runtime.onDestroy(dispose);
});
```

The factory implements the standard `IslandRenderer` lifecycle. The producer
owns the nodes it adds to the container and removes them on destroy. A page
adapter can supply a dedicated root. Each update replaces the previous props.

The host submits the tree after synchronous setup, render and prop updates.
A custom host must submit its batch after updating all renderers. During that
work the scoped `flushElementTree` and `requestNextFlush` calls leave submission
to the host. Later message callbacks and other independent updates can flush
normally. Use the scoped API in shared scripts, since a direct native
`__FlushElementTree` call bypasses this coordination.

For a paired background entry, pass a shared channel name to
`createIsland(setup, channel)` and call `createBackgroundIsland(setup, channel)`
in the background module. Use a distinct channel for each producer. The
background setup function receives the standard `bindPage()` API for its mount.
The host signals background readiness before queued messages are delivered.

## Declarative LynXML

Enable `pluginIslands()` from `@lynx-js/islands/rsbuild` in the producer build.

### Share a script with a standalone page

Load the main-thread Lynx Runtime IIFE as the first synchronous main script.
The unversioned unpkg URLs below load the latest release by default.
`pluginIslands()` recognizes both versioned and unversioned Runtime URLs.

```xml
<lynx engine-version="4.2">
  <page><text/></page>
  <script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/mts.js"></script>
  <script thread="main">
    let count = 0;
    let label;
    function draw(data) {
      __SetAttribute(label, 'text', data.title + ' ' + ++count);
    }
    LynxRuntime.onRenderPage((data, options) => {
      const root = options.initPage || __GetPageElement();
      label = __GetChildren(root)[0];
      draw(data);
    });
    LynxRuntime.onUpdateData((data, options) => {
      draw(data);
      LynxRuntime.flushElementTree(options);
    });
  </script>
</lynx>
```

The standalone page loads the URL directly. For inline and external Islands,
the plugin replaces the page runtime URLs with the main or background script
prebuilt by `@lynx-js/islands`. Both scripts bundle the corresponding factory
from `@lynx-js/lynx-runtime/scope`.
Each prebuilt script provides one factory on its module's exports object.
A version in the URL governs the standalone page.
On each thread, the loader merges the following scripts in document order
into one function. Each mount runs that function with its own `LynxRuntime`.
Later scripts can use earlier declarations, including those from external
scripts. Avoid duplicate top-level `let` and `const` names within a thread.
Callbacks retain the mount's scope. Bundled dependencies remain shared.

Initial props, replacement props and cleanup reach `onRenderPage`, `onUpdateData` and
`onDestroy` respectively. Use the free `LynxRuntime` identifier in these
scripts. The adapter passes the mounted view through `options.initPage`
on first render. Save the nodes needed by subsequent updates.
`__GetPageElement()` still returns the host page and `__GetElementUniqueID(node)`
returns the native ID of that node. For element creation, use
`__GetElementUniqueID(__GetPageElement())` as the page ID.

For frames without native `<page>` support, use `compileLynxXMLPage` from
`@lynx-js/lynx-xml/transform` on the frame output only. The
[greeting example](../../examples/lynxml-external/xml/greeting.lynxml) sends
the same source to both builds.

### Share background scripts with a standalone page

Include both runtime URLs as the first synchronous script on each thread.
The [paired example](./test/fixtures/paired.lynxml) exercises two mounts
that use the same message names. Business code uses the regular BTS API.

```xml
<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime/dist/iife/bts.js"></script>
<script thread="background">
  const page = LynxRuntime.bindPage();
  page.onMessage('read', () => page.sendMessage('reply', page.getInitData()));
</script>
```

The host loads the background module once per resource. Its setup function
runs for each live mount when the host signals background readiness. Initial
props, replacement props and messages are delivered in order. Disposing a
mount releases its subscriptions. The native page event handler stays with
the host. For a custom host, call `initializeIslandBackground` and signal
`onBackgroundReady` as described below.

### Custom renderers

Pages without the runtime script use the existing renderer contract.
A static `<page>` needs no script. For interaction, set `module.exports.create`
or call `registerIsland(factory)` in the main script. An ESM declaration such as
`export function create()` is unsupported in declarative LynXML. If the main
script leaves `module.exports.create` missing or non-callable, the module
throws when loaded.

The generated renderer appends a
fresh view to `context.container` and passes it to your LynXML `render` method
as `context.root`. You can query children relative to this view without an `id` attribute.
The wrapper removes the view after your optional `dispose`, even on a failed mount,
as long as the view still belongs to the original container.
See the [LynXML example](./skills/lynx-islands/references/lynxml.md).

Build with versions of `@lynx-js/islands` and `@lynx-js/rsbuild-plugin` that
support declarative Islands. For inline resources, check the version of
`@lynx-js/rsbuild-plugin` loaded by the host build, including when
`pluginReactLynx()` registers it automatically. For external bundles, upgrade
the producer build only. The generated module uses the existing `create()` and
`render(context, props)` contract, so existing hosts can load the rebuilt bundle.

## Inline resources

For local resources published with the current bundle, configure
`pluginIslands({ inline: { label: './xml/label.lynxml' } })` alongside
`pluginReactLynx()` in the host build. Paths resolve from the build root. The
plugin reads the XML as a build resource and compiles its main script,
background script and CSS into every entry of the current build.

```tsx
<Island
  entry={{ name: 'label' }}
  props={{ title: 'Hello inline' }}
/>;
```

Application code references the configured ID without importing XML as a module.
An omitted URL or `url: 'default'` selects the resource registered with the calling
Island runtime. The `mode` option only controls external bundle loading and has
no effect on local resources. Each thread registers its
own synchronous module loader, evaluates it on first use and shares the exports
across instances. Renderer state remains independent for each native container.
Background evaluation and `onBackgroundReady` still happen separately from the
initial main-thread render.

Inline LynXML uses the host bundle's engine version and page settings.
The build warns if an inline document declares a different `engine-version`
or sets a root `config` attribute. The host ignores that attribute. Set shared
page options with `pluginLynxConfig()` in the host build. Older hosts without
LynXML document lookup skip these checks.

Inline styles use the current build's CSS pipeline; they are not
isolated from other page styles. Configured resources add to the current package
size even if a particular render does not mount them. Changes are published with
that bundle. See the [combined inline and external example](../../examples/lynxml-external).

The same `inline` option works inside `defineExternalBundleRslibConfig`.
For example, an external `card` bundle can carry its own `badge` resource.
Its main-thread and background entries register the badge before the card entry
executes, while preserving the card's exports. The badge's CSS joins the card's
`<entry>:CSS` section. Loading the card makes its inline dependencies available
without additional bundle requests.

Each bundle uses its own Island runtime registry, so two independently built
cards can both name a local resource `badge`. Keep the Island runtime bundled
with its consumers; externalizing it into a shared runtime would also share
the registry. A bare `{ name: 'badge' }` is local to the runtime resolving it,
so passing it out to a different bundle does not retain its original owner.
Instance nodes and disposal remain independent; event names and styles still
share the page.

Build adapters for other source languages can use `registerInlineIsland(id, load)`
in each bundle's runtime, `mountIsland('default', id, container, props)` on the main thread and
`initializeIslandBackground('default', id)` on the background thread. Keep the loader
and its exports local to their thread; only the `{ name }`
descriptor travels through host props.

## Island producers

For a LynXML external bundle, add `pluginIslands()` from `@lynx-js/islands/rsbuild` alongside `pluginLynx()` in the producer's Rslib configuration. The main-thread entry can then call `registerIsland(factory)`. The plugin exposes the factory as the entry's `create` export. Script-only external entries that export `create` directly can omit `pluginIslands()`.

An external bundle uses the `engine-version` declared by its direct LynXML entries. All LynXML entries in the same bundle must declare the same version or the build fails. JavaScript-only bundles use the configured `engineVersion`, which defaults to `3.5`. Inline resources inherit their containing bundle’s target.

Inline resources use the same producer contract. `registerIsland(factory)` only
exposes the producer module's `create` export; `registerInlineIsland(name, load)`
registers a lazy module loader in the consuming bundle's runtime. The build
generates the latter call on each thread, so producer authors only choose between
`registerIsland(factory)` and exporting `create` directly.

The plugin uses `source.define` to set the build-time flag `__ISLAND__` to the boolean `true` in both inline host and external builds. It applies to both threads and their dependencies in that build environment. Use `if (__ISLAND__)` inside an Island build. Code shared with builds that omit the plugin can use `typeof __ISLAND__ !== 'undefined' && __ISLAND__`. The registration loader only supplies `registerIsland`; it does not inject a local flag declaration or any event helper.

The contract applies to the compiled module. An island can originate from JavaScript, TypeScript, LynXML or another DSL whose compiler emits compatible Lynx sections. The external bundle contains the background entry `<name>`, the main-thread entry `<name>__main-thread`, and optionally `<name>:CSS`. Provide a background section even for a purely visual island. An empty module is sufficient. A background script failure is reported through `onError`; a loaded main-thread renderer can still display its initial props. The loader honors the producer's background `__sectionMap`. The external bundle Rslib preset emits this layout for dual-thread entries.

An ordinary external module or an existing ReactLynx dynamic component can be used with `Island` only if it also implements this producer contract. `Island` does not perform the dynamic-component loader's snapshot preparation or establish its context for nested imports. Use an external import for module exports, `lazy` for ReactLynx dynamic components, and `Island` for producers that implement the lifecycle below.

The main-thread entry exports a `create()` factory that returns an independent renderer for each mount. Implement `render(context, props)` to attach to the host view, `update(props)` to apply new data, and `dispose()` to release owned nodes and listeners. The runtime supplies an `IslandRenderContext` containing the current native `page`, its `pageId`, the resolved `container`, and an `emit(event)` function returning a Promise of the host `onEvent` handler's return value (or `undefined`). Use `context.pageId` to create page-owned nodes and append them to `context.container`. These handles stay on the main thread.

The runtime resolves these handles on every mount and reports a missing page or container before calling the renderer. It does not cache native page handles across reloads. Commit native changes using the producer DSL's rendering mechanism. A Vanilla implementation can call `__FlushElementTree()`.

For first-frame rendering, create visible nodes from the initial props in `render` and let the host flush them. Implement the optional renderer method `onBackgroundReady(props)` when an interaction depends on listeners registered by the background entry. The adapter calls it once on the main thread after that entry has executed, with the latest props. It does not wait for asynchronous setup started by the entry to settle. Producers that depend on that setup must queue requests until it finishes or signal readiness separately. Call `context.emit(event)` whenever the island needs to notify the host of a business event; the host passes any resulting state updates back via `props`. The math example starts its multiplication request here and emits its result to the host via `context.emit`. A producer that draws a Canvas in a background animation callback presents those pixels when the callback runs.

## Other hosts

The root entry point provides the loading and mounting APIs for host adapters in other DSLs.

| Thread     | API                                                      | When to use it                                                                                                                                                         |
| ---------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Either     | `requestIslandBundle(url, mode?)`                        | During render. Uses `'async'` by default; `'sync'` waits up to five seconds on Native. Returns the available bundle name, or `undefined` while loading.                |
| Background | `initializeIslandBackground(url, name)`                  | Resolves with the bundle name after evaluating the logical background entry. Concurrent calls share the fetch and each entry initializes once.                         |
| Main       | `mountIsland(bundleName, name, container, props, emit?)` | Once the bundle name and native container are available. Each container gets an independent renderer, while instances share module evaluation and stylesheet adoption. |

For a host with a mount lifecycle, pass a third argument to `initializeIslandBackground(url, name, isActive)`. The runtime checks `isActive()` after the shared download. An inactive caller receives `undefined` and skips evaluation. Other callers can still use the same bundle.

When background initialization completes, pass the resolved name to the main thread and mount any instance still waiting. Call `onBackgroundReady?.(props)` once on the mounted renderer, using the latest props. Forward later prop changes to `update` and call `dispose` on unmount. Use a new resource URL for a new deployment.

To support producer events in a custom host adapter, pass an `emit(event)` function as the fifth argument to `mountIsland(bundleName, name, container, props, emit)` that forwards serializable events from the main thread to the host's background `onEvent` handler (optionally returning or resolving to a JSON-serializable reply, and ignoring calls after entry replacement or unmount). When `emit` is omitted, `mountIsland` provides a no-op `context.emit` that resolves to `undefined`. A standalone preview adapter that calls `render` itself should also supply `emit`, either resolving to `undefined` or forwarding to a local preview handler, so the producer uses the same contract everywhere.

The [ReactLynx host and Vanilla producer](../../examples/lynxml-external) show these roles in a running application, with the producer's scripts and stylesheet authored in LynXML.

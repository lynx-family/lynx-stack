# Build and mount an Island

Read this reference when packaging an Island producer from any Lynx DSL or embedding it inside a host. Keep source syntax and build tooling native to the producer's DSL. Integration depends on the emitted [Island producer contract](../SKILL.md#implement-a-producer).

## Produce an Island-compatible bundle

For a logical entry named `card`, the external bundle provides:

| Section             | Contract                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `card`              | Background entry, or its mapped name in `__sectionMap`. It can be an empty module for a visual-only Island. |
| `card__main-thread` | Main-thread module exporting `create()`, which returns a fresh renderer per mounted instance.               |
| `card:CSS`          | Optional stylesheet adopted by the Island runtime.                                                          |

The renderer implements `render(context, props)`, `update(props)` and `dispose()`, with an optional `onBackgroundReady(props)` hook. Given an existing `createRenderer` factory, a CommonJS producer can expose it directly:

<!-- eslint-disable import/no-commonjs -- Compiled Lynx sections support CommonJS exports. -->

```js
module.exports.create = createRenderer;
```

Other module formats can use their own export syntax as long as the compiled main-thread module exposes `create`. A registration helper or a particular plugin is not required when the producer already emits this contract.

## Optional build helpers

`defineExternalBundleRslibConfig` can assemble the thread entries and styles into an external bundle. Choose the source compiler or DSL plugin that fits the producer. The following LynXML setup is one supported path.

For `.lynxml` entries, `pluginLynx()` extracts the script and style blocks. The additional `pluginIslands()` from `@lynx-js/islands/rsbuild` supplies the `registerIsland(factory)` shorthand in main-thread `.lynxml` entries:

```js
registerIsland(createLabel);
```

It exposes the supplied factory as the main module's `create` export. The host calls this factory once per mounted instance. Script-only external entries that already export `create` can keep their existing build setup. For a declarative `<page>`, enable `pluginIslands()` even when exporting the factory directly. Host event notifications (`context.emit`) do not depend on `pluginIslands()`.

For example, use this `rslib.config.js` to enable the shorthand for a `label.lynxml` document from the [LynXML authoring guide](./lynxml.md):

<!-- eslint-disable import/no-unresolved -- These packages are resolved in the consuming Rslib project. -->

```js
import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'label',
  source: { entry: { label: './label.lynxml' } },
  plugins: [pluginLynx(), pluginIslands()],
}, { engineVersion: '3.9' });
```

The named entry `label` identifies the Island within the bundle. The bundle uses the document’s declared engine version. When building multiple LynXML entries into one bundle, give them the same `engine-version`. JavaScript-only bundles use the configured `engineVersion`, which defaults to `3.5`. For this LynXML setup, leave `require` unshadowed in the background script so the build can register the document's stylesheet.

`pluginIslands()` also defines `__ISLAND__` as `true` in both thread scripts. If the LynXML source also needs to open directly in a native host for debugging, load the [Direct native preview](./lynxml-direct-preview.md) reference for the guarded entry.

## Compile local resources into the current bundle

When a LynXML Island is published with its consumer, declare it as a build resource:

```js
pluginIslands({ inline: { label: './xml/label.lynxml' } });
```

Use this plugin alongside the host's DSL plugin, such as `pluginReactLynx()`.
Inline resources inherit the host's engine version and page settings. Hosts with
LynXML document lookup warn about a different `engine-version` or an ignored
root `config` attribute. Set shared page options with `pluginLynxConfig()`
in the host build. Older hosts skip these checks.
The path resolves relative to the build root. The build reads and watches the
XML file, extracts both scripts and its stylesheet, and includes the generated
code and CSS in every entry of the current bundle. Application code does not import XML as a
JavaScript module.

For a ReactLynx host:

```jsx
<Island entry={{ name: 'label' }} props={{ title: 'Hello' }} />;
```

The configured ID identifies the same resource in both runtimes. Each runtime
evaluates its own module once on first use. Every mounted view gets a separate
renderer. Main-thread rendering requires no bundle request or wait, while
`onBackgroundReady` still runs only after the background script executes.

Inline styles use the current build's CSS pipeline and are page-scoped. All configured
resources add to the current bundle, even if a particular render does not mount
them. Reload the page after changing a resource; mounted renderers do not have
a hot replacement protocol.

The inline runtime contract is source-language independent. Other build
adapters register thread-local loaders using `registerInlineIsland`, then host
adapters use `mountIsland` and `initializeIslandBackground` with the bundle name `'default'`.

### Inline dependencies inside an external bundle

An external bundle can also carry inline resources. In its Rslib configuration:

<!-- eslint-disable import/no-unresolved -- These packages are resolved in the consuming Rslib project. -->

```js
import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'card',
  source: { entry: { card: './xml/card.lynxml' } },
  plugins: [
    pluginLynx(),
    pluginIslands({ inline: { badge: './xml/badge.lynxml' } }),
  ],
}, { engineVersion: '3.9' });
```

The card's renderer can call `mountIsland('default', 'badge', container, props)`
from its bundled runtime, forward updates and disposal to the child, and notify
the child when background initialization is ready. On the background thread,
initialize the badge with `initializeIslandBackground(undefined, 'badge')`
before starting interactions that depend on it. The outer host continues to load
the card using its bundle URL and logical entry name.

The build prepends registration to each thread entry and preserves the entry's
exports. The inline stylesheet joins the external entry's `<name>:CSS` section.
The child needs no separate download. Rslib's `source.entry` declares the exported
entries; `inline` declares dependencies available inside those entries.

`registerIsland(factory)` exposes a producer's `create` export.
`registerInlineIsland(name, load)` registers the producer module's lazy loader;
the build generates this call on both threads. Producer source does not need
to call both helpers. The background loader evaluates the interaction script,
while the main-thread loader returns the module with its renderer factory.

Resource IDs are local to the bundled Island runtime. Two external bundles may
both register `badge`, provided each bundles its own runtime with its consumers.
An omitted URL or `'default'` selects that runtime's registry, not the outer
page's registry. Passing `{ name: 'badge' }` to code using another runtime does
not retain its original owner. Styles and cross-thread events remain page-scoped;
use suitable class and event names when multiple producers coexist.

## Mount inside another host

The built Island is embedded within another host's UI. The host provides its surrounding UI and a mount container, loads the Island bundle, passes props and manages the renderer's lifecycle. The producer renders its own nodes inside that container.

ReactLynx is one possible host environment. Import `Island` from `@lynx-js/islands/react` and place `<Island entry={{ url: bundleUrl, name: 'label' }} props={{ title: 'Hello' }} onEvent={handleEvent} onError={handleError} />` inside the host's component tree. Only `onError` and `onEvent` accept Island callback functions; `props` must contain only JSON-serializable basic data because non-serializable values such as functions are lost across threads and cannot be received inside the Island. The ReactLynx adapter manages the container, background event registration, and renderer lifecycle, and the Island runtime loads the renderer and adopts its stylesheet.

For a bundle that must participate in the first frame when available within the wait budget, use `entry={{ url: bundleUrl, name: 'label', mode: 'sync' }}`. On Native, this calls `fetchBundle().wait(5)` when the resource is still pending. The default `'async'` mode uses immediately available resources and otherwise keeps loading without blocking. A timed-out wait or a platform without `wait()` uses asynchronous completion. Both modes share the request and result, and changing the mode keeps an already mounted renderer. Background initialization still triggers `onBackgroundReady` separately.

Hosts written in other Lynx DSLs can integrate the same bundle through their own adapters using the shared `@lynx-js/islands` runtime. Follow the [host integration contract](../SKILL.md#integrate-an-island-into-a-host) for loading, mounting, background readiness, updates and disposal.

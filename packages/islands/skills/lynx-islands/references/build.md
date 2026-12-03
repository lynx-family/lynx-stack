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

For `.lynxml` entries, `pluginLynx()` extracts the script and style blocks. The additional `pluginIslands()` from `@lynx-js/islands/rsbuild` supplies the `registerIsland(factory)` shorthand:

```js
registerIsland(createLabel);
```

It exposes the supplied factory as the main module's `create` export. The host calls this factory once per mounted instance. Producers that already export `create` can keep their existing registration and build setup.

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

The named entry `label` identifies the Island within the bundle. Match the build's `engineVersion` to the document. For this LynXML setup, leave `require` unshadowed in the background script so the build can register the document's stylesheet.

`pluginIslands()` also defines `__ISLAND__` as `true` in both thread scripts. If the LynXML source also needs to open directly in a native host for debugging, load the [Direct native preview](./lynxml-direct-preview.md) reference for the guarded entry.

## Mount inside another host

The built Island is embedded within another host's UI. The host provides its surrounding UI and a mount container, loads the Island bundle, passes props and manages the renderer's lifecycle. The producer renders its own nodes inside that container.

ReactLynx is one possible host environment. Import `Island` from `@lynx-js/islands/react` and place `<Island entry={{ url: bundleUrl, name: 'label' }} props={{ title: 'Hello' }} />` inside the host's component tree. The ReactLynx adapter manages the container and renderer lifecycle, and the Island runtime loads the renderer and adopts its stylesheet.

For a bundle that must participate in the first frame when available within the wait budget, use `entry={{ url: bundleUrl, name: 'label', mode: 'sync' }}`. On Native, this calls `fetchBundle().wait(5)` when the resource is still pending. The default `'async'` mode uses immediately available resources and otherwise keeps loading without blocking. A timed-out wait or a platform without `wait()` uses asynchronous completion. Both modes share the request and result, and changing the mode keeps an already mounted renderer. Background initialization still triggers `onBackgroundReady` separately.

Hosts written in other Lynx DSLs can integrate the same bundle through their own adapters using the shared `@lynx-js/islands` runtime. Follow the [host integration contract](../SKILL.md#integrate-an-island-into-a-host) for loading, mounting, background readiness, updates and disposal.

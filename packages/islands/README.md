# @lynx-js/islands

Render inline or external islands written in one Lynx DSL inside a host written in another. The host owns the page and the island's container. The island renderer owns the native nodes inside that container.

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

The required `entry` object identifies a logical entry by `name`. Set `url` for an external bundle or omit it for an entry compiled into the host. For a reusable configuration, import the `IslandEntry` type from `@lynx-js/islands/react`.

Pass native view attributes to `Island`, including `id`, `className`, `style`, accessibility attributes, event handlers and refs. Use `props` for the producer's serializable data and `onError` to handle loading or rendering errors.

When the resource is ready, the island renders with the host's first frame. Preloading the bundle URL before opening the page makes this possible. A pending request lets the host display its first frame immediately. Both threads request the resource during render. Background initialization shares the request in its runtime and signals the renderer after the background entry has executed.

Prop updates reuse the same renderer. Changing `entry.url` or `entry.name` disposes the previous renderer and mounts the new one in the same host view when its resource is ready. Unmounting releases the current instance.

## Inline an island in the host bundle

Use the resource producer's plugins to compile entries for a native host. Each top-level key identifies a host entry in the Rsbuild configuration.

```ts
import { pluginInlineResources } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

pluginInlineResources({ host: { card: './src/card.lynxml' } }, [pluginLynx()]);
```

Omit the bundle URL to mount the inline resource. The host initializes its background script on demand and adopts its stylesheet when the first instance mounts. See the [inline island example](../../examples/island-inline).

```tsx
<Island entry={{ name: 'card' }} props={{ title: 'Hello' }} />;
```

## Island producers

The contract applies to the compiled module. An island can originate from JavaScript, TypeScript, LynXML or another DSL whose compiler emits compatible Lynx sections. The external bundle contains the background entry `<name>`, the main-thread entry `<name>__main-thread`, and optionally `<name>:CSS`. The loader honors the producer's background `__sectionMap`. The external bundle Rslib preset emits this layout for dual-thread entries.

The main-thread entry exports a `create()` factory that returns an independent renderer for each mount. Implement `render(selector, props)` to attach to the host view, `update(props)` to apply new data, and `dispose()` to release owned nodes and listeners. Commit native changes using the producer DSL's rendering mechanism. A Vanilla implementation can call `__FlushElementTree()`.

For first-frame rendering, create visible nodes from the initial props in `render` and let the host flush them. Implement the optional renderer method `onBackgroundReady(props)` when an interaction depends on listeners registered by the background entry. The adapter calls it once on the main thread after that entry has executed, with the latest props. The math example starts its multiplication request here. A producer that draws a Canvas in a background animation callback presents those pixels when the callback runs.

## Other hosts

The root entry point provides three functions for implementing a host adapter in another DSL.

| Thread     | API                                              | When to use it                                                                                                                                                         |
| ---------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Either     | `requestIslandBundle(entry)`                     | During first render. Returns the bundle name immediately if ready, or `undefined` while loading.                                                                       |
| Background | `initializeIslandBackground(entry, name)`        | Resolves with the bundle name after evaluating the logical background entry. Concurrent calls share the fetch and each entry initializes once.                         |
| Main       | `mountIsland(bundleName, name, selector, props)` | Once the bundle name and native container are available. Each container gets an independent renderer, while instances share module evaluation and stylesheet adoption. |

When background initialization completes, pass the resolved name to the main thread and mount any instance still waiting. Call `onBackgroundReady?.(props)` once on the mounted renderer, using the latest props. Forward later prop changes to `update` and call `dispose` on unmount. Use a new resource URL for a new deployment.

The [ReactLynx host and Vanilla producer](../../examples/lynxml-external) show these roles in a running application, with the producer's scripts and stylesheet authored in LynXML.

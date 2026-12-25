# Island runtime contracts

Use this reference for a custom producer or a consumer in another DSL. The [LynXML plugin](./build.md) and [ReactLynx component](./reactlynx.md) already implement their respective sides.

## Producer

For a logical entry named `card`, the external bundle provides:

| Section             | Contract                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `card`              | Background entry, or its mapped name in `__sectionMap`. It can be an empty module for a visual-only Island. |
| `card__main-thread` | Main-thread module exporting `create()`, which returns a fresh renderer per mounted instance.               |
| `card:CSS`          | Optional stylesheet adopted by the Island runtime.                                                          |

A custom producer can export its own factory in any supported module format. For example, a compiled CommonJS entry can expose an existing factory directly.

<!-- eslint-disable import/no-commonjs -- Compiled Lynx sections support CommonJS exports. -->

```js
module.exports.create = createRenderer;
```

Return a fresh renderer per `create()` call. Keep native handles on the main thread. Use the `IslandModule<Props>`, `IslandRenderer<Props>`, `IslandRenderContext` and `IslandEvent` types from `@lynx-js/islands`.

- `render(context, props)` draws the first frame synchronously inside `context.container`. Use `context.pageId` to create nodes. The host supplies the current `context.page` and [`context.emit` for host events](#handle-host-events).
- `update(props)` applies new props to the same instance, including updates before background startup.
- Optional `onBackgroundReady(props)` starts background work with the latest props. For raw context messages, register the request listener during background module evaluation. Register a separate reply listener for each instance before its first request.
- `dispose()` releases owned nodes, subscriptions and handles, even after a partial render.

Test both startup orders with two mounts. Check that early updates reach the right instance and that disposing one leaves the other working.

### JavaScript producers using Lynx Runtime

Import `createIsland` from `@lynx-js/islands/runtime` and export `const create = createIsland(setup)` from the main entry. Each mount calls `setup(LynxRuntime)` with its own main-thread API. Read the mount root from `options.initPage` in `onRenderPage`.

For paired scripts, use `createIsland(setup, channel)` and register `createBackgroundIsland(setupBackground, channel)` from the same package entry in the background module. Choose a unique channel per producer. Call `LynxRuntime.bindPage()` inside `setupBackground` for each mount. The [shared LynXML workflow](./lynxml.md) generates both registrations automatically.

### Existing LynXML renderers

With `pluginIslands()`, `registerIsland(factory)` exposes the main-thread `create` export. A script-only producer that already exports `create` can keep its own build. For declarative custom renderers, the plugin supplies `context.root` and removes that view on disposal. Script-only renderers manage their children under `context.container`.

Use the generated factory for shared Runtime pages. They need no manual registration or `__ISLAND__` branch.

### Handle host events

A custom renderer sends business events through `context.emit`. The consumer can update props or [return a reply](./reactlynx.md#handle-host-events). Use a string `type` and JSON-serializable fields. In shared Runtime scripts, `LynxRuntime.sendMessage` connects the two threads of a single mount.

This main script uses the first text node in `<page><text>Submit</text></page>` as a button. Each factory call owns its listener and ignores replies after disposal.

```js
registerIsland(() => {
  let button, raw, emit;

  function onTap() {
    void emit({ type: 'submit' }).then(reply => {
      if (!button || !reply) return;
      __SetAttribute(raw, 'text', reply.status);
      __FlushElementTree();
    });
  }

  return {
    render(context) {
      emit = context.emit;
      button = __GetChildren(context.root)[0];
      raw = __GetChildren(button)[0];
      __AddEventListener(button, 'tap', onTap, {});
    },
    dispose() {
      if (button) __RemoveEventListener(button, 'tap', onTap, {});
      button = raw = emit = undefined;
    },
  };
});
```

## Consumer

The [ReactLynx adapter](./reactlynx.md) handles these steps automatically. For another DSL, use the root exports of `@lynx-js/islands`. The host owns the container. Choose CSS classes and raw event names that avoid collisions on the host page.

1. Call `requestIslandBundle(url, mode)` during render. If the bundle is pending, commit the container while loading continues.
2. On the background thread, call `initializeIslandBackground(url, name, () => active)`. Set `active` to false on replacement or disposal. Forward the resolved bundle name and readiness only to an active mount. Other consumers can reuse the download.
3. On the main thread, call `mountIsland(bundleName, name, container, props, emit?)` once the bundle and container are available. Reuse any first-frame mount. If the host supports events, supply a main-thread `emit` callback and ignore calls after disposal.
4. Forward changes to `update(props)`. Once mounted and the background entry has executed, call the optional `onBackgroundReady(props)` once with current props. Call `dispose()` on removal or replacement.

For inline resources, the build registers a lazy loader on each thread via `registerInlineIsland(name, load)`. Use `'default'` as the local bundle name for `mountIsland` and `initializeIslandBackground`. Each module is evaluated once per registry. Each mount still gets its own renderer.

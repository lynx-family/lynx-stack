# Island Runtime Contracts (JS/TS Renderers and Host Adapters)

Use this reference for a custom JS/TS producer or a host adapter in another DSL.
For `.lynxml` producers, use the standard `<page>` + `LynxRuntime` workflow in
[`lynxml.md`](./lynxml.md). For ReactLynx consumers, use
[`reactlynx.md`](./reactlynx.md).

## Producer

For a logical entry named `card`, the external bundle provides:

| Section             | Contract                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `card`              | Background entry, or its mapped name in `__sectionMap`. Can be empty for a visual-only Island. |
| `card__main-thread` | Main-thread module exporting `create()`, returning a fresh renderer per mounted instance.      |
| `card:CSS`          | Optional stylesheet adopted by the Island runtime.                                             |

### JS/TS Producers Using `LynxRuntime`

Import `createIsland` from `@lynx-js/islands/runtime` and export
`export const create = createIsland(setup)` from the main entry. Each mount
calls `setup(LynxRuntime)` with its own scoped main-thread API; read the mount
root from `options.initPage` in `onRenderPage`.

For paired scripts, pass a unique channel name to
`createIsland(setup, channel)` and register
`createBackgroundIsland(setupBackground, channel)` from `@lynx-js/islands/runtime`
in the background module. Call `LynxRuntime.bindPage()` inside
`setupBackground` for each mount.

### Handle host events

When a JS/TS producer needs direct host business events via `context.emit(event)`
(handled by ReactLynx's `onEvent`), export a `create()` factory returning an
`IslandRenderer<Props>` (`render`, `update`, optional `onBackgroundReady`,
`dispose`):

- `render(context, props)` draws the first frame synchronously inside
  `context.container` using `context.pageId` to create page-owned nodes.
- `update(props)` applies new props to the same instance, including updates
  before background startup.
- Optional `onBackgroundReady(props)` starts background work with the latest
  props.
- `dispose()` releases owned nodes, subscriptions, and handles, even after a
  partial render.

```ts
import type { IslandRenderContext, IslandRenderer } from '@lynx-js/islands';
import type { ElementRef } from '@lynx-js/type-element-api';

export function create(): IslandRenderer<{ label: string }> {
  let container: ElementRef | undefined;
  let button: ElementRef | undefined;
  let raw: ElementRef | undefined;
  let emit: IslandRenderContext['emit'] | undefined;
  const tapOptions = {};

  function onTap() {
    void emit?.({ type: 'submit' }).then(reply => {
      if (!button || !raw || !reply) return;
      __SetAttribute(
        raw,
        'text',
        String((reply as { status?: string }).status ?? ''),
      );
      __FlushElementTree();
    });
  }

  return {
    render(context, props) {
      container = context.container;
      emit = context.emit;
      button = __CreateText(context.pageId);
      raw = __CreateRawText(props.label);
      __AppendElement(button, raw);
      __AppendElement(container, button);
      __AddEventListener(button, 'tap', onTap, tapOptions);
    },
    update(props) {
      if (raw) __SetAttribute(raw, 'text', props.label);
    },
    dispose() {
      if (button) {
        __RemoveEventListener(button, 'tap', onTap, tapOptions);
        if (container) __ReplaceElements(container, undefined, [button]);
      }
      container =
        button =
        raw =
        emit =
          undefined;
    },
  };
}
```

Test both startup orders with two simultaneous mounts: verify early prop updates
reach the right instance and disposing one leaves the other working.

## Consumer

The [ReactLynx adapter](./reactlynx.md) handles these steps automatically. For
another DSL, use the root exports of `@lynx-js/islands`. The host owns the
container; choose CSS class names and event names that avoid collisions on the
host page.

1. Call `requestIslandBundle(url, mode)` during render. If the bundle is
   pending, commit the container while loading continues.
2. On the background thread, call
   `initializeIslandBackground(url, name, () => active)`. Set `active` to
   `false` on replacement or disposal, and forward readiness only to an active
   mount.
3. On the main thread, call
   `mountIsland(bundleName, name, container, props, emit?)` once the bundle and
   container are available. Reuse any first-frame mount. Supply a main-thread
   `emit` callback if the host supports producer events and ignore calls after
   disposal.
4. Forward prop changes to `update(props)`. Once mounted and background
   evaluation completes, call `onBackgroundReady?.(props)` once with current
   props. Call `dispose()` on removal or replacement.

For inline resources, the build registers a lazy loader on each thread via
`registerInlineIsland(name, load)`. Use `'default'` as the local bundle name for
`mountIsland` and `initializeIslandBackground`.

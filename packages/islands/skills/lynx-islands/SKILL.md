---
name: lynx-islands
description: Use @lynx-js/islands to embed UI across Lynx DSLs. Apply when consuming an island in a host, implementing a host adapter, or authoring a producer that exports an island renderer.
---

# Embed UI across Lynx DSLs

The host owns the container and its attributes. The producer owns the nodes it renders inside that container. Agree on a logical entry name and serializable props so each side can use its own DSL.

## Integrate an island into a host

For a ReactLynx host, import `Island` from `@lynx-js/islands/react`. Pass `entry={{ url: bundleUrl, name: 'card' }}` to identify the bundle and its logical entry, and pass producer data as `props`. For an entry compiled into the host with `pluginInlineResources`, pass `entry={{ name: 'card' }}`. Put container attributes directly on `Island`. The component manages loading, mounting, updates and disposal.

Host adapters in other DSLs coordinate loading and mounting with the root exports from `@lynx-js/islands`.

1. During render, call `requestIslandBundle(entry)`. When the main thread gets a bundle name immediately, mount as soon as the container exists so the island can appear in the host's first frame. On a cache miss, commit the container and keep loading.
2. On the background thread, call `initializeIslandBackground(entry, name)`. When it resolves, deliver the resolved bundle name and readiness to the main thread. Ignore completions for a container that has unmounted or switched entries.
3. On the main thread, call `mountIsland(bundleName, name, selector, props)` once per mounted instance. Reuse an instance created on the first frame. Once it is mounted and the background entry has executed, call its optional `onBackgroundReady` once with the latest props. Forward prop changes to `update` and call `dispose` on removal or replacement.

## Implement a producer

Keep the producer's source format and build tooling native to its DSL. For a logical entry named `card`, the external bundle provides a background section `card` (or its mapping in `__sectionMap`), a main-thread section `card__main-thread` and an optional stylesheet `card:CSS`.

The compiled main-thread module exports `create()`. Return a fresh renderer per call. Keep node handles, listeners and interaction state on that instance so two hosts can mount the same module independently. TypeScript producers can use the exported `IslandModule<Props>` and `IslandRenderer<Props>` types.

| Renderer method            | Producer responsibility                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `render(selector, props)`  | Mount into the existing host container. Create first-frame content synchronously from the initial props.    |
| `update(props)`            | Apply the latest props to the same instance. Updates can arrive while background initialization is pending. |
| `onBackgroundReady(props)` | Start work that depends on the background entry. Implement this hook when the producer needs it.            |
| `dispose()`                | Detach owned nodes and listeners. Handle cleanup even if the initial render only partially completed.       |

For a producer written in `.lynxml`, use the [LynXML authoring guide](./references/lynxml.md) for the document structure, script syntax and a complete renderer.

## Start cross-thread interactions

A warm bundle can render before the background entry executes. On a cold load the background entry can execute before the main renderer mounts. For request/reply interactions, register the background request listener during entry evaluation. In `onBackgroundReady`, register the instance's reply listener before sending its first request. Correlate replies with the instance. If background setup is asynchronous, have the listener hold requests until setup finishes.

When testing an interactive producer, exercise both startup orders and mount two instances. Check that each gets its own first reply, prop updates reach the existing instance, and disposing one leaves the other working.

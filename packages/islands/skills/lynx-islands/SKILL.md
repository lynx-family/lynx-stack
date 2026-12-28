---
name: lynx-islands
description: |
  Produce or embed Lynx Islands with `@lynx-js/islands`. Use for ReactLynx `<Island>` integration, inline or external Island builds, sharing a `.lynxml` source across pages, Frames, and embedded UI, and implementing JS/TS Island renderers or host adapters.
---

# Lynx Islands

The **producer** owns the UI inside the Island. The **consumer** owns the host
container and supplies JSON-serializable props. Agree on the entry name and
props. Load only trusted scripts and bundles.

## Producer

- [Author shared LynXML](./references/lynxml.md) — Share one `<page>` + `LynxRuntime` document across native pages, Frames, and Islands.
- [Build the output](./references/build.md) — Serve native XML or build an external Island bundle. For inline use, give the consumer the original XML.
- [Implement a JS/TS custom renderer](./references/runtime.md#producer) — Use `createIsland` or the explicit `create()` / `context.emit` contract in JS/TS modules.

## Consumer

- [Mount in ReactLynx](./references/reactlynx.md) — Use the bundle URL and entry name for an external Island. Pass new props to update it.
- [Bundle an inline Island](./references/build.md#consumer) — Register the XML in the consuming build and mount by name.
- [Implement a host adapter](./references/runtime.md#consumer) — Coordinate loading, mounting, updates, and disposal in another DSL.

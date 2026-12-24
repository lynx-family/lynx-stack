---
name: lynx-islands
description: Use @lynx-js/islands to produce shared LynXML pages and Islands, consume inline or external Islands in ReactLynx, or implement a custom renderer or host adapter.
---

# Lynx Islands

The **producer** owns the UI inside the Island. The **consumer** owns the host container and supplies JSON-serializable props. Agree on the entry name and props. Load only trusted scripts and bundles.

## Producer

- [Author LynXML](./references/lynxml.md) — Share one `<page>` and standard `LynxRuntime` scripts across native pages, Frames and Islands.
- [Build the output](./references/build.md) — Serve native XML or build an external Island bundle. For inline use, give the consumer the original XML.
- [Implement a custom renderer](./references/runtime.md#producer) — Use the renderer lifecycle and `context.emit` when direct host events are required.

## Consumer

- [Mount in ReactLynx](./references/reactlynx.md) — Use the bundle URL and entry name for an external Island. Pass new props to update it.
- [Bundle an inline Island](./references/build.md#consumer) — Register the XML in the consuming build and mount by name.
- [Implement a host adapter](./references/runtime.md#consumer) — Coordinate loading, mounting, updates and disposal in another DSL.

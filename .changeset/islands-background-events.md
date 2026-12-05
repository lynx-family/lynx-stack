---
"@lynx-js/islands": minor
---

Support direct background-to-background business events from an Island producer to its mounted host via `emitIslandEvent(instanceId, event)`, `registerIslandEventListener(instanceId, listener)`, and the ReactLynx `Island` `onEvent` prop, routed through `GlobalEventEmitter` per mount without adding custom globals on `lynx`.

Pass `{ instanceId }` as the second argument to `onBackgroundReady(props, context)`, inject `emitIslandEvent` for `.lynxml` background scripts in `pluginIslands()`, and document that only `onEvent` and `onError` accept Island callback functions while `props` must remain JSON-serializable data.

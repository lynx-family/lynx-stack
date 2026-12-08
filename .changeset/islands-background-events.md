---
"@lynx-js/islands": minor
---

Support direct background-to-background business events from an Island producer to its mounted host via `emitIslandEvent(instanceId, event)`, `registerIslandEventListener(instanceId, listener)`, and the ReactLynx `Island` `onEvent` prop. A single `GlobalEventEmitter` event carries the instance ID, without retaining a host event name per mount or adding custom globals on `lynx`.

Use plain TypeScript interfaces for events: only a string `type` is required, and producers remain responsible for JSON-serializable payloads. `onEvent` and `onError` accept explicit `undefined`. `onEvent` runs without a receiver; only synchronous exceptions go to the host error handler, so async callbacks must handle their own rejections.

ReactLynx passes `{ instanceId }` as the optional second argument to `onBackgroundReady`. Existing hosts and standalone previews can still pass just `props`; producers should read `context?.instanceId` before emitting host events. Custom hosts can use `allocateIslandInstanceId()` on the background thread for each mount, subscribe using that ID, and call the returned cleanup on entry replacement or unmount. An empty ID neither registers a listener nor emits an event.

Inject `emitIslandEvent` for `.lynxml` background scripts in `pluginIslands()` and document that only `onEvent` and `onError` accept Island callback functions while `props` must remain JSON-serializable data.

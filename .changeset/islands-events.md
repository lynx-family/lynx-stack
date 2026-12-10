---
"@lynx-js/islands": minor
---

Support business events from an Island producer to its mounted host via `context.emit(event)` on `IslandRenderContext` and the ReactLynx `Island` `onEvent` prop.

`render(context, props)` receives `context.emit(event): Promise<Result | undefined>` on the main thread (supplied via the optional fifth `emit` argument to `mountIsland`, defaulting to a no-op that resolves to `undefined`). Producers can fire one-way notifications and receive updated host state back through `props`, or await the returned Promise to read a JSON-serializable value returned (or resolved) by the host's `onEvent(event)` handler—without requiring a background script, build plugin, or `GlobalEventEmitter` key.

Use plain TypeScript interfaces for events: only a string `type` is required, and event and return-value payloads must remain JSON-serializable. `onEvent` and `onError` accept explicit `undefined`. `onEvent` runs on the background thread without a `this` receiver; synchronous exceptions and rejected Promises from `onEvent` report through `onError` (or `lynx.reportError` by default) and resolve `context.emit(event)` to `undefined`. Removing `onEvent`, switching entries, or unmounting cancels any pending `context.emit(event)` Promises to `undefined`, and adding or updating `onEvent` updates the event bridge on the existing mount without remounting the renderer.

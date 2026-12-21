---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/LynxFetchEvent.ts,mainthread/TemplateManager.ts,mainthread/crossThreadHandlers/registerFetchEventHandler.ts,transferredResponse.ts,decodeWorker/**,background/background-apis/{createFetchWithEvent,createChunkLoading}.ts}"
---

Every resource a `<lynx-view>` fetches asynchronously goes through its `fetch` event (`LynxFetchEvent`, modeled on the service worker `FetchEvent`). When adding a new `fetch()` to web-core's decode worker or background thread, route it through the event: template bundles through `TemplateManager.fetchBundle` with the view as `fetchEventTarget`, background-thread http(s) requests through `createFetchWithEvent`.

Keep the main thread to dispatching the event and forwarding the body. Do not read a response body on the main thread (no `arrayBuffer()`/`text()`): post it with `transferResponse`, which transfers the `ReadableStream`, or, where streams are not transferable, pumps chunks over a `MessagePort` with their `ArrayBuffer`s transferred. Fire the event on the main thread before posting work to a worker when the main thread starts that work, so an unanswered event adds no round trip.

Keep service worker semantics: `respondWith()` only during the synchronous dispatch and once, it stops propagation, and a rejected promise, non-`Response`, used body, or `error`/`opaque`/`opaqueredirect` response is a network error (`TypeError`); `blob:` and `data:` urls are not intercepted. Synchronous loads (sync XHR in `readScript` and the main thread script realm's `loadScriptSync`) cannot wait for `respondWith()` and are not intercepted.

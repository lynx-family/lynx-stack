---
"@lynx-js/web-core": minor
---

Add the `@lynx-js/web-core/background` and `@lynx-js/web-core/endpoints` entries, so that another runtime can run the background thread worker without the main thread code of `@lynx-js/web-core`.

- `@lynx-js/web-core/background` is the worker entry, a side-effect module to import as the body of a module `Worker`.
- `@lynx-js/web-core/endpoints` exports the RPC endpoints of the worker, for `Rpc` from `@lynx-js/web-worker-rpc`, and the types of their payloads and of the `WorkerStartMessage` that starts a card.

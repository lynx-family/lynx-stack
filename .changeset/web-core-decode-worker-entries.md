---
"@lynx-js/web-core": minor
---

Add the experimental `@lynx-js/web-core/decode-worker` and `@lynx-js/web-core/decode-worker/client` entries, so that another package can load bundles through the worker of `@lynx-js/web-core` with its own page side.

- `@lynx-js/web-core/decode-worker` is the worker entry, a side-effect module to import as the body of a module `Worker`.
- `@lynx-js/web-core/decode-worker/client` exports the types of the worker's messages, `TemplateSectionLabel`, `templateAcceptHeader`, and `dispatchFetchEvent`, `transferResponse` and `LynxFetchEvent` for the `fetch` event of `<lynx-view>`.
- The `load` message has a new optional field `rawSections`. The worker posts the listed sections as the bytes they have in the bundle instead of decoding them.

---
applyTo: "packages/web-platform/web-core/ts/client/background/**,packages/web-platform/web-core/tests/background-js-context.spec.ts"
---

Keep the background `getJSContext()` local to one card, including in a shared worker. It must not share listeners or send RPC messages through `getCoreContext()`, the background thread's channel to the main thread.

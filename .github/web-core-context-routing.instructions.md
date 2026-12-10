---
applyTo: "packages/web-platform/web-core/ts/{client,server}/**,packages/web-platform/web-core/tests/*context*.spec.ts"
---

Keep background `getJSContext()` and browser main-thread `getCoreContext()` local to one card. Neither shares listeners with the RPC channel. During SSR, both script context getters return empty objects without event methods.

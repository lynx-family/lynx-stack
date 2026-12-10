---
'@lynx-js/web-core': patch
---

Support `lynx.getJSContext()` on the background thread and `lynx.getCoreContext()` on the main thread for synchronous events within the same card. During SSR, `getCoreContext()` returns an empty object like `getJSContext()`. Cross-thread routing is unchanged.

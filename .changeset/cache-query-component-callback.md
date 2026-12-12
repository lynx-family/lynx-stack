---
"@lynx-js/cache-events-webpack-plugin": patch
---

Defer `lynx.QueryComponent` callbacks that resolve before async entry startup settles so they replay after deferred `globalThis.loadDynamicComponent` calls have populated dynamic component exports.

---
"@lynx-js/cache-events-webpack-plugin": patch
---

Flush matching buffered `globalThis.loadDynamicComponent` calls before invoking `lynx.QueryComponent` callbacks that resolve while async entry startup is still pending, so dynamic component exports are populated without blocking top-level awaited imports or startup cleanup.

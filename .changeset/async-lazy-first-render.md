---
"@lynx-js/react": patch
---

Allow lazy components imported with `mode: 'async'` to render on the first screen when `lynx.fetchBundle` delivers a cached result immediately. Reuse the available background section during hydration to avoid remounting the component. Cache misses still load asynchronously.

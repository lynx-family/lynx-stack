---
"@lynx-js/react": patch
---

Allow lazy components imported with `mode: 'async'` to render on the first screen when `lynx.fetchBundle` delivers a cached result immediately. When the engine also delivers the background response inline, hydration can keep the component mounted. Cache misses still load asynchronously.

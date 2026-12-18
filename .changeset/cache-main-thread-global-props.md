---
"@lynx-js/lynx-runtime": patch
"@lynx-js/cache-events-webpack-plugin": patch
---

Buffer early main-thread `updateGlobalProps` calls alongside `renderPage` during asynchronous startup and replay both in arrival order.

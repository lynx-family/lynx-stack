---
"@lynx-js/lynx-runtime": patch
---

Slim down `@lynx-js/lynx-runtime` bundle size by shortening runtime error messages, deduplicating MTS Engine event wiring and pipeline option copying, and removing the unused `BTSPageRuntime` methods (`getId`, `onConfigChanged`, `onEnterForeground`, `onEnterBackground`) while preserving opaque page handle identity via `bindPage()`.

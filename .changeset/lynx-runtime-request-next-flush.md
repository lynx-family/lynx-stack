---
"@lynx-js/lynx-runtime": patch
---

Add `requestNextFlush()` to `@lynx-js/lynx-runtime/mts` (and `/iife/mts`) to coalesce repeated optionless page-root flushes into a single host animation frame callback while keeping explicit `flushElementTree(options)` calls independent and invalidating pending requests on reload and destruction.

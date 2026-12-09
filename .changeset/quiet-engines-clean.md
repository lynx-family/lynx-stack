---
"@lynx-js/web-core": patch
---

Move `__DestroyLifetime` listeners from `lynx.getEngine()` to `lynx.getNative()` on both threads. Render and data updates remain on `lynx.getEngine()`; both sources are listener-only and scoped to the card.

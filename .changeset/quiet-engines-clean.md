---
"@lynx-js/web-core": patch
---

Support `lynx.getEngine().addEventListener('__DestroyLifetime', callback)` in background scripts. Dispatch the event before the background lifetime hook and card teardown, with listeners scoped to each card.

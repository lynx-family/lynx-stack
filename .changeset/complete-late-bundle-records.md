---
"@lynx-js/web-core": patch
---

Fix blank `<lynx-view>`s when a bundle finished loading before the view was ready. The decoded sections were not kept, and later views of the same URL received an empty bundle from the cache.

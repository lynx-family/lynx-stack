---
"@lynx-js/web-core": patch
---

Fix CSS rules with an attribute selector not applying on web: `.a[data-x="1"]` was decoded from a `.web.bundle` into the invalid selector `.a[[data-x="1"]]`. Existing bundles are fixed by updating `@lynx-js/web-core`, without being rebuilt.

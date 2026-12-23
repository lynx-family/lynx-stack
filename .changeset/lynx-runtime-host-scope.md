---
'@lynx-js/lynx-runtime': patch
---

Extract internal main-thread operations that accept a host and background runtime binding that accepts a page scope. Existing page APIs keep their current signatures and behavior.

---
'@lynx-js/lynx-runtime': patch
---

Allow internal hosts to reuse main-thread operations and trigger teardown, and bind the background runtime to an explicit page scope. Existing page APIs keep their current signatures and behavior.

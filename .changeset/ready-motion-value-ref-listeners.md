---
"@lynx-js/motion": patch
---

Wait for main-thread Motion values before subscribing so tab indicators and other Motion listeners keep receiving updates when initialization is delayed. Ignore missing refs during teardown.

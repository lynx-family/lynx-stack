---
'@lynx-js/web-core': patch
---

Fix list rendering when multiple updates arrive before the next microtask. Web now mounts surviving rows at their final indices and recycles each removed DOM row once.

---
"@lynx-js/web-core": patch
---

Fix the uncaught `SyntaxError` on web when a lazy bundle has no main-thread code, for example an `import()` of a module that holds only data.

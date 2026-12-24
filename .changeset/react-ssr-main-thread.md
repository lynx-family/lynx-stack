---
'@lynx-js/react': minor
'@lynx-js/web-core': patch
---

Add the `enableMainThread` server rendering option to bind compiled main-thread events, refs and gestures on existing SSR elements before the first background render. Captured values and ref initializers are included in the document. Lynx for Web keeps this metadata out of the application dataset.

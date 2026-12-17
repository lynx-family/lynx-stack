---
"@lynx-js/web-core": patch
---

Support `__LoadLepusChunk` for sibling chunks in SSR (`executeTemplate`), align SSR page Element PAPIs (`__GetPageElement`, idempotent `__CreatePage`, `__AddDataset`), and forward the CSP `nonce` to inline scripts created by `loadScriptSync`.

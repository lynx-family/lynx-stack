---
"@lynx-js/template-webpack-plugin": minor
---

**Breaking change** Remove the public `LynxEncodePlugin.encodePool` getter and the JavaScript worker pool. The plugin now calls TASM `encodeAsync` directly. Native encodes run in parallel and TASM falls back to WASM on unsupported platforms. WASM encoding now runs on the calling thread.

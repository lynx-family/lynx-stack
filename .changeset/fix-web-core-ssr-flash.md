---
"@lynx-js/web-core": patch
---

Preserve `lynx-view` visibility when removing the `ssr` attribute before the client bundle finishes loading. Previously, `LynxView` removed `ssr` as soon as `LynxViewInstance` loaded, causing `lynx-view` to fall back to `display: none` and flash blank until the first `__FlushElementTree()`.

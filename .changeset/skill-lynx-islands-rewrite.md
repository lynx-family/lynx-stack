---
"@lynx-js/islands": patch
---

Rewrite the `lynx-islands` skill to standardize `.lynxml` Island producers on `<page>` + version-pinned `LynxRuntime` `<script src>` while keeping custom `create()` / `context.emit` renderers in JS/TS modules.

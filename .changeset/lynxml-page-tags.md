---
"@lynx-js/web-core": minor
---

Lower declarative `<page>` markup tags in single-file Lynx XML (`.lynxml`) into `lepusCode.root` (wrapped in a `{ once: true, capture: true }` `__RenderPage` listener on `lynx.getEngine()`), loading an optional `<script thread="main">` verbatim from the sibling `lepusCode["main-thread"]` chunk via `__LoadLepusChunk("main-thread")`, with static Element PAPI code generation and compile-time validation of reserved Web attributes and loader config keys.

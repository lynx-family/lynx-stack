---
"@lynx-js/skill-vanilla-lynx": patch
---

Replace the hand-written JS global checker in `check-lynxml` with TypeScript type-driven validation for Element PAPI, `lynx`, `LynxRuntime`, and thread globals, with graceful fallback when `typescript` is unavailable.

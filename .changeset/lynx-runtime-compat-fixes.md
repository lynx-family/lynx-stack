---
"@lynx-js/lynx-runtime": patch
---

Share MTS host state across module re-evaluations on the same `lynx` host so entry reloads do not duplicate host listeners, and emit declarations from `tsconfig.build.json` for TypeScript project references.

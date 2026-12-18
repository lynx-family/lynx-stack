---
"@lynx-js/skill-vanilla-lynx": patch
---

Export the pure, Node-free `.lynxml` static checker core from `@lynx-js/skill-vanilla-lynx/checker` alongside the standalone `scripts/check-lynxml.mjs` CLI, and use `eslint-scope` `^9.1.3` directly with its built-in TypeScript declarations. Standalone consumers importing `@lynx-js/skill-vanilla-lynx/checker` must install its optional peer dependencies (`acorn@^8.0.0` and `eslint-scope@^9.0.0`); the bundled CLI remains zero-dependency.

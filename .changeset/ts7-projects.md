---
"@lynx-js/rspeedy": patch
"@lynx-js/create-lynx": patch
"create-lynx-library": patch
"@lynx-js/genui": patch
---

Use TypeScript 7 in new TypeScript projects. Rspeedy no longer needs the legacy TypeScript compiler API to load `lynx.config.ts`, including on Node.js versions without native type stripping.

---
"@lynx-js/rspeedy": patch
---

Support projects using TypeScript 7 when loading `lynx.config.ts`. The register hook uses Node.js's built-in type stripping when available; otherwise it uses the TypeScript 7 synchronous compiler API, and only falls back to `ts-blank-space` for TypeScript 5 and 6 when the built-in stripper is unavailable. TypeScript 7.0 requires Node.js 22.13 or later; TypeScript 7.1 and later also work on older supported Node.js versions. The optional `typescript` peer dependency range is widened to `>=5.1.6 <7.2.0`.

Closes [#4060](https://github.com/lynx-family/lynx-stack/issues/4060).

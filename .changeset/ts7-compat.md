---
"@lynx-js/rspeedy": patch
---

Support projects using TypeScript 7 when loading `lynx.config.ts`. The register hook now uses Node.js's built-in type stripping when available, otherwise the TypeScript 7 synchronous compiler API, while keeping the `ts-blank-space` path for TypeScript 5 and 6. The optional `typescript` peer dependency range is widened to `>=5.1.6 <7.2.0`.

Closes [#4060](https://github.com/lynx-family/lynx-stack/issues/4060).

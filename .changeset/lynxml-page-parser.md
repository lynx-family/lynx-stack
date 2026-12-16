---
"@lynx-js/lynx-xml": minor
"@lynx-js/rsbuild-plugin": patch
"@lynx-js/web-core": patch
---

Parse an optional top-level `<page>` element tree in `@lynx-js/lynx-xml`:

- `@lynx-js/lynx-xml`: Tokenize `<page>` subtrees with `htmlparser2` (XML mode) and decode entities with `entities/decode`, exposing the parsed AST as `result.page` with UTF-16 `offset` on every node and attribute. Allow omitting `<script thread="main">` when `<page>` is present.
  - **Type change (0.x breaking for existing TypeScript callers)**: `LynxXMLParseSuccess` is now a discriminated union (`type` instead of `interface`, so `interface X extends LynxXMLParseSuccess` no longer compiles and `result.mainThreadScript` is `string | undefined` unless narrowed). Callers that do not handle `<page>` should guard with `if (result.page !== undefined) { ... return; }` (or narrow on `if (result.page === undefined)`) to recover `result.mainThreadScript: string`.
- `@lynx-js/rsbuild-plugin` & `@lynx-js/web-core`: Explicitly reject `<page>` until lowering support lands.

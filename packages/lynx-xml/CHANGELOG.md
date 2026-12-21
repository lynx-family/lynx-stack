# @lynx-js/lynx-xml

## 0.4.0

### Minor Changes

- Add standalone `<page>` validation, `lynxml check`, and a format-only `lynx-xml` skill: ([#4611](https://github.com/lynx-family/lynx-stack/pull/4611))

  - Export `validateLynxXMLPage` and `ValidateLynxXMLPageResult` from `@lynx-js/lynx-xml/parser` so callers can validate declarative `<page>` semantics without invoking the transitional JS lowering transform.
  - Add the `lynxml check <file|->` CLI command for syntax and `<page>` validation without executing scripts or emitting files.
  - Ship a DSL-agnostic `lynx-xml` skill under `skills/lynx-xml/` (exposed via `./skill` and `./skill/references/*.md`), separating the `.lynxml` container format and `<page>` specification from transitional host lowering notes.
- Load external Lynx XML scripts and styles in Web Core. Mix inline blocks with `<script thread="main" src="..."/>`, `<script thread="background" src="..."/>`, and `<style src="..."/>`. Declare a `<base href="..."/>` before relative URLs. Use `parseLynxXMLResources` to inspect these declarations without fetching them. ([#4621](https://github.com/lynx-family/lynx-stack/pull/4621))

- Use `lynxml build --target lynx card.page.lynxml` to generate a standalone `card.lynxml`. The new `@lynx-js/lynx-xml/transform` entry point exports `compileLynxXMLPage` for complete documents and `lowerLynxXMLPage` for parsed page trees. Web Core reuses the shared transform and exposes its Web-specific version of `lowerLynxXMLPage` through `@lynx-js/web-core/encode`. ([#4598](https://github.com/lynx-family/lynx-stack/pull/4598))

- Parse an optional top-level `<page>` element tree in `@lynx-js/lynx-xml`: ([#4562](https://github.com/lynx-family/lynx-stack/pull/4562))

  - `@lynx-js/lynx-xml`: Tokenize `<page>` subtrees with `htmlparser2` (XML mode) and decode entities with `entities/decode`, exposing the parsed AST as `result.page` with UTF-16 `offset` on every node and attribute. Allow omitting `<script thread="main">` when `<page>` is present.
    - **Type change (0.x breaking for existing TypeScript callers)**: `LynxXMLParseSuccess` is now a discriminated union (`type` instead of `interface`, so `interface X extends LynxXMLParseSuccess` no longer compiles and `result.mainThreadScript` is `string | undefined` unless narrowed). Callers that do not handle `<page>` should guard with `if (result.page !== undefined) { ... return; }` (or narrow on `if (result.page === undefined)`) to recover `result.mainThreadScript: string`.
  - `@lynx-js/rsbuild-plugin`: Explicitly reject `<page>` until lowering support lands.

### Patch Changes

- Fix `lynxml build` falsely rejecting distinct existing output files on Windows when `statSync` reports colliding or precision-truncated 64-bit NTFS/container file IDs. Use `BigInt` `statSync` for file identity checks, and on Windows disambiguate matching IDs via `realpathSync.native` and hard-link count (`nlink > 1n`). ([#4618](https://github.com/lynx-family/lynx-stack/pull/4618))

## 0.3.0

### Minor Changes

- Expose the JSON object in the LynXML root `config` attribute as `result.config` on a successful parse. For example, `<lynx engine-version="4.2" config='{"defaultDisplayLinear":true}'>` overrides the Web page's default layout setting. ([#4551](https://github.com/lynx-family/lynx-stack/pull/4551))

## 0.2.0

### Minor Changes

- Return the root `engine-version` attribute as `engineVersion` on successful `parseLynxXML` results. ([#4539](https://github.com/lynx-family/lynx-stack/pull/4539))

## 0.1.0

### Minor Changes

- Extract the single-file Lynx XML parser into the `@lynx-js/lynx-xml/parser` entry point and use it in the Web encoder. ([#4394](https://github.com/lynx-family/lynx-stack/pull/4394))

  Add `@lynx-js/lynx-xml` to the packages supported by `upgrade-rspeedy`.

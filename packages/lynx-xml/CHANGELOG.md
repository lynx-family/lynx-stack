# @lynx-js/lynx-xml

## 0.6.0

### Minor Changes

- Add `--map <url>=<file>` and `--allow-remote` flags to `lynxml build --target lynx --merge-resources` so standalone `.lynxml` documents with external `<script src>` or `<style src>` references can be bundled offline via explicit local mappings or via opt-in bounded HTTP(S) fetching. ([#4721](https://github.com/lynx-family/lynx-stack/pull/4721))

- Add optional `resolvedResources` (`ReadonlyMap<string, string>`) to `compileLynxXMLPage` so callers can merge pre-resolved external `<script src>` and `<style src>` blocks in declaration order without adding I/O to `@lynx-js/lynx-xml/transform`, escape `<` as `\u003c` in lowered `<page>` JS string literals to prevent Native `</script >` truncation, and reject async scripts, hashbang scripts, unsafe closing sequences, and external CSS `@import` / relative `url()` / `image-set()` references when merging. ([#4720](https://github.com/lynx-family/lynx-stack/pull/4720))

### Patch Changes

- Unify `lynx-xml` container, multi-resource (`<script src>`, `<style src>`, `<base>`, `async`), and CLI/build documentation into `references/format.md` and `references/build.md`, remove redundant `source-blocks.md` and `compatibility.md`, and remove upward references to upper-layer skills. ([#4713](https://github.com/lynx-family/lynx-stack/pull/4713))

## 0.5.0

### Minor Changes

- Expose UTF-16 source offsets for `<page>` element spans (`openTagEndOffset`, `closeTagStartOffset`, `endOffset`) and the root `<lynx>` opening tag (`rootOpenTagOffset`, `rootOpenTagEndOffset`) from `parseLynxXML` and `parseLynxXMLResources`. ([#4635](https://github.com/lynx-family/lynx-stack/pull/4635))

  - **Type change (0.x breaking for manual TypeScript constructors)**: Callers reading objects returned by `parseLynxXML` or `parseLynxXMLResources` require no changes. Callers that manually construct `LynxXMLElementNode` objects (e.g. for `validateLynxXMLPage` / `lowerLynxXMLPage`) must now include `openTagEndOffset` and `endOffset`, and manual `LynxXMLParseSuccess` / `LynxXMLResourceDocument` constructors must include `rootOpenTagOffset` and `rootOpenTagEndOffset`.
- Add `preservePage` and `mergeResources` to `compileLynxXMLPage` and the corresponding `--preserve-page` and `--merge-resources` CLI flags. By default, compile the page and preserve multiple scripts, styles and external resources. The `lynxml check` command accepts the same resource syntax. ([#4649](https://github.com/lynx-family/lynx-stack/pull/4649))

- Enable `pluginIslands()` to build inline and external LynXML Islands with a declarative `<page>`. A static page needs no script. Main scripts must assign `module.exports.create` or call `registerIsland(factory)`. The generic LynXML loader reports an error for pages without a configured transform. The generated renderer passes the instance's view as `context.root` to the LynXML render method and removes it on disposal, including after a failed mount. Existing hosts can load rebuilt bundles without a runtime upgrade. ([#4637](https://github.com/lynx-family/lynx-stack/pull/4637))

### Patch Changes

- Recommend and emit `<style>` before `<page>` and `<script>` sections in Lynx XML documents so engines can start parsing CSS in parallel while reading the rest of the document: ([#4633](https://github.com/lynx-family/lynx-stack/pull/4633))

  - `@lynx-js/lynx-xml`: Update `skills/lynx-xml/references/format.md` and the styled/dual-thread examples to put `<style>` first, and emit `<style>` before `<script>` in `compileLynxXMLPage`.
  - `@lynx-js/genui`: Guide models to place `<style>` before `<page>` in `buildLynxXmlSystemPrompt`, and inject generated style-preset `<style>` blocks right after `<lynx ...>` when a document has no `<style>` section.
- Add `transformLynxXMLResources` to `@lynx-js/lynx-xml/transform` so build tools can remap script and stylesheet URLs while preserving the original parsed document. ([#4651](https://github.com/lynx-family/lynx-stack/pull/4651))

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

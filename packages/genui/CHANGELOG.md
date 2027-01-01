# @lynx-js/genui

## 0.11.1

### Patch Changes

- Move GenUI's single-block XML source rules into `packages/genui/lynx-xml/src/prompt.ts` so `@lynx-js/genui/lynx-xml` no longer depends on `@lynx-js/lynx-xml/skill/references/source-blocks.md`. ([#4712](https://github.com/lynx-family/lynx-stack/pull/4712))

- Rewrite the `vanilla-lynx` skill around declarative `<page>`, `LynxRuntime`, `__GetPageElement()`, and Element PAPI: retire raw host lifecycle references (`main-thread.md`, `event.md`, `background.md`), merge external-bundle guides into `references/external-bundles.md`, refresh the `.lynxml` examples and evals, and update `@lynx-js/genui/lynx-xml` prompt snapshots for the refreshed Element PAPI and Element Event references. ([#4715](https://github.com/lynx-family/lynx-stack/pull/4715))
- Updated dependencies [[`f59f498`](https://github.com/lynx-family/lynx-stack/commit/f59f4984fa14b4dda9d12989692c9501d126c4dd), [`7e8e4e0`](https://github.com/lynx-family/lynx-stack/commit/7e8e4e06d2373b50dd1b14690a798952fec59477), [`d0f13cd`](https://github.com/lynx-family/lynx-stack/commit/d0f13cdd9670edf1738e845f3df98743658a70fd), [`0862cd7`](https://github.com/lynx-family/lynx-stack/commit/0862cd76a5e9482b4aa4598449f49193db56c9c1)]:
  - @lynx-js/react-rsbuild-plugin@0.22.11
  - @lynx-js/lynx-xml@0.6.0
  - @lynx-js/react-signals@0.0.8
  - @lynx-js/rsbuild-plugin@0.4.1
  - @lynx-js/config-rsbuild-plugin@0.3.1

## 0.11.0

### Minor Changes

- Add a lightweight `@lynx-js/genui/lynx-xml/output` entry point exporting `extractLynxXmlArtifact`, `normalizeLynxXmlArtifact` (now validating declarative `<page>` semantics via `validateLynxXMLPage`), and `toNativeLynxXmlArtifact` without bundling assembly or prompt dependencies, externalize `@lynx-js/lynx-xml` as a declared dependency of `@lynx-js/genui` instead of inlining it, and add `outputInstruction` to `buildLynxXmlSystemPrompt`. ([#4636](https://github.com/lynx-family/lynx-stack/pull/4636))

### Patch Changes

- Recommend and emit `<style>` before `<page>` and `<script>` sections in Lynx XML documents so engines can start parsing CSS in parallel while reading the rest of the document: ([#4633](https://github.com/lynx-family/lynx-stack/pull/4633))

  - `@lynx-js/lynx-xml`: Update `skills/lynx-xml/references/format.md` and the styled/dual-thread examples to put `<style>` first, and emit `<style>` before `<script>` in `compileLynxXMLPage`.
  - `@lynx-js/genui`: Guide models to place `<style>` before `<page>` in `buildLynxXmlSystemPrompt`, and inject generated style-preset `<style>` blocks right after `<lynx ...>` when a document has no `<style>` section.
- Document host callback reentrancy rules and next-frame flush coalescing across Vanilla Lynx, Lynx Runtime, and GenUI Lynx XML guidance: ([#4634](https://github.com/lynx-family/lynx-stack/pull/4634))

  - `@lynx-js/skill-vanilla-lynx`: Forbid synchronous tree-membership mutations and synchronous flushes inside main-thread scroll, animation, and transition callbacks across `SKILL.md` and `references/{element-events,main-thread,event,lynxml}.md`, add next-frame coalescing and `requestAnimationFrame` deferral patterns (including `0`-based rAF ID checks and teardown cancellation), and add a corresponding outcome eval.
  - `@lynx-js/genui`: Propagate the shared `element-events.md` callback-reentrancy contract and document `LynxRuntime.requestNextFlush()` for optionless callback-driven UI flushes in the Lynx XML system prompt.
  - `@lynx-js/lynx-runtime`: Clarify flush routing by update origin (`flushElementTree(options)` vs. `requestNextFlush()`) and synchronous scroll/animation callback non-reentrancy in `skills/lynx-runtime/SKILL.md`.
- Updated dependencies [[`0600351`](https://github.com/lynx-family/lynx-stack/commit/0600351107bf9b5e38eb0191e46327d941b2b215), [`c4627e2`](https://github.com/lynx-family/lynx-stack/commit/c4627e202fe00f2f81b79aadd30ca8112c2b338c), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`383dd3b`](https://github.com/lynx-family/lynx-stack/commit/383dd3bf133910fe30597223c20d1aeadcaf60d8), [`4c74064`](https://github.com/lynx-family/lynx-stack/commit/4c74064dff0578d52a926c949ab75d943a17fe44), [`4235a73`](https://github.com/lynx-family/lynx-stack/commit/4235a733f740adf923271702e8e6b30295d4983d), [`c3a9e97`](https://github.com/lynx-family/lynx-stack/commit/c3a9e97cbf74737b448025e2cb947beb9a243aea)]:
  - @lynx-js/lynx-xml@0.5.0
  - @lynx-js/rsbuild-plugin@0.4.0
  - @lynx-js/react-signals@0.0.8
  - @lynx-js/react-rsbuild-plugin@0.22.10
  - @lynx-js/config-rsbuild-plugin@0.3.1

## 0.10.0

### Minor Changes

- Generate Lynx XML with a declarative `<page>` and automatically inline `@lynx-js/lynx-runtime` for interactive pages. Replace the template and script reuse options and fragment helpers with `assembleLynxXmlArtifact`. Use `toNativeLynxXmlArtifact` for hosts that require a main-thread script. ([#4605](https://github.com/lynx-family/lynx-stack/pull/4605))

### Patch Changes

- Validate declarative `<page>` trees in `@lynx-js/genui/lynx-xml` using `validateLynxXMLPage` from `@lynx-js/lynx-xml/parser` instead of the lowering transform, and delegate root attribute checks in `normalizeLynxXmlArtifact` to `parseLynxXML` so valid root `config` JSON attributes are accepted. ([#4612](https://github.com/lynx-family/lynx-stack/pull/4612))

- Split standalone Element PAPI, element event, and Lynx style references out of `@lynx-js/skill-vanilla-lynx` and compose the `@lynx-js/genui/lynx-xml` system prompt directly from `@lynx-js/lynx-xml` and `@lynx-js/skill-vanilla-lynx` without semantic text rewriting: ([#4613](https://github.com/lynx-family/lynx-stack/pull/4613))

  - `@lynx-js/skill-vanilla-lynx`: Extract standalone `references/element-papi.md` and `references/element-events.md`, make `references/style.md` delivery-neutral, refocus `references/lynxml.md` on wiring Vanilla Lynx into `.lynxml` (deferring format rules to the `lynx-xml` skill), and update trigger and outcome evals.
  - `@lynx-js/genui`: Compose the Lynx XML system prompt directly from `@lynx-js/lynx-xml/skill/references/{source-blocks,page}.md` and `@lynx-js/skill-vanilla-lynx/references/{element-papi,element-events,style}.md`, clarify optional root `config` guidance, and remove semantic string filtering/replacement from `vanilla-lynx-skill.ts`.
- Updated dependencies [[`0682e07`](https://github.com/lynx-family/lynx-stack/commit/0682e070e94cfcbd48a895dc2bb77f2bc0a2a0c2)]:
  - @lynx-js/rsbuild-plugin@0.3.3
  - @lynx-js/react-rsbuild-plugin@0.22.9
  - @lynx-js/config-rsbuild-plugin@0.3.1
  - @lynx-js/react-signals@0.0.8

## 0.9.3

### Patch Changes

- Align A2UI 1.0 lifecycle error codes with the official conformance specification: report `CATALOG_NOT_FOUND` for unregistered `createSurface.catalogId`, report `INTEGRITY_ERROR` for duplicate `createSurface` IDs and updates/deletes targeting non-existent surfaces, and report `INTEGRITY_ERROR` when a single `updateComponents` or inline `createSurface.components` batch contains duplicate component IDs while still applying the deduplicated batch (last-write-wins). ([#4556](https://github.com/lynx-family/lynx-stack/pull/4556))

- Enforce A2UI 1.0 agent caller boundaries and `requiresUserActivation` rules on nested `@call` arguments and `${...}` template calls inside `callRendererFunction`, returning `INVALID_FUNCTION_CALL` (with static argument preflight before sibling execution, stopping template evaluation on the first error, and depth-limit fail-closed handling), guard against malformed `callRendererFunction` envelopes, and inherit the enclosing function's catalog ID when resolving unqualified nested calls through `FunctionCallContext`. ([#4553](https://github.com/lynx-family/lynx-stack/pull/4553))

- Build Lynx XML prompts from the Vanilla Lynx workspace skill. Include updated text and image reuse guidance and keep Template with ScriptReuse limited to the `ctx` helpers. ([#4574](https://github.com/lynx-family/lynx-stack/pull/4574))
- Updated dependencies [[`d3dc35d`](https://github.com/lynx-family/lynx-stack/commit/d3dc35d3d0f63a457206d8f3e8b1debce2562110), [`461c02a`](https://github.com/lynx-family/lynx-stack/commit/461c02ad31db029fa9387f865cba39e5a2ef5aeb)]:
  - @lynx-js/rsbuild-plugin@0.3.2
  - @lynx-js/react-rsbuild-plugin@0.22.8
  - @lynx-js/config-rsbuild-plugin@0.3.1

## 0.9.2

### Patch Changes

- Update Lynx XML generation to Vanilla Lynx skill 0.2.7 and handle page teardown on the Native event source in ScriptReuse and Playground examples. ([#4527](https://github.com/lynx-family/lynx-stack/pull/4527))
- Updated dependencies [[`dfde278`](https://github.com/lynx-family/lynx-stack/commit/dfde278d567c2f7752b46cf3fcc227c9c007bd08), [`9628b4e`](https://github.com/lynx-family/lynx-stack/commit/9628b4e0930f129ed813fcfbf1462d70fe9b9e90)]:
  - @lynx-js/react-signals@0.0.8
  - @lynx-js/react-rsbuild-plugin@0.22.7
  - @lynx-js/rsbuild-plugin@0.3.1
  - @lynx-js/config-rsbuild-plugin@0.3.1

## 0.9.1

### Patch Changes

- Updated dependencies [[`943debb`](https://github.com/lynx-family/lynx-stack/commit/943debbf8dab594dcf0b6e84d916b6fa96dd7248), [`740646d`](https://github.com/lynx-family/lynx-stack/commit/740646df22493f9a78c0929ff4113c176274098f), [`e53eb96`](https://github.com/lynx-family/lynx-stack/commit/e53eb96151ad8c7a9d1d5a73ca4be96cfbed207f), [`26b1129`](https://github.com/lynx-family/lynx-stack/commit/26b1129d76e4da997473a03665c1b6532032c284), [`64e7f74`](https://github.com/lynx-family/lynx-stack/commit/64e7f74aff018cf52c374fe1525845082bffc44f)]:
  - @lynx-js/react-rsbuild-plugin@0.22.6
  - @lynx-js/rsbuild-plugin@0.3.0
  - @lynx-js/config-rsbuild-plugin@0.3.1
  - @lynx-js/react-signals@0.0.7

## 0.9.0

### Minor Changes

- Apply every `MessageStore` mutation in the order it was made, and stop repeating work that changes nothing. ([#4414](https://github.com/lynx-family/lynx-stack/pull/4414))

  - `push` no longer copies the buffer; `getSnapshot()` builds its frozen array on demand. `<A2UI>` applies messages when the store reports them instead of re-rendering its shell for every push.
  - A rejected `replace` is reported once. Its appended tail is still ignored until a corrected `replace` or a `clear`, but later pushes no longer re-evaluate the rejected snapshot or resend its errors.
  - Swapping `messageStore` for another non-null store reconciles to the new store's contents, as `replace` does, instead of skipping its first messages.
  - A component definition or data value identical to the current one is a no-op. Template instances are rebuilt only when their items or their template change, and instances whose item is gone are released.
  - Components may arrive in any order across messages: a parent renders a child once both exist. Nested templates expand against each item.
  - A `@call` returning a new non-JSON object on every call no longer causes a render loop, and a failing expression is reported once per agent update instead of on every evaluation.
  - A surface that names no catalog uses the catalog passed to `<A2UI>`; a surface that names an unregistered catalog reports `VALIDATION_FAILED` once.
  - A malformed message is reported and skipped without discarding the messages after it.

  `MessageProcessor.registerCatalog` accepts `{ default: true }`, and `NodeRendererProps` is exported.
- Add `messageStore.replace(fullMessages)` for streams that end with a complete response. Reconcile final state while retaining unchanged components and local input on unchanged server fields, remove missing state, and continue consuming subsequent `push` calls. Replacement snapshots do not replay RPC calls or responses. ([#4404](https://github.com/lynx-family/lynx-stack/pull/4404))

  Rejected replacements report errors and leave the live state and consumption cursor unchanged; appended messages wait for a corrected replacement or a buffer clear. `MessageProcessor.replaceMessages` returns whether it accepted the snapshot. Fix messages being skipped when `clear()` and `push()` occur in the same batch.

  Match array entries by unique `id` or `key` to preserve local edits through server insertions, deletions, and reordering. Arrays without usable identities merge by index when all three lengths agree; otherwise they use the server array. Recognize child references from catalog schemas or built-in child fields instead of treating every matching string as a component ID.

  Use `replace([])` to clear rendered surfaces; `clear()` retains its buffer-only behavior. Preserve existing `push` lifecycle behavior: deleting the active surface leaves a blank renderer, and switching surfaces does not force a subtree remount.

### Patch Changes

- Updated dependencies [[`0bc72b7`](https://github.com/lynx-family/lynx-stack/commit/0bc72b732eb417d747010b48193d51736ffbae8f), [`39d0f11`](https://github.com/lynx-family/lynx-stack/commit/39d0f11480245f9beb3583f1f4781d3cf7912eb4)]:
  - @lynx-js/react-rsbuild-plugin@0.22.5
  - @lynx-js/react-signals@0.0.7
  - @lynx-js/config-rsbuild-plugin@0.3.0
  - @lynx-js/rsbuild-plugin@0.2.1

## 0.8.1

### Patch Changes

- Fix an A2UI render loop when a component receives an array of objects or a synchronous `@call` returns a fresh array or object with unchanged contents. ([#4386](https://github.com/lynx-family/lynx-stack/pull/4386))

- Updated dependency `@rsbuild/core` to `2.3.3`. ([#4041](https://github.com/lynx-family/lynx-stack/pull/4041))
  Updated dependency `@rspack/lite-tapable` to `1.3.0`.
- Updated dependencies [[`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`7af903b`](https://github.com/lynx-family/lynx-stack/commit/7af903b087335b5ff07e30ecee6368651827373b), [`a15eef3`](https://github.com/lynx-family/lynx-stack/commit/a15eef3aafec495999f65f95d27c55a545bd44c1), [`60fcc06`](https://github.com/lynx-family/lynx-stack/commit/60fcc06984cdb7ffcdc281cc649e70aacfee2399)]:
  - @lynx-js/config-rsbuild-plugin@0.3.0
  - @lynx-js/react-rsbuild-plugin@0.22.4
  - @lynx-js/rsbuild-plugin@0.2.0
  - @lynx-js/react-signals@0.0.7

## 0.8.0

### Minor Changes

- **Breaking change:** Migrate the ReactLynx renderer and GenUI server to A2UI v1.0 only. Reject older protocol messages and action requests; regenerate existing v0.9 streams and send versioned action envelopes. Replace imports from `@lynx-js/genui/a2ui/0.9` with `@lynx-js/genui/a2ui` or `@lynx-js/genui/a2ui/1.0`. Support inline surface initialization, typed data-model replacement and deletion, structured validation results, and catalog-scoped function messages. Preserve v1.0 state when compacting snapshots and expose an `onMessage` callback for protocol events and transport metadata. ([#3933](https://github.com/lynx-family/lynx-stack/pull/3933))

  Catalog serialization now requires component manifests and emits catalog IDs, discriminators, and standard union definitions. Preserve validation logic composition, system-function interpolation, and resolved action userMessage values.

  Align the client, server, catalogs, prompts, examples, and snapshots with the current A2UI 1.0 wire contract (`version: "1.0"`, `@path`, `@call`, and prefixed component envelope fields). Remove the older Web SDK dependency and protocol aliases; enforce function permissions, argument validation, correlated RPC errors, and composition rules.

### Patch Changes

- Allow `A2UI` to receive `messageStore={null}` and render nothing without calling `renderEmpty`. Passing a store afterward starts a new rendering session and processes buffered and subsequent messages. Switching back to null unsubscribes from the store and clears the rendered surface. `renderEmpty` applies only to a non-null store with no surface ready yet. ([#3933](https://github.com/lynx-family/lynx-stack/pull/3933))

- Fix A2UI schema validation initialization in the Lynx Web runtime. Fix CLI version output in published packages and preserve pkg.pr.new dependency URLs when creating projects from a preview release. Print the pnpm install flag needed for preview URL dependencies. ([#3933](https://github.com/lynx-family/lynx-stack/pull/3933))

- Fix A2UI native bundle loading by removing BigInt operations and the global URL dependency from the bundled schema validator while preserving exact decimal multipleOf checks. Invalidate the schema build cache when dependency patches change. ([#4346](https://github.com/lynx-family/lynx-stack/pull/4346))

  Make A2UI number, currency, date, and plural formatting work without Intl. Remove DateTimeInput's replaceAll dependency and add createBasicFunctions for per-catalog native URL navigation callbacks. Report unavailable navigation instead of silently ignoring it.
- Updated dependencies [[`3ff5a02`](https://github.com/lynx-family/lynx-stack/commit/3ff5a0282f904f44fb1425e051a1251feeb87255)]:
  - @lynx-js/rsbuild-plugin@0.1.9
  - @lynx-js/react-rsbuild-plugin@0.22.3
  - @lynx-js/react-signals@0.0.7
  - @lynx-js/config-rsbuild-plugin@0.2.5

## 0.7.3

### Patch Changes

- Updated dependencies [[`d995d6c`](https://github.com/lynx-family/lynx-stack/commit/d995d6c95ece6e0d52147ac71b73aaec94c1dd54)]:
  - @lynx-js/react-rsbuild-plugin@0.22.2
  - @lynx-js/react-signals@0.0.7
  - @lynx-js/config-rsbuild-plugin@0.2.5
  - @lynx-js/rsbuild-plugin@0.1.8

## 0.7.2

### Patch Changes

- Updated dependencies [[`7d498ae`](https://github.com/lynx-family/lynx-stack/commit/7d498aece52a20e77abc19e2a4579333861c11da), [`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d)]:
  - @lynx-js/react-rsbuild-plugin@0.22.1
  - @lynx-js/react-signals@0.0.7
  - @lynx-js/config-rsbuild-plugin@0.2.5
  - @lynx-js/rsbuild-plugin@0.1.7

## 0.7.1

### Patch Changes

- Updated dependencies [[`f3a9192`](https://github.com/lynx-family/lynx-stack/commit/f3a91921e53784b8255e5eda230ee8602648499e), [`f3a9192`](https://github.com/lynx-family/lynx-stack/commit/f3a91921e53784b8255e5eda230ee8602648499e)]:
  - @lynx-js/react-rsbuild-plugin@0.22.0
  - @lynx-js/react-signals@0.0.7
  - @lynx-js/config-rsbuild-plugin@0.2.5
  - @lynx-js/rsbuild-plugin@0.1.6

## 0.7.0

### Minor Changes

- Add the OpenUI Chat components Callout, CardHeader, Image, ImageBlock, InlineHeader, Separator, and TextArea with their upstream positional arguments, renderer and agent subpaths, and component styles. Support TextArea inside FormControl and Image inside CompositeCardItem, including reactive callout dismissal, multiline form validation, and image loading states. ([#4190](https://github.com/lynx-family/lynx-stack/pull/4190))

- Expose individual OpenUI Chat renderers at `openui/chat/<Component>` and server-safe definitions at `openui/chat/agent/<Component>`. Combine selected renderers with `openui/explicit` to include only their component and shared styles, while preserving the full Chat library factory. ([#4147](https://github.com/lynx-family/lynx-stack/pull/4147))

- Extend the OpenUI Chat library with image/text blocks, lists, steps, sections, column-based tables, and composite product cards using the upstream positional arguments. Add the document-specific ProductFeature extension and route display actions through the host callback. ([#4144](https://github.com/lynx-family/lynx-stack/pull/4144))

- Add OpenUI Chat Form, FormControl, Input, RadioGroup/RadioItem, CheckBoxGroup/CheckBoxItem and array-valued Slider controls. Store values through reactive bindings or named form state, preserve other groups when updating a shared checkbox binding, and validate controls before form actions. ([#4144](https://github.com/lynx-family/lynx-stack/pull/4144))

- Add an opt-in OpenUI Chat library with compatible Card, Text, BoldText, TextContent, Button, and Buttons arguments. Render Markdown and source citations on Lynx and expose a server-safe Chat schema entry without changing the default Stack catalog. ([#4143](https://github.com/lynx-family/lynx-stack/pull/4143))

- Export ReactLynx generation prompts, source validation, and Web/Native build utilities through the root and `/reactlynx` entry points. Include the compiler worker and runtime dependencies in the published package, and add bilingual ReactLynx guides. ([#4127](https://github.com/lynx-family/lynx-stack/pull/4127))

- Add the immutable `@Append(array, item)` OpenUI builtin, shared by the renderer and prompt library. Use it for Todo additions without a fixed list capacity and document data operations, nested-array semantics, and concurrency limits. ([#4173](https://github.com/lynx-family/lynx-stack/pull/4173))

- Add a built-in Web Canvas component to OpenUI with incremental drawing from streamed code chunks, reactive redraws, and click actions that expose logical canvas coordinates through state bindings. ([#4188](https://github.com/lynx-family/lynx-stack/pull/4188))

- Add the platform-independent `@lynx-js/genui/openui/data-tools` entry with ([#4168](https://github.com/lynx-family/lynx-stack/pull/4168))
  `getQueryDefaults`, `createQueryDataStore`, and `createQueryDataTools`. Reuse parsed Query defaults,
  inject scoped host storage, and restore saved values through
  `initialQueryResults`. Playground now delegates complete Query value replacements to this API
  while preserving its existing browser storage format. Share tool registration,
  default initialization, and scope lifecycle handling independently of host transport.

### Patch Changes

- Fix OpenUI Chat Markdown tables to stack header and data rows vertically, keep columns aligned, and scroll horizontally when the table exceeds the available width. ([#4143](https://github.com/lynx-family/lynx-stack/pull/4143))

- Keep the OpenUI Chat Markdown lexer on the background thread so native main-thread bundles compile successfully. Display text during the first frame before Markdown hydration. ([#4143](https://github.com/lynx-family/lynx-stack/pull/4143))

- Support per-group reasoning effort selection in Bench, defaulting to the selected model configuration, and report first text latency from streamed generation across protocols. ([#4134](https://github.com/lynx-family/lynx-stack/pull/4134))

- Fix GenUI type declarations to resolve React types through `@lynx-js/react`. ([#4135](https://github.com/lynx-family/lynx-stack/pull/4135))

- Recover missing closing braces after complete ReactLynx source files while preserving strict validation and size limits. Report unsupported imports with source locations and correction guidance, and clarify the exact permitted module name in generation prompts. ([#4132](https://github.com/lynx-family/lynx-stack/pull/4132))

- Add shared closed enum guidance to full and reduced OpenUI generation prompts and skill references. Require exact argument values and avoid borrowing values from other components or upstream libraries. ([#4133](https://github.com/lynx-family/lynx-stack/pull/4133))

- Align the renderer and headless OpenUI library factories around shared component ordering, groups, and option handling. Support componentNames in renderer libraries and includeDefaultComponents in prompt libraries, and omit unavailable built-in examples from system prompts with disabled defaults. ([#4193](https://github.com/lynx-family/lynx-stack/pull/4193))

- Guide generation to keep mutable ([#4168](https://github.com/lynx-family/lynx-stack/pull/4168))
  business content in Query results and update it through Mutation and Query
  refresh. Include the local data tool contract in the shared default OpenUI prompt
  only when the host declares both local data tools and tool calls are enabled. Execute preview mutations deterministically in local storage without
  model requests. Keep conversation history and shares as plain DSL with Query defaults. Restore
  saved local data only through the host renderer’s initialQueryResults input.
- Export a server-safe OpenUI catalog and share built-in component definitions between prompt generation and ReactLynx rendering. ([#4141](https://github.com/lynx-family/lynx-stack/pull/4141))

- Preserve OpenUI Chat field declarations when controls mount after an empty live response, before the renderer initializes its store. ([#4147](https://github.com/lynx-family/lynx-stack/pull/4147))
- Updated dependencies [[`bdb7471`](https://github.com/lynx-family/lynx-stack/commit/bdb7471ce6e98461b062d1572df766ecccf6bca4), [`89b828a`](https://github.com/lynx-family/lynx-stack/commit/89b828aba5e4eff14d8d2b5c44baecc121856c7d), [`1625472`](https://github.com/lynx-family/lynx-stack/commit/16254726bc1da310e828c7aac796de6edc8ffa3a), [`bdb7471`](https://github.com/lynx-family/lynx-stack/commit/bdb7471ce6e98461b062d1572df766ecccf6bca4), [`3d2b5e8`](https://github.com/lynx-family/lynx-stack/commit/3d2b5e8c3767c4f678e41cba5341386356b5e5dc)]:
  - @lynx-js/react-rsbuild-plugin@0.21.0
  - @lynx-js/react-signals@0.0.6
  - @lynx-js/config-rsbuild-plugin@0.2.5
  - @lynx-js/rsbuild-plugin@0.1.5

## 0.6.0

### Minor Changes

- Expose `normalizeLynxXmlArtifact` through `@lynx-js/genui/lynx-xml` for reusable document normalization and validation. ([#4122](https://github.com/lynx-family/lynx-stack/pull/4122))

### Patch Changes

- Improve streamed OpenUI previews and clarify generation prompts for positional arguments and valid media sources. ([#4125](https://github.com/lynx-family/lynx-stack/pull/4125))

- Keep dependency `@a2ui/web_core` to `0.10.6`. ([#4071](https://github.com/lynx-family/lynx-stack/pull/4071))
- Updated dependencies [[`18327c5`](https://github.com/lynx-family/lynx-stack/commit/18327c5af18578b1fb17f92418f8b3f8b5a2c983)]:
  - @lynx-js/react-signals@0.0.5

## 0.5.0

### Minor Changes

- Add optional StylePreset utility styles independently of Lynx XML Template ([#3987](https://github.com/lynx-family/lynx-stack/pull/3987))
  conversion, including `applyLynxXmlStylePreset` for direct Element PAPI documents.
  Generate only referenced Lynx-compatible CSS
  and preserve authored style overrides, with preset selection available in
  Playground Create and Bench.

### Patch Changes

- Simplify Lynx XML runtime and artifact constraints, keep design defaults in the shared server guidance, and allow asset and link URLs supplied by the host or enabled search/image tools. ([#3985](https://github.com/lynx-family/lynx-stack/pull/3985))

- Updated dependency `@openuidev/lang-core` to `^0.3.0`. ([#3829](https://github.com/lynx-family/lynx-stack/pull/3829))
- Updated dependencies [[`d8cef4e`](https://github.com/lynx-family/lynx-stack/commit/d8cef4eecf38696264c938aa4ca9e1b37e3ac775)]:
  - @lynx-js/react-signals@0.0.4

## 0.4.0

### Minor Changes

- Add a Lynx XML playground with real-time Vanilla Lynx artifact generation, ([#3634](https://github.com/lynx-family/lynx-stack/pull/3634))
  token-usage reporting, interactive examples, source editing, and direct
  zero-build previews through the shared protocol-aware render host. Expose a
  reusable Lynx XML system-prompt builder composed from the
  `@lynx-js/skill-vanilla-lynx` guidance, Lynx XML-specific overrides, and
  mobile-first responsive design constraints.
- Support `xxs` and `2xl` gap sizes in the OpenUI layout components. ([#3753](https://github.com/lynx-family/lynx-stack/pull/3753))

### Patch Changes

- Updated dependencies [[`80a92ae`](https://github.com/lynx-family/lynx-stack/commit/80a92ae51ca08b0ccfa3f3f9e88d029ecf9b186f)]:
  - @lynx-js/react-signals@0.0.3

## 0.3.1

### Patch Changes

- Make A2UI image prompt guidance provider-neutral so host agents can generate ([#3537](https://github.com/lynx-family/lynx-stack/pull/3537))
  image assets through their configured tools.
- Updated dependencies [[`d8f80cd`](https://github.com/lynx-family/lynx-stack/commit/d8f80cd019ecafddbacb7749e16a3eb293b28727)]:
  - @lynx-js/react-signals@0.0.2

## 0.3.0

### Minor Changes

- Added an `includeDefaultComponents` option to `createOpenUiLibrary`. Set it to ([#3445](https://github.com/lynx-family/lynx-stack/pull/3445))
  `false` to build a Library only from caller-provided definitions and component
  groups. The new `openui/explicit` entry and per-component catalog subpaths let
  applications keep unselected built-ins outside their static dependency graph.

### Patch Changes

- Render OpenUI Query defaults and prefetched results during the initial ([#3443](https://github.com/lynx-family/lynx-stack/pull/3443))
  ReactLynx render.
- Updated dependency `@a2ui/web_core` to `0.10.6`. ([#3416](https://github.com/lynx-family/lynx-stack/pull/3416))

- Updated dependency `@openuidev/lang-core` to `^0.2.11`. ([#3419](https://github.com/lynx-family/lynx-stack/pull/3419))

- Add `@lynx-js/react-signals`, a thread-aware Preact Signals adapter that keeps Signals dependencies out of `@lynx-js/react`. Signal reactivity runs on the background thread, while main-thread rendering uses static signal values with inactive setters, subscriptions, and effects. ([#3346](https://github.com/lynx-family/lynx-stack/pull/3346))
- Updated dependencies [[`c58b6f9`](https://github.com/lynx-family/lynx-stack/commit/c58b6f91cf7084d2585f42e00db3dd699c27ed61), [`328f712`](https://github.com/lynx-family/lynx-stack/commit/328f7125d1881cf438e58aa749f1e554a756b652)]:
  - @lynx-js/react-signals@0.0.1

## 0.2.1

### Patch Changes

- Adopt lynx-ui primitives and Luna theme tokens for OpenUI controls, and refresh the OpenUI playground experience. ([#3257](https://github.com/lynx-family/lynx-stack/pull/3257))

## 0.2.0

### Minor Changes

- Add an A2UI `McpApp` catalog component that embeds trusted MCP Apps Lynx bundles through `frame`. ([#3001](https://github.com/lynx-family/lynx-stack/pull/3001))

### Patch Changes

- Update `@preact/signals` from `^2.5.1` to `^2.9.4` ([#3116](https://github.com/lynx-family/lynx-stack/pull/3116))

- Update `typedoc` from `^0.28.19` to `^0.28.20` ([#3202](https://github.com/lynx-family/lynx-stack/pull/3202))

- Update `@a2ui/web_core` from `0.9.1` to `0.10.5` ([#3113](https://github.com/lynx-family/lynx-stack/pull/3113))

- Update `@openuidev/lang-core` from `^0.2.7` to `^0.2.9` ([#3197](https://github.com/lynx-family/lynx-stack/pull/3197))

## 0.1.0

### Minor Changes

- Add mcp apps protocol support ([#2982](https://github.com/lynx-family/lynx-stack/pull/2982))

### Patch Changes

- Move the Material Icons `@font-face` out of `a2ui/styles/theme.css` into a separate `a2ui/styles/material-icons.css`, imported only by the two stylesheets that render the font (`catalog/Icon.css`, `catalog/DateTimeInput.css`). ([#2914](https://github.com/lynx-family/lynx-stack/pull/2914))

  `theme.css` was 1,813,181 bytes, 99.9% of which was one base64 TTF data URI — and every `catalog/*.css` starts with `@import "../theme.css"`, so registering ANY catalog component shipped the 1.8 MB font even when no icon glyph was used (the CLI starter template pays this cost while registering no icon-bearing component). After this change `theme.css` is ~1.9 KB of theme tokens; apps that register `Icon` or `DateTimeInput` still get the font automatically via their catalog CSS, pixel-identical.

  The font stays an embedded TTF (Lynx native cannot parse woff2 — see #2711); it just no longer rides along with unrelated components. Custom-catalog authors who use `var(--a2ui-icon-font-family)` without registering a built-in icon component can opt back in with `import '@lynx-js/genui/a2ui/styles/material-icons.css'` (newly exported).

- Add `genui openui generate prompt` for writing the bundled OpenUI system prompt to stdout or a file. ([#2945](https://github.com/lynx-family/lynx-stack/pull/2945))

- Update OpenUI dependencies to align with the upstream OpenUI Lang core release and support Zod 4-compatible peer ranges. ([#2943](https://github.com/lynx-family/lynx-stack/pull/2943))

- Expand the OpenUI prompt catalog so generated prompts expose the ReactLynx renderer's layout, media, modal, tabs, picker, and date/time components. ([#2944](https://github.com/lynx-family/lynx-stack/pull/2944))

## 0.0.6

### Patch Changes

- Fix OpenUI streamed image rendering so partial state declaration values do not stick and image variants keep stable dimensions. ([#2905](https://github.com/lynx-family/lynx-stack/pull/2905))

## 0.0.5

### Patch Changes

- Expand the OpenUI catalog with more layout, media, modal, tabs, text, and picker components, and add richer playground examples that showcase the new component set. ([#2849](https://github.com/lynx-family/lynx-stack/pull/2849))

- Expose the `Children` API from ReactLynx and freeze the arrays returned by `Children.map`, `Children.forEach`, and `Children.toArray`. ([#2376](https://github.com/lynx-family/lynx-stack/pull/2376))

  Allow `@lynx-js/react` 0.121 and newer in GenUI peer dependency ranges.

## 0.0.4

### Patch Changes

- Add an OpenUI prompt subpath and server-backed create flow for generating OpenUI output in the GenUI playground. ([#2847](https://github.com/lynx-family/lynx-stack/pull/2847))

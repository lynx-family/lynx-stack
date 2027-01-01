# @lynx-js/skill-vanilla-lynx

## 0.2.11

### Patch Changes

- Upgrade `check-lynxml.ts` to validate multi-resource `.lynxml` documents via `parseLynxXMLResources`, check ordered synchronous `LynxRuntime` `<script src>` loading and duplicate/lexical `LynxRuntime` conflicts, merge multi-block inline scripts for shared lexical scope analysis, and emit thread-aware `LynxRuntime` migration hints. ([#4714](https://github.com/lynx-family/lynx-stack/pull/4714))

- Remove Rspeedy TypeScript project scaffold guidance (`references/rspeedy-project.md`), format-selection branching, and related evals from the `vanilla-lynx` skill so it focuses exclusively on authoring interactive `.lynxml` pages. ([#4723](https://github.com/lynx-family/lynx-stack/pull/4723))

- Rewrite the `vanilla-lynx` skill around declarative `<page>`, `LynxRuntime`, `__GetPageElement()`, and Element PAPI: retire raw host lifecycle references (`main-thread.md`, `event.md`, `background.md`), merge external-bundle guides into `references/external-bundles.md`, refresh the `.lynxml` examples and evals, and update `@lynx-js/genui/lynx-xml` prompt snapshots for the refreshed Element PAPI and Element Event references. ([#4715](https://github.com/lynx-family/lynx-stack/pull/4715))

## 0.2.10

### Patch Changes

- Document host callback reentrancy rules and next-frame flush coalescing across Vanilla Lynx, Lynx Runtime, and GenUI Lynx XML guidance: ([#4634](https://github.com/lynx-family/lynx-stack/pull/4634))

  - `@lynx-js/skill-vanilla-lynx`: Forbid synchronous tree-membership mutations and synchronous flushes inside main-thread scroll, animation, and transition callbacks across `SKILL.md` and `references/{element-events,main-thread,event,lynxml}.md`, add next-frame coalescing and `requestAnimationFrame` deferral patterns (including `0`-based rAF ID checks and teardown cancellation), and add a corresponding outcome eval.
  - `@lynx-js/genui`: Propagate the shared `element-events.md` callback-reentrancy contract and document `LynxRuntime.requestNextFlush()` for optionless callback-driven UI flushes in the Lynx XML system prompt.
  - `@lynx-js/lynx-runtime`: Clarify flush routing by update origin (`flushElementTree(options)` vs. `requestNextFlush()`) and synchronous scroll/animation callback non-reentrancy in `skills/lynx-runtime/SKILL.md`.
- Unify `scripts/check-lynxml.mjs` envelope and `<page>` validation onto `@lynx-js/lynx-xml/parser` (`parseLynxXML` and `validateLynxXMLPage`). The bundled static checker now validates both declarative `<page>` and script-only `.lynxml` documents, aligns section ordering and optional doctype handling with `@lynx-js/lynx-xml/parser` (while standalone Native documents should still start with `<!doctype lynx>`), keeps Native-compatible checks for whitespace-only `engine-version` and literal closing tags with whitespace (such as `</script >` / `</style >`), and retains JavaScript AST, thread-global, and forbidden PAPI checks with mapped `line:column` diagnostics. ([#4623](https://github.com/lynx-family/lynx-stack/pull/4623))

## 0.2.9

### Patch Changes

- Split standalone Element PAPI, element event, and Lynx style references out of `@lynx-js/skill-vanilla-lynx` and compose the `@lynx-js/genui/lynx-xml` system prompt directly from `@lynx-js/lynx-xml` and `@lynx-js/skill-vanilla-lynx` without semantic text rewriting: ([#4613](https://github.com/lynx-family/lynx-stack/pull/4613))

  - `@lynx-js/skill-vanilla-lynx`: Extract standalone `references/element-papi.md` and `references/element-events.md`, make `references/style.md` delivery-neutral, refocus `references/lynxml.md` on wiring Vanilla Lynx into `.lynxml` (deferring format rules to the `lynx-xml` skill), and update trigger and outcome evals.
  - `@lynx-js/genui`: Compose the Lynx XML system prompt directly from `@lynx-js/lynx-xml/skill/references/{source-blocks,page}.md` and `@lynx-js/skill-vanilla-lynx/references/{element-papi,element-events,style}.md`, clarify optional root `config` guidance, and remove semantic string filtering/replacement from `vanilla-lynx-skill.ts`.

## 0.2.8

### Patch Changes

- Validate the optional root `config` as JSON in `check-lynxml.mjs`. The performance guide now covers reusing nodes and images across updates, batching flushes, setting `flex-shrink: 0` on fixed-size flex items, and prioritizing work needed for the first screen. ([#4574](https://github.com/lynx-family/lynx-stack/pull/4574))

  Use the Rspeedy page entry and thread macros for Vanilla Lynx projects. The bundled examples now handle unused host updates.

  The package is now maintained alongside GenUI in lynx-stack. The checker build now uses `acorn` `^8.19.2` and `eslint-scope` `^9.1.3`.

## 0.2.7

### Patch Changes

- Correct Vanilla Lynx examples for clearing classes, merging datasets, resetting page data, and applying text styles and layout explicitly.
- Correct Native lifecycle subscriptions and Event PAPI guidance, distinguish main/background example identifiers, and register background teardown only when resources need cleanup.

## 0.2.6

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.1`.

## 0.2.5

### Patch Changes

- Updated dependency `eslint-scope` to `^9.1.2`.
- Updated dependency `@types/node` to `^24.19.4`.
- Updated dependency `typescript` to `^7.0.2`.

## 0.2.4

### Patch Changes

- Updated dependency `@rslib/core` to `^1.1.0`.
- Clarify and validate SystemInfo access: use lynx.SystemInfo on the main thread and global SystemInfo on the background thread.

## 0.2.3

### Patch Changes

- Updated dependency `@rslib/core` to `^1.0.7`.
- Document initial `lynx.__globalProps` reads and `__UpdateGlobalProps` engine lifecycle handling in `vanilla-lynx`, and add `.lynxml` static-validator hints for bare `__globalProps` and `updateGlobalProps`.
- Upstream `.lynxml` template authoring and runtime-validation guidance into `@lynx-js/skill-vanilla-lynx` (`SKILL.md`), declare `Apache-2.0` package license metadata, and shrink internal `vanilla-lynx` overlay replacements to internal-only Canvas and package mappings.
- Align `vanilla-lynx` external-bundle Rslib guidance with `@lynx-js/lynx-bundle-rslib-config` (`pluginLynx()` + exported `LAYERS`), add missing Rspeedy TypeScript declarations (`tsconfig.json` and `rspeedy-env.d.ts`), and prevent partial main-thread updates from resetting existing state fields.
- Streamline `vanilla-lynx` reference docs by compacting repetitive Element PAPI parameter tables, deduplicating cross-thread bridge prose across `main-thread.md` and `event.md`, unifying app event names, and clarifying hit-testing and companion CSS skill routing in `style.md`.

## 0.2.2

### Patch Changes

- Tighten the `vanilla-lynx` global API allowlist rules, clarify single-clock-source animation timing, and bundle a static `scripts/check-lynxml.mjs` validator for `.lynxml` artifacts.

## 0.2.1

### Patch Changes

- f9527b5: Shorten the Vanilla Lynx skill description while preserving its source-authoring and routing boundaries.

## 0.2.0

### Minor Changes

- 6365289: Add build-free, single-file `.lynxml` as a peer Vanilla Lynx output format
  alongside Rspeedy projects and build output. Select between them from delivery
  and build requirements instead of silently defaulting. Add complete non-Canvas
  XML examples and clarify runtime event, image-update, styling, and
  external-bundle contracts.

## 0.1.6

### Patch Changes

- dc1f97c: Document parameter contracts for recommended Element PAPI calls and centralize event-listener options guidance.
- 5ce32f6: Constrain Vanilla Lynx styling to a supported CSS allowlist, highlight Web margin-collapse migration fixes, and tighten routing around source-authoring tasks.
- 0427be9: Route bundle-size work in the skill description to `rspeedy-bundle-size`, the skill that exists, instead of the nonexistent `rspeedy-bundle-quality`.

## 0.1.5

### Patch Changes

- 5e0c9e0: Document that `__AddEventListener(element, eventName, handler, options)` requires all four arguments, uses `{}` when no options are needed, and must be paired with matching listener cleanup.

## 0.1.4

### Patch Changes

- ac896a0: Not use ReactLynx/JSX in external bundle for VanillaLynx

## 0.1.3

### Patch Changes

- 6f91792: Add reference tables of contents

## 0.1.2

### Patch Changes

- 284e178: Use the Vanilla Lynx Rsbuild plugin for Rspeedy project scaffolds and focus style guidance on Lynx runtime rules.

## 0.1.1

### Patch Changes

- e24a198: Streamline vanilla Lynx guidance and add focused references for building and loading background-thread external bundles.

## 0.1.0

### Minor Changes

- 634c3f4: Add external bundle guidance, split into a build reference (rslib) and a runtime reference (`lynx.fetchBundle` / `lynx.loadScript`), scoped to background-thread use.

## 0.0.4

### Patch Changes

- 97e4f20: Fix runtime event guidance for cross-thread context pairing, explicit target-thread naming, and main/background thread-local event loops.

## 0.0.3

### Patch Changes

- 3719237: Add `processData` implementation to `globalThis` for current SDK compatibility.
- 0b42f05: Refactor the description of the event context.

## 0.0.2

### Patch Changes

- e96a9af: Add Vanilla Lynx style guidance, streamline reference and runtime-event routing, and restrict the published package to the skill instructions and references so stale generated artifacts cannot be included.
- 67edfe9: Add separate Element PAPI tree examples for non-scrollable and scrollable containers, including fixed-height `__CreateScrollView` usage.

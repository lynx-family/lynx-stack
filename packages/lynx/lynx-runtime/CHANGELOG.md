# @lynx-js/lynx-runtime

## 0.0.6

### Patch Changes

- Rewrite the `lynx-runtime` skill to focus on public MTS/BTS/`scope` APIs, `<script src>` / ESM loading, messaging handshakes, flush routing, and scope-based unit testing, removing raw host lifecycle internals and upper-layer references. ([#4710](https://github.com/lynx-family/lynx-stack/pull/4710))

## 0.0.5

### Patch Changes

- Allow internal hosts to reuse main-thread operations and trigger teardown, and bind the background runtime to an explicit page scope. Existing page APIs keep their current signatures and behavior. ([#4655](https://github.com/lynx-family/lynx-stack/pull/4655))

- Add `@lynx-js/lynx-runtime/scope` for host integrations that drive independent main-thread and background runtimes. Each scope isolates data, lifecycle callbacks and teardown while sharing native host services. ([#4656](https://github.com/lynx-family/lynx-stack/pull/4656))

  Use `scope.runHostUpdate(draw)` to let the host submit synchronous rendering work. Native GlobalProps reach scoped renderers before the page submits its original update context.
- Document host callback reentrancy rules and next-frame flush coalescing across Vanilla Lynx, Lynx Runtime, and GenUI Lynx XML guidance: ([#4634](https://github.com/lynx-family/lynx-stack/pull/4634))

  - `@lynx-js/skill-vanilla-lynx`: Forbid synchronous tree-membership mutations and synchronous flushes inside main-thread scroll, animation, and transition callbacks across `SKILL.md` and `references/{element-events,main-thread,event,lynxml}.md`, add next-frame coalescing and `requestAnimationFrame` deferral patterns (including `0`-based rAF ID checks and teardown cancellation), and add a corresponding outcome eval.
  - `@lynx-js/genui`: Propagate the shared `element-events.md` callback-reentrancy contract and document `LynxRuntime.requestNextFlush()` for optionless callback-driven UI flushes in the Lynx XML system prompt.
  - `@lynx-js/lynx-runtime`: Clarify flush routing by update origin (`flushElementTree(options)` vs. `requestNextFlush()`) and synchronous scroll/animation callback non-reentrancy in `skills/lynx-runtime/SKILL.md`.

## 0.0.4

### Patch Changes

- Buffer early main-thread `updateGlobalProps` calls alongside `renderPage` during asynchronous startup and replay both in arrival order. ([#4599](https://github.com/lynx-family/lynx-stack/pull/4599))

- Avoid retaining destroyed BTS `App` instances on older PrimJS engines by storing `BTSPageScope` as a non-enumerable own `Symbol.for('@lynx-js/lynx-runtime/bts:scope')` property on `targetApp` instead of a `globalThis` `WeakMap`, and clearing `scope.app`, `scope.lynx`, and `scope.rawInitData` in `callDestroyLifetimeFun` after caching the page-scoped `lynx.SystemInfo` reference. Duplicate `@lynx-js/lynx-runtime/bts` copies in the same JS realm must be aligned on this version to share page scope. ([#4607](https://github.com/lynx-family/lynx-stack/pull/4607))

- Add `requestNextFlush()` to `@lynx-js/lynx-runtime/mts` (and `/iife/mts`) to coalesce repeated optionless page-root flushes into a single host animation frame callback while keeping explicit `flushElementTree(options)` calls independent and invalidating pending requests on reload and destruction. ([#4608](https://github.com/lynx-family/lynx-stack/pull/4608))

## 0.0.3

### Patch Changes

- Share MTS host state across module re-evaluations on the same `lynx` host so entry reloads do not duplicate host listeners, and emit declarations from `tsconfig.build.json` for TypeScript project references. ([#4482](https://github.com/lynx-family/lynx-stack/pull/4482))

-
  - Take direct ownership of BTS `App` lifecycle slots (`onAppReload`, `updateCardData`, `updateGlobalProps`, and `callDestroyLifetimeFun`) in `bindPage()` without chaining pre-existing callbacks, matching MTS and `setEventHandler()` behavior and avoiding legacy host App prototype hooks (such as `ReactApp.prototype.onAppReload`). ([#4520](https://github.com/lynx-family/lynx-stack/pull/4520))
  - Share the BTS page scope registry across module instances in the same JS realm via `Symbol.for('@lynx-js/lynx-runtime/bts:scopeMap')` (matching MTS) so duplicate `/bts` copies reuse the same `BTSPageRuntime` handle instead of overwriting host slots.
  - Re-bind `globalThis.lynx` to the active MTS host state during `updateGlobalProps` so hosts that replace `globalThis.lynx` (Lynx Engine 2.11–2.12) keep existing MTS page listeners intact after `flushElementTree()`.
  - Simplify `flushElementTree()` by removing redundant `__FlushElementTree` existence and `isPlainRecord` runtime checks, and resolve `GlobalEventEmitter` in `onGlobalEvent()` directly via the bound page's `lynx.getJSModule('GlobalEventEmitter')`.
  - Widen `engines.node` to `>=18` so consumers on newer Node versions are not blocked under `engine-strict`.

## 0.0.2

### Patch Changes

- Slim down `@lynx-js/lynx-runtime` bundle size by shortening runtime error messages, deduplicating MTS Engine event wiring and pipeline option copying, and removing the unused `BTSPageRuntime` methods (`getId`, `onConfigChanged`, `onEnterForeground`, `onEnterBackground`) while preserving opaque page handle identity via `bindPage()`. ([#4465](https://github.com/lynx-family/lynx-stack/pull/4465))

## 0.0.1

### Patch Changes

- Add prebuilt, self-contained ES2017 IIFE scripts (`@lynx-js/lynx-runtime/iife/mts` and `@lynx-js/lynx-runtime/iife/bts`) exposing `var LynxRuntime` for build-free `.lynxml` `<script thread="main">` and `<script thread="background">` blocks, along with a version-matched package skill (`@lynx-js/lynx-runtime/skill`). ([#4388](https://github.com/lynx-family/lynx-stack/pull/4388))

- Add `@lynx-js/lynx-runtime` as an early `0.0.x` preview package (public APIs are not yet guaranteed to be stable prior to formal RFC stabilization), providing DSL-neutral MTS (`@lynx-js/lynx-runtime/mts`) and page-scoped BTS (`@lynx-js/lynx-runtime/bts`) host primitives covering initial data, incremental/reset updates, reloads, `GlobalProps`, page destruction lifecycle, `ContextProxy` peer messages, `GlobalEventEmitter` subscriptions (`onGlobalEvent`), raw BTS event dispatch (`setEventHandler`), root element flushing (`flushElementTree`), `SystemInfo`, and performance pipeline timing. ([#4376](https://github.com/lynx-family/lynx-stack/pull/4376))

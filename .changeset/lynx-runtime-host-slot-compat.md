---
"@lynx-js/lynx-runtime": patch
---

- Take direct ownership of BTS `App` lifecycle slots (`onAppReload`, `updateCardData`, `updateGlobalProps`, and `callDestroyLifetimeFun`) in `bindPage()` without chaining pre-existing callbacks, matching MTS and `setEventHandler()` behavior and avoiding legacy host App prototype hooks (such as `ReactApp.prototype.onAppReload`).
- Share the BTS page scope registry across module instances in the same JS realm via `Symbol.for('@lynx-js/lynx-runtime/bts:scopeMap')` (matching MTS) so duplicate `/bts` copies reuse the same `BTSPageRuntime` handle instead of overwriting host slots.
- Re-bind `globalThis.lynx` to the active MTS host state during `updateGlobalProps` so hosts that replace `globalThis.lynx` (Lynx Engine 2.11–2.12) keep existing MTS page listeners intact after `flushElementTree()`.
- Simplify `flushElementTree()` by removing redundant `__FlushElementTree` existence and `isPlainRecord` runtime checks, and resolve `GlobalEventEmitter` in `onGlobalEvent()` directly via the bound page's `lynx.getJSModule('GlobalEventEmitter')`.
- Widen `engines.node` to `>=18` so consumers on newer Node versions are not blocked under `engine-strict`.

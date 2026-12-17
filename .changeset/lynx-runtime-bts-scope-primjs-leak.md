---
"@lynx-js/lynx-runtime": patch
---

Avoid retaining destroyed BTS `App` instances on older PrimJS engines by storing `BTSPageScope` as a non-enumerable own `Symbol.for('@lynx-js/lynx-runtime/bts:scope')` property on `targetApp` instead of a `globalThis` `WeakMap`, and clearing `scope.app`, `scope.lynx`, and `scope.rawInitData` in `callDestroyLifetimeFun` after caching the page-scoped `lynx.SystemInfo` reference. Duplicate `@lynx-js/lynx-runtime/bts` copies in the same JS realm must be aligned on this version to share page scope.

---
"@lynx-js/lynx-runtime": patch
---

Avoid retaining destroyed BTS `App` instances on older PrimJS engines by storing `BTSPageScope` as a non-enumerable own `Symbol.for('@lynx-js/lynx-runtime/bts:scope')` property on `targetApp` instead of a `globalThis` `WeakMap`, and clearing `app`, `lynx`, and `rawInitData` references in `callDestroyLifetimeFun` after snapshotting `SystemInfo`.

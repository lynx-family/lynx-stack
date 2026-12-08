---
"@lynx-js/react": patch
---

Unify Snapshot background roots on `BackgroundSnapshotRoot` + required `dispatchPatch` options, keeping hydration, pending patches, removals, portal replay, and patch dispatch scoped to each root without splitting default-page and custom-root commit paths.

Isolate page-level performance timing (`diffVdomStart`/`diffVdomEnd`, `__lynx_timing_flag`) to roots configured with a `timing` controller, measure profiling patches per root, and exclude main-thread reload registration from background bundles.

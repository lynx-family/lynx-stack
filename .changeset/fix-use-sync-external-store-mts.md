---
"@lynx-js/react": patch
---

Fix `useSyncExternalStore` reading `getServerSnapshot` instead of `getSnapshot` during main-thread first-screen rendering.

Main-thread first-screen rendering sets Preact's `options[SKIP_EFFECTS] = true` (`options.__s = true`) to skip effects, which Preact 11's `useSyncExternalStore` interprets as SSR and routes to `getServerSnapshot`. Libraries such as Zustand pass `getInitialState` as `getServerSnapshot`, causing synchronous store updates made before or during first-screen rendering to be ignored on the main thread. `@lynx-js/react` now reads `getSnapshot()` directly on the main thread while delegating to `preact/compat` on the background thread.

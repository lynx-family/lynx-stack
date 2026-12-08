---
"@lynx-js/react": patch
---

Call `onFirstScreenTreeReady()` at the end of `ssrHydrate()` and stop resetting `firstScreenSync.isMarkedReady` during SSR hydration, fixing a deadlock where `rLynxFirstScreenSyncReady` never dispatched `LifecycleConstant.firstScreen` after SSR hydration.

---
"@lynx-js/react": patch
---

Register the `'root'` snapshot's spread attribute updater statically in `snapshotManager` instead of lazily patching `snapshotManager.values.get('root').update[0]` inside `<page>`'s `/* @__PURE__ */` IIFE. This fixes a main-thread `TypeError` when `<page>` is rendered only on the background thread (such as inside `<background-only>` or a lazy chunk) and its module is not evaluated on the main thread.

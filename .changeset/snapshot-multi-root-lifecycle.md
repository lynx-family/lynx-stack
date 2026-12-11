---
"@lynx-js/react": patch
---

Route Snapshot commit, hydration, portal, and destroy flows through per-root `BackgroundSnapshotRoot` dispatch and add internal multi-root lifecycle helpers (`createBackgroundSnapshotRoot`, `hydrateBackgroundSnapshotRoot`, `destroyBackgroundSnapshotRoot`).

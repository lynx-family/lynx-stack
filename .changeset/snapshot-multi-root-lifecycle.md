---
"@lynx-js/react": patch
---

Route background hydration, commits, and teardown through each Snapshot or Element Template root. Keep Snapshot portal updates and Element Template ref operations with their owning root.

Keep flush options and profiling flow IDs with the root that issued each update, including when a callback triggers another render.

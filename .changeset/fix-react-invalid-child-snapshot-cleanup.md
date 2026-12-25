---
"@lynx-js/react": patch
---

Validate that host elements in `renderToOpcodes` are `SnapshotInstance` objects before inserting them into the main-thread snapshot tree, and traverse `SnapshotInstance` children via the sibling linked list in `unref`. This prevents invalid child objects from entering the live tree and triggering a secondary `childNodes.forEach` error during cleanup that would mask the original render error and abort first-screen sync (`rLynxFirstScreen`).

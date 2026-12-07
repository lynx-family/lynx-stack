---
"@lynx-js/react": patch
---

Keep Snapshot hydration, pending patches, and commit targets with each root's `ownerDocument`, so a hydrated root can update without waiting for another root's first screen.

Replay pre-hydration portals only for their owning document, and consume successful entries before a later replay failure. Profiling now measures that same document's patches. Node ownership remains readonly and non-enumerable without private-field lookup helpers.

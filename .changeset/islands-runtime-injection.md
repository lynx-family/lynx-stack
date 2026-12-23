---
'@lynx-js/islands': patch
---

Bind standard Lynx Runtime scripts in declarative LynXML to individual mounts. Inline and external Islands can share scripts with standalone pages and route messages between the main and background threads of each mount. Scripts on each thread share declarations in document order within a mount.

Use `createIsland` and `createBackgroundIsland` from `@lynx-js/islands/runtime` to create script renderers directly. The Islands plugin ships prebuilt factories for both threads.

The host submits synchronous renderer updates. Scoped flush requests from later asynchronous work still submit independently.

---
"@lynx-js/islands": minor
---

Expose `pluginIslands()` from `@lynx-js/islands/rsbuild` to support module-local `registerIsland(factory)` in LynXML external bundle entries and define the boolean `__ISLAND__` build flag on both threads. The emitted factory follows the existing `create()` contract.

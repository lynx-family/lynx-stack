---
"@lynx-js/template-webpack-plugin": patch
---

Skip assetless async chunk groups when generating lazy bundles and their runtime URL mappings. This prevents Module Federation remote imports from being encoded as nonexistent Lynx lazy bundles. Keep native FetchBundle background sections pointed at their executable chunk instead of the generated app-service dispatcher.

Respect explicit external-bundle mode when routing custom sections so a background section named `main-thread` remains a background module.

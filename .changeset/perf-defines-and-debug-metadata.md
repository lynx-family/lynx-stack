---
"@lynx-js/react-webpack-plugin": patch
"@lynx-js/debug-metadata-rsbuild-plugin": patch
---

Optimize build and dev/HMR main-thread overhead in `DefinesInjection` and `@lynx-js/debug-metadata-rsbuild-plugin`:

- Index `compilation.modules` in a single pass and cache `moduleGraph.getOutgoingConnections` and per-module define presence within each `finishMake` pass to avoid repeated linear scans and redundant NAPI calls across entries.
- Pass `debug-metadata.json` in memory via `WeakMap` between `beforeEncode` and `beforeEmit` to eliminate double serialization, and defer `parseDebugInfoUnits` in dev mode until bytecode debug info is requested via middleware.

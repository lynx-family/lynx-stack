---
"@lynx-js/debug-metadata-rsbuild-plugin": patch
---

Emit `bytecode-debug-info` eagerly into `debug-metadata.json` during dev builds when `DEBUG` is enabled (e.g. `DEBUG=lynx`, `DEBUG=rsbuild`, `DEBUG=rspeedy`), instead of deferring it to the dev-server middleware's lazy hydration. This ensures both on-disk intermediate `debug-metadata.json` and downstream upload plugins forced on via `DEBUG` receive complete main-thread debug info.

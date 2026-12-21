---
"@lynx-js/template-webpack-plugin": patch
"@lynx-js/react": patch
---

Content-hash the `background` custom section of `FetchBundle` lazy bundles (`background.<8-char-sha256>`) and resolve it via `__sectionMap` in `loadBackgroundBundle`, preventing stale `LynxGroup`-scoped `loadScript` / bytecode cache hits after in-place lazy bundle updates at the same URL. A lightweight `background` forwarder section is retained so older hosts without `__sectionMap` support remain compatible.

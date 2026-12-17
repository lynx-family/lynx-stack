---
'@lynx-js/template-webpack-plugin': patch
---

Emit a no-op `main-thread` custom section for background-only `FetchBundle` lazy bundles so `lynx.loadScript('main-thread', ...)` does not trigger native `RenderFatal` (`111101`) when DevTool is enabled without LogBox.

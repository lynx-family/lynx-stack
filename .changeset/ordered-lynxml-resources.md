---
'@lynx-js/rsbuild-plugin': patch
---

Support multiple scripts per thread and multiple styles in LynXML bundles. Inline and external scripts share declarations in thread order, including repeated `src` tags. Styles preserve cascade order.

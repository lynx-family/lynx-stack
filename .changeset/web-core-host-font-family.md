---
'@lynx-js/web-core': patch
---

Use the host page’s font family for unstyled text by default. Set `enableCSSInheritance` to inherit the font family from parent Lynx views and text elements. For server-rendered pages without JavaScript, set `--lynx-host-font-family` on the host to supply the default inside styled ancestors.

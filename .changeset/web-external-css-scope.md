---
'@lynx-js/template-webpack-plugin': patch
---

Fix styles from the second and subsequent CSS sections of an external bundle not matching their elements on web. The sections now share the global CSS scope in declaration order.

---
"@lynx-js/template-webpack-plugin": patch
"@lynx-js/react": patch
---

Keep `FetchBundle` lazy bundles loadable on Web and across versions after background sections became content-hashed. Web bundles keep the logical `background` section name, and the React loader uses that name when a bundle has no `__sectionMap`.

---
"@lynx-js/template-webpack-plugin": patch
---

Fix lazy imports of the same component from multiple entries with different dependencies. Each entry now loads a lazy bundle containing the modules it needs, avoiding conflicting output paths and missing modules in production.

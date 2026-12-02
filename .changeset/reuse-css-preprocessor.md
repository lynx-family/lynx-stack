---
"@lynx-js/react-rsbuild-plugin": patch
---

Reuse CSS preprocessor (`sass-loader`, `less-loader`, `stylus-loader`) results across the main-thread and background layers within each compilation, replaying `@use`, `@import`, and resolver dependencies so HMR updates both layers when shared variables change.

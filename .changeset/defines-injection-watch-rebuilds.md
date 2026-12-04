---
"@lynx-js/react-webpack-plugin": patch
---

Exclude virtual defines modules written by `DefinesInjection` from `compilation.fileDependencies` in `afterCompile` so file watchers do not report missing-file removals and trigger spurious dev rebuilds.

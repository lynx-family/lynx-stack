---
"@lynx-js/externals-loading-webpack-plugin": patch
---

Fix missing external loaders when multiple plugin instances target the same compiler. The instances now share a single runtime per chunk. Each instance keeps its own layers and global object. Later registrations override duplicate requests only on matching layers.

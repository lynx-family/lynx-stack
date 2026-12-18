---
"@lynx-js/react": patch
"@lynx-js/react-rsbuild-plugin": patch
"@lynx-js/template-webpack-plugin": patch
---

Add `PageRegistry` from `@lynx-js/react/experimental/page` for Android Snapshot page roots with independent lifecycles, viewports and stylesheets. Import plain CSS with `?sheet` and pass `styleSheets` to `PageRegistry.registerComponent` to share compiled rules while controlling cascade order separately for each native page. This requires an SDK that supports page-targeted stylesheet operations.

---
"@lynx-js/externals-loading-webpack-plugin": minor
"@lynx-js/external-bundle-rsbuild-plugin": minor
---

Add the `loader` option: a module that returns the URL to fetch each external bundle from. It is bundled into the app, so it can use build-time configuration, and it is called again on every retry.

---
"@lynx-js/external-bundle-rsbuild-plugin": minor
"@lynx-js/externals-loading-webpack-plugin": minor
"@lynx-js/cache-events-webpack-plugin": patch
"@lynx-js/webpack-runtime-globals": patch
---

Opt into `externalsPresets.reactlynx.startupPreload` to load ReactLynx before application startup and keep imports synchronous. Early main-thread callbacks are replayed after startup.

---
"@lynx-js/react-umd": patch
"@lynx-js/lynx-bundle-rslib-config": patch
"@lynx-js/external-bundle-rsbuild-plugin": patch
---

Export `@lynx-js/lynx-runtime/bts` (`LynxRuntimeBTS`) and `@lynx-js/lynx-runtime/mts` (`LynxRuntimeMTS`) from `@lynx-js/react-umd` and add them to the built-in `reactlynx` externals preset so external bundles share the same runtime module instance with ReactLynx.

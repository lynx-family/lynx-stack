---
"@lynx-js/react": patch
"@lynx-js/webpack-runtime-globals": patch
"@lynx-js/chunk-loading-webpack-plugin": patch
"@lynx-js/template-webpack-plugin": patch
"@lynx-js/react-webpack-plugin": patch
"@lynx-js/rsbuild-plugin": patch
"@lynx-js/react-rsbuild-plugin": patch
"@lynx-js/rspeedy": patch
---

With `splitChunks` enabled, native ReactLynx apps targeting engine 3.6 or later can split shared JavaScript on both threads. Deploy the generated common `.bundle` files alongside your application. Each thread loads its own factories using `lynx.fetchBundle` and `lynx.loadScript`. Earlier targets retain background-only splitting.

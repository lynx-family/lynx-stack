---
"@lynx-js/web-core": patch
"@lynx-js/react-rsbuild-plugin": patch
---

Keep the main-thread code of a lazy component built with `engineVersion` 3.9 or later on web. `lynx.loadScript('main-thread', { bundleName })` returned `{}` instead of the function of the lazy bundle, and in a development build it did not find the section, so the main-thread snapshots of the component were never registered.

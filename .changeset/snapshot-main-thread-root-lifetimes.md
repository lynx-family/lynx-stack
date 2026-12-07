---
'@lynx-js/react': patch
---

Preserve independent Snapshot roots' first-screen worklet calls and MainThreadRefs when the page hydrates. Release only a retired root's pending work and return listeners, and keep MIXED bundles' first-screen background-function handles consistent with main-thread compilation.

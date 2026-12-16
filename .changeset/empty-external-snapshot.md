---
'@lynx-js/react-webpack-plugin': patch
'@lynx-js/externals-loading-webpack-plugin': patch
---

Fix `Snapshot not found` when a ReactLynx page renders an empty first screen and uses an external component only on the background thread. Import the corresponding main-thread section in the same loading scope so its snapshots are registered before the first patch.

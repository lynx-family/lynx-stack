---
'@lynx-js/web-core': patch
---

Skip posting timing flags in `__FlushElementTree` before the page element is mounted so empty startup flushes (e.g. with async external bundles) do not prematurely consume first-paint `onSetup`, and merge pipeline timings into `setupTiming` when the first mount carries a `pipelineId`.

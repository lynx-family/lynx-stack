---
"@lynx-js/web-core": patch
---

Keep decoded templates reusable when an individual view fails to initialize or install their sections. A slow or failed first view no longer blocks other views sharing the same resource, and its caller still receives its own installation error. Preserve streaming rendering before EOF and record decode completion at EOF independently of view installation.

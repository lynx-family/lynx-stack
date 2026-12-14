---
"@lynx-js/islands": patch
---

When an island fails to mount on the first screen, hydration reports the failure once without repeating the same mount. Explicit retries and switching entries still start a new mount.

---
"@lynx-js/web-core": patch
---

Add the `__RemoveEventListeners` element PAPI.

It removes every event binding on one element: handler names and worklets bound through `__AddEvent`, callbacks bound through `__AddEventListener`, and global-bind handlers. Descendants keep their listeners. Callbacks of that element that a dispatch has already queued but not yet run are skipped, as on the native engine. During SSR the PAPI does nothing, like the other event PAPIs.

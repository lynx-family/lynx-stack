---
"@lynx-js/react": patch
---

Fix main-thread event handlers that are `undefined` or `null` still binding an empty worklet. An absent handler now binds nothing, and a handler that becomes absent is removed, matching background events.

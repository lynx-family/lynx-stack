---
'@lynx-js/web-core': patch
---

Report a failed asynchronous background script load to the `loadScriptAsync` callback, so a lazily loaded chunk whose script cannot be fetched or parsed rejects instead of never settling.

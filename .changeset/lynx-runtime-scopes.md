---
'@lynx-js/lynx-runtime': patch
---

Add `@lynx-js/lynx-runtime/scope` for host integrations that drive independent main-thread and background runtimes. Each scope isolates data, lifecycle callbacks and teardown while sharing native host services.

Use `scope.runHostUpdate(draw)` to let the host submit synchronous rendering work. Native GlobalProps reach scoped renderers before the page submits its original update context.

---
"@lynx-js/react": patch
---

Snapshot and Element Template now trace queued updates with `ReactLynx::enqueueRender` in place of `ReactLynx::setState`. This includes `forceUpdate` and context updates. Both runtimes record the component name. Element Template no longer inspects state or reports state keys. Calls folded into the initial render no longer produce an update mark. Snapshot keeps the Hook index on `ReactLynx::hooks::setState` without adding a duplicate enqueue mark.

---
"@lynx-js/react": patch
---

Snapshot and Element Template now trace queued component updates with `ReactLynx::enqueueRender` in place of `ReactLynx::setState`, including `forceUpdate` and context updates. Multiple class `setState` calls while a component is queued produce one mark. Updates folded into the initial render produce none.

Both runtimes record the Hook index on `ReactLynx::hooks::setState`. Hook updates batched for one component share a flow without an extra enqueue mark. Element Template no longer reads application state to report state keys or shallow diffs.

# Main-Thread Element Event Contracts

Use these APIs only in main-thread Fiber code. Do not infer availability from
browser Event APIs.

## Element Listener Contracts

- Both `__AddEventListener(node, name, handler, options)` and
  `__RemoveEventListener(node, name, handler, options)` require all four
  arguments, including `{}` when no options are needed.
- Use runtime event names such as `"tap"` rather than markup attributes such as
  `bindtap` or `catchtap`.
- Retain the node, event name, callback, and options for removal, including the
  same `capture` setting and closure/binding mode. Remove listeners before
  replacing nodes and during page teardown; do not rely on duplicate
  registration or automatic removal.
- A callback receives an `ElementEvent` payload; touch and custom event
  callbacks may expose a native handle as `event.ref`. Keep `event.ref` on the
  main thread and never pass the whole payload object where a handle is
  expected.

### Common Listener Options

- Prefer a function callback with `{}` or `{ capture: true }`.
- `once` requests one-shot delivery; verify target SDK support before relying on
  automatic removal.
- Do not pass a browser `AbortSignal` or assume a browser `preventDefault`
  contract.

### Host Callback Reentrancy

- Main-thread scroll, animation, transition, and continuous gesture callbacks
  (`scroll`, `scrolltoupper`, `scrolltolower`, `scrollend`, `animationstart`,
  `animationiteration`, `animationend`, `transitionstart`, `transitionend`,
  `touchmove`) may run synchronously while the host is traversing views, draw
  lists, or active animations.
- Never mutate tree membership (`__AppendElement`, `__RemoveElement`,
  `__ReplaceElements`) or flush the element tree synchronously inside those
  callbacks.
- For scroll-, animation-, or gesture-driven show/hide UI (such as scroll-edge
  fades, indicators, or badges), keep the node mounted from initial render and
  toggle classes, `opacity`, or `visibility` instead of inserting or removing
  nodes.
- When structural tree replacement or an animation restart is required from a
  scroll, animation, transition, or continuous gesture callback, defer the
  entire mutation and flush into `requestAnimationFrame` with a
  stale-run/generation guard, and cancel any pending frame during teardown.
  Check pending frame handles with `!== null` or `!== undefined` (never
  truthiness) because main-thread `requestAnimationFrame` IDs can start at `0`.

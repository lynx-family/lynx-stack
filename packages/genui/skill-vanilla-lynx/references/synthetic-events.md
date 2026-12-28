# Synthetic Element Events and Propagation

Use these main-thread Fiber PAPIs to dispatch custom element events or control
propagation on the element tree (verify Web preview support for your target):

- `__CreateEvent(type, name, options, detail)` — returns an opaque
  `ElementEventRef` (`type`: `0` none, `1` touch, `2` keyboard, `3` wheel, `4`
  pointer, `5` UI, `6` mouse, `7` message, `8` custom). Supply all 4 arguments;
  `options` supports `capture`, `bubbles`, `cancelable`, `composed` (default
  `false`).
- `__DispatchEvent(node, eventRef)` — synchronously dispatches on the element
  tree and returns the SDK's boolean result.
- `__StopPropagation(eventRef)` — stops further traversal while allowing
  remaining listeners on the current target.
- `__StopImmediatePropagation(eventRef)` — also stops remaining listeners on the
  current target.

Handle propagation synchronously via `event.ref` before dispatching any
background message, and remove listeners in `LynxRuntime.onDestroy`:

```javascript
const opts = {};
function onSelect(event) {
  if (event.ref) __StopPropagation(event.ref);
}
__AddEventListener(target, 'selectionchange', onSelect, opts);
__DispatchEvent(
  target,
  __CreateEvent(8, 'selectionchange', { capture: true, bubbles: true }, {
    id: 'a',
  }),
);
LynxRuntime.onDestroy(() => {
  __RemoveEventListener(target, 'selectionchange', onSelect, opts);
});
```

# Communication and Event API Reference

Use Context APIs for messages between script runtimes and subscriptions to Engine rendering or Native lifetime events. Use Event PAPI for listeners, dispatch, and propagation on the main-thread Element tree. Both use event targets internally, but their payloads and dispatch behavior differ.

## Choose a Context

Identify both the calling script and the context getter:

| Runtime script | Context getter          | Use                                             |
| -------------- | ----------------------- | ----------------------------------------------- |
| main           | `lynx.getCoreContext()` | Main-thread local event loop                    |
| main           | `lynx.getJSContext()`   | Send to and receive from background             |
| background     | `lynx.getJSContext()`   | Background-thread local event loop              |
| background     | `lynx.getCoreContext()` | Send to and receive from main                   |
| either         | `lynx.getEngine()`      | Listen to Engine rendering and lifecycle events |
| either         | `lynx.getNative()`      | Listen for Native page destruction              |

For script-to-script messages, the getter identifies the destination when dispatching and the source when listening. Store one context per channel and reuse it for listener registration, dispatch, and cleanup.

Engine and Native are event sources: only use `addEventListener` and `removeEventListener` on their proxies. Calling `dispatchEvent` on either has no receiving Engine/Native handler. Do not use them for app-defined local or cross-thread messages.

Dispatch app messages as `{ type: "EventName", data: payload }` and read `event.data`. Supply `data` even when empty (`{}`). Keep cross-thread payloads JSON-compatible; never send functions, `ElementRef`, `ElementEventRef`, or a raw Element event containing runtime handles.

## Engine and Native Events

Keep these SDK-defined lifecycle names and subscribe on the matching source:

| Source             | Event                                | Responsibility                                                                                |
| ------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `lynx.getEngine()` | `__RenderPage`                       | Read initial page data from `event.data[0]` and build the main-thread UI                      |
| `lynx.getEngine()` | `__UpdatePage`                       | Apply the patch in `event.data[0]` and flush later UI mutations                               |
| `lynx.getEngine()` | `__UpdateGlobalProps`                | Read `event.data[0]`, merge host GlobalProps, update UI, and flush                            |
| `lynx.getEngine()` | `__RemoveComponents`, `__SSRHydrate` | Framework component-removal or hydration hooks; consume only when implementing those features |
| `lynx.getNative()` | `__DestroyLifetime`                  | Clean up listeners, timers, and retained state in the current script runtime                  |

`__DestroyLifetime` comes from Native, not Engine. A script that owns cleanup work can subscribe directly to its own `lynx.getNative()` proxy; background cleanup does not need a destroy message forwarded by main. Skip the background subscription when that source has no listeners, timers, pending async work, retained state, or other resources to release.

For initial host GlobalProps, read `lynx.__globalProps ?? {}` in main-thread source. Later updates use the event payload. Rendering handlers may ignore payloads they do not need. Keep no-op `__UpdatePage` / `__UpdateGlobalProps` handlers when those channels are intentionally unused, so Native hosts do not fall back to missing `globalThis.updatePage` / `globalThis.updateGlobalProps` functions. See [`main-thread.md`](main-thread.md) for rendering and partial-update handling.

## Cross-Thread Events

Pair the endpoints across scripts:

| Direction         | Dispatch from sender                | Listen and clean up in receiver     |
| ----------------- | ----------------------------------- | ----------------------------------- |
| Main → background | main: `lynx.getJSContext()`         | background: `lynx.getCoreContext()` |
| Background → main | background: `lynx.getCoreContext()` | main: `lynx.getJSContext()`         |

The same stored bridge in each script handles outbound and inbound messages:

```javascript
// Main-thread source
const native = lynx.getNative();
const backgroundThread = lynx.getJSContext();

function dispatchTask(handlerName, data) {
  backgroundThread.dispatchEvent({
    type: 'DispatchEventToBackground',
    data: { handlerName, data },
  });
}

function onPatch(event) {
  applyBackgroundPatch(event.data);
}

function cleanupBridge() {
  backgroundThread.removeEventListener('PatchFromBackground', onPatch);
  native.removeEventListener('__DestroyLifetime', cleanupBridge);
}

backgroundThread.addEventListener('PatchFromBackground', onPatch);
native.addEventListener('__DestroyLifetime', cleanupBridge);
```

```javascript
// Background-thread source
const native = lynx.getNative();
const mainThread = lynx.getCoreContext();

function onTask(event) {
  const payload = event.data;
  if (!payload || typeof payload.handlerName !== 'string') return;
  const total = runBackgroundTask(payload.handlerName, payload.data);
  mainThread.dispatchEvent({
    type: 'PatchFromBackground',
    data: { total },
  });
}

function cleanupBridge() {
  mainThread.removeEventListener('DispatchEventToBackground', onTask);
  native.removeEventListener('__DestroyLifetime', cleanupBridge);
}

mainThread.addEventListener('DispatchEventToBackground', onTask);
native.addEventListener('__DestroyLifetime', cleanupBridge);
```

`runBackgroundTask` stands for app logic; `applyBackgroundPatch` applies Element PAPI mutations and calls `__FlushElementTree()` on main. Register both sides before sending work. Use stable listener references and remove each from the same context and event name. Cancel outstanding timers and guard async completions during teardown as needed.

`DispatchEventToBackground`, `PatchFromBackground`, and `UpdateDataFromMainThread` are app-defined protocol names; both sides must agree on them. Reserve Engine/Native names for SDK events.

## Thread-Local Events

Register, dispatch, and remove on the same local context:

```javascript
// Main-thread source
const localContext = lynx.getCoreContext();

function onLocalEvent(event) {
  console.log('Main-thread state', event.data);
}

localContext.addEventListener('MainThreadLocalEvent', onLocalEvent);
localContext.dispatchEvent({
  type: 'MainThreadLocalEvent',
  data: { value: 1 },
});
localContext.removeEventListener('MainThreadLocalEvent', onLocalEvent);
```

In background source, use `lynx.getJSContext()` for the equivalent local loop. Neither local loop reaches the other script. For long-lived local listeners, retain the handler and remove it during Native teardown.

## Timing and Registration

- Register Engine render listeners during synchronous main-script initialization, before yielding to async work. Late registration can miss initial rendering or trigger legacy global-function fallbacks.
- Do not rely on replay for unregistered listeners. The background runtime can queue work while it is not ready, but this is not a listener-registration cache; the main context does not provide such a cache.
- Treat cross-thread message delivery as asynchronous. Do not read a reply immediately after `context.dispatchEvent(...)`; update dependent state in the receiving handler. Local context dispatch can execute within the current call, so do not assume all Context events are deferred.
- Element PAPI `__DispatchEvent` runs element listeners synchronously. Propagation control must happen in that main-thread handler; a later background reply cannot stop the original event.

## Element Event PAPI

Use these APIs only in main-thread Fiber source. They are unavailable to background scripts and do not apply to Air/RadonDiff. Check the target SDK's event-refactor support (`enableEventHandleRefactor`) and installed `@lynx-js/type-element-api` declarations when integrating an existing build. Do not infer availability from browser Event APIs.

## Element Listener Contracts

Both listener APIs require all four arguments, including `{}` when no options are needed. Use runtime event names such as `"tap"` rather than markup attributes such as `bindtap` or `catchtap`. Retain the node, name, callback, and options for removal, including the same capture setting and closure/binding mode. Do not rely on duplicate registration or automatic removal for lifecycle cleanup.

A callback receives an `ElementEvent` payload; touch/custom event callbacks expose the native handle as `event.ref`. Pass that handle to propagation PAPIs, not the entire payload. Keep it on the main thread.

## Element Event Operations

| API                                                   | Contract                                                                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `__AddEventListener(node, name, handler, options)`    | Register a main-thread callback, or a Native handler name with the client closure mode |
| `__RemoveEventListener(node, name, handler, options)` | Remove the matching listener from that node                                            |
| `__CreateEvent(type, name, options, detail)`          | Return an opaque `ElementEventRef`                                                     |
| `__DispatchEvent(node, eventRef)`                     | Synchronously dispatch on the element tree; return the SDK's boolean dispatch result   |
| `__StopPropagation(eventRef)`                         | Stop further traversal while allowing remaining listeners on the current target        |
| `__StopImmediatePropagation(eventRef)`                | Also stop remaining listeners for this event on the current target                     |

### Listener Options

| Option         | Default        | Use                                                                                      |
| -------------- | -------------- | ---------------------------------------------------------------------------------------- |
| `capture`      | `false`        | Select a capture-phase listener for ordinary callback registration                       |
| `once`         | `false`        | Request one-shot delivery; verify target SDK support before relying on automatic removal |
| `closure_type` | `0` (`NONE`)   | Choose ordinary main-thread callbacks, compatibility bindings, or Native handlers        |
| `bind_type`    | `1` (`BUBBLE`) | Select compatibility binding behavior with `CORE` / `CLIENT` closure modes               |

Prefer a function callback with `{}` or `{ capture: true }` for Vanilla Lynx:

- `closure_type: 0` (`NONE`) registers a main-thread closure using ordinary listener options.
- `closure_type: 2` (`CORE`) implements compatibility `bind` / `main-thread:bind` behavior; `bind_type` determines capture/catch behavior.
- `closure_type: 3` (`CLIENT`) accepts a string handler name and routes the event to the host LogicExecutor in Embedded Mode. Use it only when that host integration exists.
- `closure_type: 1` (`JS`) is not an implemented shortcut to a background callback. Use a main-thread function and send selected serializable data through `lynx.getJSContext()`.

The compatibility `bind_type` values are `0` none, `1` bubble (`bindXXX`), `2` capture (`capture-bindXXX`), `3` capture-catch, `4` bubble-catch (`catchXXX`), and `5` global (`global-bindXXX`). These values do not change the runtime event name.

Some type versions expose `passive` and a boolean `signal`; do not pass a browser `AbortSignal` or assume browser cancellation semantics. The current PAPI surface has no `preventDefault` operation, so do not interpret the dispatch result as a browser default-action contract.

### Create and Control Element Events

The `__CreateEvent` type values are `0` none, `1` touch, `2` keyboard, `3` wheel, `4` pointer, `5` UI, `6` mouse, `7` message, and `8` custom. Use `8` for custom element events; send cross-thread messages through the Context API instead.

Supply all four creation arguments. Options include `capture`, `bubbles`, `cancelable`, and `composed`, defaulting to `false`. Enable `capture` for ancestor capture traversal and `bubbles` for ancestor bubbling; registering a capture listener alone does not enable capture traversal for a synthetic event.

```javascript
// Main-thread source; actionArea is an existing ElementRef.
const customEventOptions = {};

function onSelectionChange(event) {
  console.log('Selection changed', event);
  if (event.ref) {
    __StopPropagation(event.ref);
  }
}

__AddEventListener(
  actionArea,
  'selectionchange',
  onSelectionChange,
  customEventOptions,
);

const eventRef = __CreateEvent(
  8,
  'selectionchange',
  { capture: true, bubbles: true },
  { selectedId: 'first' },
);
__DispatchEvent(actionArea, eventRef);

// Remove during node replacement or Native teardown.
__RemoveEventListener(
  actionArea,
  'selectionchange',
  onSelectionChange,
  customEventOptions,
);
```

Use `__StopImmediatePropagation(event.ref)` when later listeners on the same target must also be suppressed. Handle propagation before dispatching any background task, and flush any later UI mutations in the main-thread handler.

## Implementation Routing

| Task                                                   | Read                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Track and clean up Element PAPI node listeners         | [`main-thread.md#bind-element-events`](main-thread.md#bind-element-events)           |
| Handle initial Engine rendering                        | [`main-thread.md#render`](main-thread.md#render)                                     |
| Apply Engine page-data or GlobalProps updates          | [`main-thread.md#engine-driven-update`](main-thread.md#engine-driven-update)         |
| Clean up on Native page destruction                    | [`main-thread.md#lifecycle-cleanup`](main-thread.md#lifecycle-cleanup)               |
| Send background tasks/data and apply patches           | [`main-thread.md#background-driven-update`](main-thread.md#background-driven-update) |
| Receive messages, run heavier work, and return patches | [`background.md`](background.md)                                                     |

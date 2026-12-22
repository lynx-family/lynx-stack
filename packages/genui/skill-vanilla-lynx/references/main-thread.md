# Main Thread Rendering Reference

Use this reference when writing main-thread source (`<script thread="main">` for `.lynxml` or `main-thread.ts` for Rspeedy) that creates the page manually with `__CreatePage("0", 0)` and wires Engine/Native lifecycle hooks directly.

Read [`element-papi.md`](element-papi.md) for the main-thread JS environment, full Element PAPI surface, and text/image update rules. Read [`element-events.md`](element-events.md) for Element listener contracts and [`event.md`](event.md) for communication contexts and Engine/Native event sources. If the page needs a background thread, read [`background.md`](background.md).

## Responsibilities

- Create the page root and child nodes with Element PAPI APIs.
- Apply classes, attributes, inline styles, datasets, and child relationships.
- Bind lightweight node events on the main thread and remove those listeners during cleanup.
- Render initial data from `__RenderPage` (and initial host `lynx.__globalProps ?? {}` when needed).
- Apply later engine data from `__UpdatePage` and `__UpdateGlobalProps` to the UI tree.
- Register `__DestroyLifetime` on `lynx.getNative()` to remove runtime and node listeners.
- Rely on the SDK default flush for initial `renderPage`; flush later UI mutations once per batch, and defer flushes (and any structural tree edits) out of synchronous scroll, animation, and transition callbacks.
- For background-thread workflows, heavy business logic, timers, async requests, or native calls, read [`background.md`](background.md).

## System Metadata

Vanilla Lynx Fiber main-thread source reads `lynx.SystemInfo`; background source reads global `SystemInfo` or `globalThis.SystemInfo`. The engine's [`MTSRuntime::RegisterLynx`](https://github.com/lynx-family/lynx/blob/319e600c01974b674072fa1d05149fba69319604/core/shell/runtime/mts/mts_runtime.cc#L286) installs the main-thread property on `lynx`, while the [background global binding](https://github.com/lynx-family/lynx/blob/319e600c01974b674072fa1d05149fba69319604/core/runtime/js/bindings/global.cc#L59) installs `SystemInfo` on the global object.

Frameworks can add their own aliases: [ReactLynx initialization](https://github.com/lynx-family/lynx-stack/blob/63bcbfccfa408fa651967f119cbf83152a2d08a2/packages/react/runtime/src/snapshot/lynx/env.ts#L14) assigns `globalThis.SystemInfo = lynx.SystemInfo ?? {}` on the main thread. A DevTool expression or shared type declaration for such a page does not establish a built-in global for raw Vanilla Lynx `.lynxml`. The checker allows an alias that the main-thread source explicitly initializes; otherwise use `lynx.SystemInfo`.

## Element PAPI Surface

For the full main-thread Element PAPI surface, `ElementRef` handle rules, and forbidden compiler-only/legacy PAPIs, read [`element-papi.md`](element-papi.md).

When creating the page root manually (without a declarative `<page>`), always pass literal `"0"` and `0` to `__CreatePage("0", 0)`, retain `page` so it owns every top-level UI node, and obtain numeric `pageId` from `__GetElementUniqueID(page)` (never inline `__CreatePage` inside `__GetElementUniqueID`).

For portable subtree replacement, pass node arrays and read current children from the parent:

```javascript
__ReplaceElements(parent, [nextChild], __GetChildren(parent));
```

## Build the Tree

Create the page root once, then create and append child nodes. Append every top-level UI node to that retained Page, and keep node references that need later updates in module scope.

### Vertically Scrollable Container

Prefer a vertically scrollable container for page-level content because the page root does not scroll by itself. Ensure the scroll view resolves to a viewport-bounded height: it may inherit the viewport height through its layout chain or declare a height when the surrounding layout does not provide one. Then append a regular view as its content container. Use a non-scrollable root container only when the content is known to fit within the viewport.

```javascript
const page = __CreatePage('0', 0);
const pageId = __GetElementUniqueID(page);
__SetClasses(page, 'page');

const scrollView = __CreateScrollView(pageId);
__SetClasses(scrollView, 'page-scroll');
__SetAttribute(scrollView, 'scroll-orientation', 'vertical');
__AppendElement(page, scrollView);

const container = __CreateView(pageId);
__SetClasses(container, 'container');
__AppendElement(scrollView, container);

const title = __CreateText(pageId);
__SetClasses(title, 'title');
__AppendElement(title, __CreateRawText('Hello Lynx!'));
__AppendElement(container, title);

const actionArea = __CreateView(pageId);
__SetClasses(actionArea, 'button button-primary');
__SetInlineStyles(actionArea, 'width: 100%; height: 48px;');
__SetID(actionArea, 'submit-button');
__SetAttribute(actionArea, 'aria-label', 'Submit form');
__SetDataset(actionArea, { action: 'submit' });
__AppendElement(container, actionArea);

const image = __CreateImage(pageId);
__SetClasses(image, 'hero-image');
__SetAttribute(image, 'src', 'https://example.com/image.png');
__AppendElement(container, image);
```

## Text and Image Updates

See [`element-papi.md#text-updates`](element-papi.md#text-updates) and [`element-papi.md#image-updates`](element-papi.md#image-updates) for the full contracts. For an image whose source will switch for the same logical item, set `defer-src-invalidation` before assigning its initial `src`:

```javascript
const changingImage = __CreateImage(pageId);
__SetAttribute(changingImage, 'defer-src-invalidation', true);
__SetAttribute(changingImage, 'src', initialSource);
```

## Bind Element Events

Element PAPI node events must always be bound and removed on the main thread. Background-thread source never receives an `ElementRef` and never calls `__AddEventListener` or `__RemoveEventListener`.

See [`element-events.md`](element-events.md) for the portable 4-argument listener contract and common options, and [`event.md#element-event-papi`](event.md#element-event-papi) for synthetic events, compatibility options, and propagation control through `event.ref`.

### Main-Thread Node Events

Keep the handler on the main thread when an event only mutates UI state. Track every listener so node replacement and `__DestroyLifetime` cleanup can remove it with the corresponding node, event name, handler, and options.

```javascript
const elementEventListeners = [];

function bindMainThreadEvent(node, name, handler, eventOptions) {
  __AddEventListener(node, name, handler, eventOptions);
  elementEventListeners.push({ node, name, handler, eventOptions });
}

function clearNodeEvents(element) {
  for (const child of __GetChildren(element)) {
    clearNodeEvents(child);
  }

  for (let index = elementEventListeners.length - 1; index >= 0; index -= 1) {
    const listener = elementEventListeners[index];
    if (!__ElementIsEqual(listener.node, element)) continue;

    elementEventListeners.splice(index, 1);
    __RemoveEventListener(
      listener.node,
      listener.name,
      listener.handler,
      listener.eventOptions,
    );
  }
}

function clearNodesEvents(elements) {
  for (const element of elements) {
    clearNodeEvents(element);
  }
}

function clearAllEvents() {
  const currentListeners = elementEventListeners.splice(0);
  for (const { node, name, handler, eventOptions } of currentListeners) {
    __RemoveEventListener(node, name, handler, eventOptions);
  }
}
```

Bind a lightweight main-thread handler for direct UI updates:

```javascript
bindMainThreadEvent(
  actionArea,
  'tap',
  () => {
    updatePage({ value: 'Submitted' });
  },
  {},
);
```

### Background-Thread Event Dispatch

When a node event needs heavier business logic, async work, timers, or native calls, keep the Element PAPI listener on the main thread and dispatch a small, serializable task through the cross-thread bridge. Never send a function or `ElementRef`. The helper below uses `dispatchEventToBackground` from [Background-Driven Update](#background-driven-update); the background script receives the task as described in [`background.md`](background.md).

```javascript
function bindBackgroundEvent(node, name, handlerName, data) {
  bindMainThreadEvent(
    node,
    name,
    () => {
      dispatchEventToBackground(handlerName, data);
    },
    {},
  );
}
```

Bind the main-thread node event to a background task name and serializable payload:

```javascript
bindBackgroundEvent(actionArea, 'longpress', 'computeSummary', [
  { value: 3 },
  { value: 4 },
]);
```

## Render

Use the engine environment returned from `lynx.getEngine()` for the initial `__RenderPage` lifecycle event. Register the listener during synchronous script initialization. `renderPage` can rely on the SDK default flush.

The render and update examples below share this module-scope setup:

```javascript
const renderPageEventName = '__RenderPage';
const updatePageEventName = '__UpdatePage';
const updateGlobalPropsEventName = '__UpdateGlobalProps';
const destroyLifetimeEventName = '__DestroyLifetime';

Object.assign(globalThis, {
  processData(data) {
    return data;
  },
});

const engine = lynx.getEngine();
const native = lynx.getNative();

let currentState = {};
let valueText;
let valueRawText;
let rendered = false;

function normalizeInitialData(data) {
  return {
    ...data,
    color: data?.color ?? 'red',
    value: data?.value ?? 'Hello Lynx!',
  };
}

function normalizePatch(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {};
  }
  return data;
}

let currentGlobalProps = normalizePatch(lynx.__globalProps);
```

Currently, Lynx SDK requires a `processData` implementation on `globalThis`. The main-thread script can instead assign its own data-processing function when native initialization data needs normalization.

Initial host `GlobalProps` are exposed on `lynx.__globalProps` before `__RenderPage` runs (normalize with `lynx.__globalProps ?? {}`; never read bare `__globalProps`, which is not a Fiber global). The engine dispatches `__RenderPage` with the initial page-data payload. Process that payload and create the initial Element PAPI tree in `renderPage`. The handler may ignore its payload when the implementation does not need engine-provided data. Do not call `__FlushElementTree()` solely for this initial render; rely on the SDK default flush.

```javascript
function applyTheme(globalProps) {
  __SetClasses(page, globalProps.theme === 'dark' ? 'page page-dark' : 'page');
}

function renderPage(data, globalProps) {
  currentState = data;
  applyTheme(globalProps);

  const containerView = __CreateView(pageId);
  valueText = __CreateText(pageId);
  __SetInlineStyles(valueText, `color: ${data.color};`);
  valueRawText = __CreateRawText(data.value);
  __AppendElement(valueText, valueRawText);
  __AppendElement(containerView, valueText);
  __AppendElement(page, containerView);
}

function onRenderPage(event) {
  if (rendered) return;
  rendered = true;
  const [data] = event.data;
  renderPage(normalizeInitialData(data), currentGlobalProps);
}

engine.addEventListener(renderPageEventName, onRenderPage);
```

## Update

Updates after the initial render mutate the existing tree on the main thread and submit a flush appropriate to the update driver. Choose the update driver based on where the new data originates.

### Incremental Updates and Performance

Avoid declarative-style `clear(container)` + subtree rebuilds on state changes:

- **Retain skeletons and patch in place:** Build stable containers, icons/images, and fixed or keyed slots once, keep their `ElementRef` handles, and mutate only changed text (`__SetAttribute(rawText, "text", nextText)`), classes, styles, or attributes.
- **Reserve `__ReplaceElements` for coarse mode switches:** Only replace subtrees for major view transitions (such as `loading` ↔ `error` ↔ `content` or switching modal kinds), not for counters, countdowns, badges, progress bars, or button states.
- **Keep `<image>` and animated/stateful nodes mounted:** Recreating `<image>` re-triggers loading/decoding and can flicker; recreating animated or stateful views resets state. Omit `defer-src-invalidation` on `<image>` slots recycled across different list items so the prior item's image does not linger.
- **Flush once per patch and mount off-screen UI lazily:** Return a `dirty` boolean from section updaters so the top-level patch handler calls `__FlushElementTree()` once; create modals and drawers when opened rather than in `__RenderPage`.

```javascript
let cardRefs;

function mountCard(parent, initial) {
  const root = __CreateView(pageId);
  __SetClasses(root, 'card');
  const badge = __CreateImage(pageId);
  __SetAttribute(badge, 'defer-src-invalidation', true);
  __SetAttribute(badge, 'src', initial.badgeSrc);
  const countText = __CreateText(pageId);
  const countRawText = __CreateRawText(String(initial.count));
  __AppendElement(countText, countRawText);
  __AppendElement(root, badge);
  __AppendElement(root, countText);
  __AppendElement(parent, root);
  cardRefs = {
    badge,
    badgeSrc: initial.badgeSrc,
    countRawText,
    count: String(initial.count),
  };
}

function updateCard(patch) {
  if (!cardRefs) return false;
  let dirty = false;
  if (patch.badgeSrc !== undefined && patch.badgeSrc !== cardRefs.badgeSrc) {
    cardRefs.badgeSrc = patch.badgeSrc;
    __SetAttribute(cardRefs.badge, 'src', patch.badgeSrc);
    dirty = true;
  }
  if (patch.count !== undefined && String(patch.count) !== cardRefs.count) {
    cardRefs.count = String(patch.count);
    __SetAttribute(cardRefs.countRawText, 'text', cardRefs.count);
    dirty = true;
  }
  return dirty;
}

function applyStatePatch(patch) {
  let dirty = false;
  if (updateCard(patch)) dirty = true;
  // Combine other section updaters before flushing once.
  if (dirty) __FlushElementTree();
}
```

### Flush Timing and Synchronous Host Callbacks

Route flushes according to what triggered the update:

| Update origin                                                                                                        | Flush and mutation rule                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial render (`__RenderPage`)                                                                                      | Rely on the SDK default flush; omit `__FlushElementTree()`.                                                                                                                                                                                                                                                                                                                                                                                                       |
| Host lifecycle updates (`__UpdatePage`, `__UpdateGlobalProps`)                                                       | Patch existing nodes and flush once after the batch (forward originating `options` to `flushElementTree(options)` when using `@lynx-js/lynx-runtime`).                                                                                                                                                                                                                                                                                                            |
| Discrete actions (`tap`, `PatchFromBackground`)                                                                      | Patch in place and call `__FlushElementTree()` once after the batch.                                                                                                                                                                                                                                                                                                                                                                                              |
| Synchronous scroll, animation, transition, and continuous gesture callbacks (`scroll*`, `animation*`, `transition*`) | Never call `__AppendElement`, `__RemoveElement`, `__ReplaceElements`, or `__FlushElementTree()` synchronously. Keep show/hide UI mounted and toggle classes/`opacity`, coalescing optionless flushes to the next frame via `requestNextFlush()` (with `@lynx-js/lynx-runtime`) or a single-slot `requestAnimationFrame` helper. Defer unavoidable structural swaps or animation restarts (mutation + flush) into `requestAnimationFrame` with a generation guard. |

Deferring only the flush (including `requestNextFlush()`) does **not** make synchronous node removal inside a scroll or animation callback safe; move tree-membership changes out of the callback as well. Track pending `requestAnimationFrame` IDs with `null` and test `!== null` (never truthiness), because main-thread rAF IDs can start at `0`. Cancel pending frames during `__DestroyLifetime` cleanup.

```javascript
let pendingFlushId = null;
let pendingTransitionId = null;
let transitionGeneration = 0;

function scheduleFlush() {
  if (pendingFlushId !== null) return;
  pendingFlushId = requestAnimationFrame(() => {
    pendingFlushId = null;
    __FlushElementTree();
  });
}

function invalidatePendingTransition() {
  transitionGeneration += 1;
  if (pendingTransitionId !== null) {
    cancelAnimationFrame(pendingTransitionId);
    pendingTransitionId = null;
  }
}

function cancelPendingFrames() {
  invalidatePendingTransition();
  if (pendingFlushId !== null) {
    cancelAnimationFrame(pendingFlushId);
    pendingFlushId = null;
  }
}

let fadeVisible = false;

// Keep scroll-edge overlays mounted from initial render; toggle classes/opacity.
function onScroll(event) {
  const showFade = (event.detail?.scrollTop ?? 0) > 8;
  if (showFade === fadeVisible) return;
  fadeVisible = showFade;
  __SetClasses(topFade, showFade ? 'edge-fade edge-fade-visible' : 'edge-fade');
  scheduleFlush();
}

// Defer structural subtree replacement + flush out of animationend.
// Also call invalidatePendingTransition() when a new transition, state switch,
// or reload supersedes the current panel.
function onExitAnimationEnd() {
  invalidatePendingTransition();
  const generation = transitionGeneration;
  pendingTransitionId = requestAnimationFrame(() => {
    if (generation !== transitionGeneration) return;
    pendingTransitionId = null;
    commitNextPanel();
    __FlushElementTree();
  });
}
```

Call `cancelPendingFrames()` inside `cleanupLifecycle()` during `__DestroyLifetime` teardown alongside listener removal.

### Engine-Driven Update

The engine dispatches `__UpdatePage` with later page-data payloads and `__UpdateGlobalProps` with later host `GlobalProps` payloads:

- In `__UpdatePage`, merge only the provided fields for ordinary updates. When `event.data[1]?.resetPageData` is true, replace page state and restore initial defaults for omitted fields. Apply the changes to the existing nodes and flush once.
- In `__UpdateGlobalProps`, read `const [globalProps] = event.data` rather than re-reading `lynx.__globalProps` alone (Web dispatches `event.data` without reassigning `lynx.__globalProps` in place), shallow-merge onto `currentGlobalProps` so partial host updates (for example on Web or Harmony) preserve omitted keys, apply the UI mutation, and call `__FlushElementTree()`.
- Either handler may remain a no-op placeholder on `lynx.getEngine()` when the page intentionally does not consume that update channel, preventing Native hosts from falling back to missing `globalThis.updatePage` or `globalThis.updateGlobalProps` functions.

```javascript
function updatePage(data, resetPageData = false) {
  const patch = resetPageData
    ? normalizeInitialData(data)
    : normalizePatch(data);
  currentState = resetPageData ? patch : { ...currentState, ...patch };

  if (patch.color !== undefined && valueText) {
    __SetInlineStyles(valueText, `color: ${patch.color};`);
  }

  if (patch.value !== undefined && valueRawText) {
    __SetAttribute(valueRawText, 'text', String(patch.value));
  }

  __FlushElementTree();
}

function onUpdatePage(event) {
  if (!rendered) return;
  const [data, options] = event.data;
  updatePage(data, options?.resetPageData);
}

function onUpdateGlobalProps(event) {
  const [globalProps] = event.data;
  currentGlobalProps = {
    ...currentGlobalProps,
    ...normalizePatch(globalProps),
  };
  if (!rendered) return;
  applyTheme(currentGlobalProps);
  __FlushElementTree();
}

engine.addEventListener(updatePageEventName, onUpdatePage);
engine.addEventListener(updateGlobalPropsEventName, onUpdateGlobalProps);
```

### Background-Driven Update

See [`event.md`](event.md) for cross-thread bridge pairing (`lynx.getJSContext()` on main ↔ `lynx.getCoreContext()` on background) and [`background.md`](background.md) for the background task/state handler. On the main thread, reuse one `lynx.getJSContext()` bridge to dispatch tasks/data and apply incoming `PatchFromBackground` updates with `__FlushElementTree()`. Clean up each script's bridge listeners through its own Native destruction event:

```javascript
const backgroundThread = lynx.getJSContext();

function dispatchDataToBackground(data) {
  backgroundThread.dispatchEvent({
    type: 'UpdateDataFromMainThread',
    data,
  });
}

function dispatchEventToBackground(handlerName, data) {
  backgroundThread.dispatchEvent({
    type: 'DispatchEventToBackground',
    data: { handlerName, data },
  });
}

function onBackgroundPatch(event) {
  const patch = event.data;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return;

  currentState = { ...currentState, ...patch };
  if (patch.total !== undefined && valueRawText) {
    __SetAttribute(valueRawText, 'text', String(patch.total));
    __FlushElementTree();
  }
}

function cleanupBackgroundBridge() {
  backgroundThread.removeEventListener(
    'PatchFromBackground',
    onBackgroundPatch,
  );
  native.removeEventListener(destroyLifetimeEventName, cleanupBackgroundBridge);
}

backgroundThread.addEventListener('PatchFromBackground', onBackgroundPatch);
native.addEventListener(destroyLifetimeEventName, cleanupBackgroundBridge);
```

If background tasks use page data, call `dispatchDataToBackground(processedData)` during render before dispatching any tasks. Forward later Engine or `GlobalProps` updates as needed. Keep `__DestroyLifetime` on `lynx.getNative()`; it is not an app-defined bridge message.

## Lifecycle Cleanup

Native dispatches `__DestroyLifetime` when the LynxView is torn down. Remove render, update, and `GlobalProps` listeners from `engine`, node listeners through Element PAPI, and the destroy listener from `native`. Release retained node references. A background script independently subscribes to its Native destroy event only when it owns resources that need cleanup.

```javascript
function cleanupLifecycle() {
  cancelPendingFrames();
  engine.removeEventListener(renderPageEventName, onRenderPage);
  engine.removeEventListener(updatePageEventName, onUpdatePage);
  engine.removeEventListener(updateGlobalPropsEventName, onUpdateGlobalProps);
  native.removeEventListener(
    destroyLifetimeEventName,
    cleanupLifecycle,
  );
  clearAllEvents();
  valueText = undefined;
  valueRawText = undefined;
}

native.addEventListener(destroyLifetimeEventName, cleanupLifecycle);
```

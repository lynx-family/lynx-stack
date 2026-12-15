# Background Thread Reference

Add background-thread source when a Vanilla Lynx app needs heavier work: `<script thread="background">` for `.lynxml` or `background.ts` for Rspeedy. The background thread can own business state, async requests, timers, native calls, data processing, or other work that should stay off the UI thread.

Read [`event.md`](event.md) for communication contexts and the separate Engine/Native event sources.

## Role

- Listen for messages from the main thread.
- Merge main-thread data into background-owned state.
- Run heavier tasks requested by the main thread.
- Keep background-owned app state.
- Dispatch serializable patches back to the main-thread script so it can update and flush the UI.
- Never call Element PAPI APIs or `__FlushElementTree()` from the background thread.
- Subscribe to `__DestroyLifetime` on `lynx.getNative()` only when the background source owns listeners, timers, pending async work, retained state, or other resources that need cleanup.

Simple UI updates do not need a background thread; keep them in the main-thread source. Do not add an otherwise empty background block solely to bind `__DestroyLifetime`.

## Listen for Messages dispatched from Main Thread

Call `setupBackground()` once at module startup. Use `const mainThread = lynx.getCoreContext()` to name the cross-thread target explicitly, then reuse it to listen for messages dispatched from the main thread through `lynx.getJSContext().dispatchEvent`.

```javascript
const mainThread = lynx.getCoreContext();
const native = lynx.getNative();
const backgroundListeners = [];

function addBackgroundListener(name, handler) {
  mainThread.addEventListener(name, handler);
  backgroundListeners.push({ name, handler });
}

function clearBackgroundListeners() {
  const currentListeners = backgroundListeners.splice(0);
  for (const { name, handler } of currentListeners) {
    mainThread.removeEventListener(name, handler);
  }
}

function onDestroyLifetime() {
  clearBackgroundListeners();
  native.removeEventListener('__DestroyLifetime', onDestroyLifetime);
}

function setupBackground() {
  addBackgroundListener('UpdateDataFromMainThread', (event) => {
    const data = event.data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      updateDataFromMainThread(data);
    }
  });

  addBackgroundListener('DispatchEventToBackground', (event) => {
    const payload = event.data;
    if (!payload || typeof payload.handlerName !== 'string') return;
    handleBackgroundTask(payload.handlerName, payload.data);
  });

  native.addEventListener('__DestroyLifetime', onDestroyLifetime);
}
```

Cancel any outstanding timers and guard async completions in the same teardown path. Native sends the destroy event directly to this runtime; cleanup need not wait for a message from the main script.

## Dispatch Patches to the Main Thread

Reuse the same module-level `mainThread` returned by `lynx.getCoreContext()` to dispatch background changes to the main thread. The main thread listens for the corresponding `PatchFromBackground` event through `backgroundThread`, returned by `lynx.getJSContext()`.

When tasks depend on initial page data, send `UpdateDataFromMainThread` before the first `DispatchEventToBackground` task. The first data message seeds state already visible on the main thread, so this example skips its return patch. A task that runs first could compute from empty state and then have its result overwritten by the seed.

Keep background data private to the background runtime. When it changes, compare top-level entries by reference (`value !== lastSyncedData[key]`) and dispatch only changed keys in a `PatchFromBackground` event. Prefer flat, narrow patch keys over whole-page state blobs: replacing a large nested object or array on every minor update defeats reference equality and pushes unnecessary work to the main thread. Replace changed top-level values via `setData(...)` instead of mutating nested objects or arrays in place. The background thread must not call Element PAPI APIs or `__FlushElementTree()`; the main thread receives the patch, owns the actual UI mutation, and flushes the update.

```javascript
const data = {};
let lastSyncedData = { ...data };
let isFirstScreenDataFromMainThread = true;

function getData() {
  return { ...data };
}

function dispatchPatchToMainThread() {
  const patch = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== lastSyncedData[key]) {
      patch[key] = value;
    }
  }
  if (Object.keys(patch).length === 0) return;
  lastSyncedData = { ...data };
  mainThread.dispatchEvent({
    type: 'PatchFromBackground',
    data: patch,
  });
}

function setData(patch, shouldSyncToMainThread = true) {
  Object.assign(data, patch);
  if (!shouldSyncToMainThread) {
    lastSyncedData = { ...data };
    return;
  }
  dispatchPatchToMainThread();
}

function updateDataFromMainThread(nextData) {
  const shouldSyncToMainThread = !isFirstScreenDataFromMainThread;
  isFirstScreenDataFromMainThread = false;
  setData(nextData, shouldSyncToMainThread);
}
```

## Handle Background Tasks

Handle task requests by `handlerName`. Unknown task names should return without mutating state. Keep async requests, timers, native calls, data processing, and other heavier business logic here instead of in the main-thread script.

```javascript
function handleBackgroundTask(handlerName, taskData) {
  if (handlerName === 'increment') {
    const currentData = getData();
    setData({ count: (currentData.count ?? 0) + 1 });
    return true;
  }

  if (handlerName === 'computeSummary') {
    const values = Array.isArray(taskData) ? taskData : [];
    const total = values.reduce((sum, item) => sum + (item.value ?? 0), 0);
    setData({ total });
    return true;
  }

  if (handlerName.startsWith('select:')) {
    setData({ selectedId: handlerName.slice('select:'.length) });
    return true;
  }

  return false;
}
```

## Data Guardrails

- Start critical first-screen data fetches before non-essential startup work (analytics, secondary prefetches, or non-first-screen external bundles).
- Do not store Element PAPI node references in background data.
- Do not echo first-screen data back to main thread or dispatch duplicate pre-first-paint state patches unless a second render is intentional.
- Keep dispatched messages serializable and small; send targeted render patches rather than full-page snapshots, functions, or node handles.

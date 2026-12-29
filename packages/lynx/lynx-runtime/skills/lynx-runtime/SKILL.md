---
name: lynx-runtime
description: |
  Integrate, explain, or troubleshoot the public `@lynx-js/lynx-runtime` APIs: MTS and BTS initialization, render and update lifecycles, GlobalProps, cross-thread messaging, flush scheduling, destruction, and isolated runtime scopes.
---

# Using `@lynx-js/lynx-runtime`

Use this skill for the public `@lynx-js/lynx-runtime` surface on the main thread
(MTS), background thread (BTS), and isolated scopes. Read the installed
package's `dist/*.d.ts` for exact TypeScript signatures and `README.md` for host
SDK version boundaries.

## 1. Entrypoints and Loading

| Environment                      | Entrypoint                                                                                   | How to load                                                                                                                                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bundled ESM project              | `@lynx-js/lynx-runtime/mts`, `@lynx-js/lynx-runtime/bts`, types from `@lynx-js/lynx-runtime` | Standard `import` (`"sideEffects": false`); guard thread-specific calls behind compile-time thread constants in shared files                                                                                       |
| Direct `.lynxml` delivery        | Version-pinned `/dist/iife/mts.js` and `/dist/iife/bts.js`                                   | Load as the first synchronous `<script src="...">` on each thread (exposes `LynxRuntime`); for hosts lacking external or shared-scope script support, inline `@lynx-js/lynx-runtime/iife/{mts,bts}` before merging |
| Multi-instance host / unit tests | `@lynx-js/lynx-runtime/scope`                                                                | `createMainThreadScope` and `createBackgroundThreadScope`                                                                                                                                                          |

Never load `@lynx-js/lynx-runtime` via blocking `lynx.fetchBundle(...).wait(...)`.

## 2. Core Lifecycle and Messaging APIs

- **MTS**: `onRenderPage(fn)`, `onUpdateData(fn)`, `onReload(fn)`,
  `onGlobalPropsChanged(fn)`, `onDestroy(fn)`, `isDestroyed()`,
  `getInitData()`, `getGlobalProps()`, `getSystemInfo()`,
  `sendMessage(type, data)`, `onMessage(type, fn)`, `flushElementTree(options?)`,
  `requestNextFlush()`, `setDataProcessor(fn)`, `setPageDataGetter(fn)`,
  `createPipeline(opts?)`, `markTiming(pipeline, timingKey)`.
- **BTS**: Call `const page = LynxRuntime.bindPage()` synchronously at startup
  and reuse the handle across async work (`onUpdateData`, `onReload`,
  `onGlobalPropsChanged`, `onGlobalEvent`, `sendMessage`, `onMessage`,
  `onDestroy`, `isDestroyed`, `getInitData`, `getGlobalProps`, `getSystemInfo`,
  `setEventHandler`).

### Rules

1. **Register initial listeners synchronously** at startup; missed inputs are
   not replayed.
2. **Avoid reserved top-level names** in classic main scripts (`renderPage`,
   `updatePage`, `updateGlobalProps`, `processData`, `getPageData`,
   `removeComponents`).
3. **Messaging**: `onMessage(type, (data) => ...)` receives `data` directly (not
   `{ type, data }`) and returns an idempotent `Unsubscribe` disposer.
   `sendMessage` has no startup buffer and requires JSON-serializable payloads;
   when initial MTS data must reach BTS regardless of startup order, pair a
   `probe` / `ready` handshake with a monotonic `revision` counter.
4. **Teardown and reload guards**: Inside `onDestroy`, `isDestroyed()` is
   already `true` — clean up unconditionally and do not flush or send messages.
   Guard async callbacks with `isDestroyed()` and increment a `revision` counter
   on `onReload` so stale async replies cannot overwrite reloaded state.
5. **Flush routing**:

| Update origin                                                   | Flush call                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `onRenderPage`                                                  | Omit — host submits the initial flush                                                                        |
| `onUpdateData` / `onReload` / `onGlobalPropsChanged`            | `flushElementTree(options)`                                                                                  |
| Discrete UI events or async message replies                     | `flushElementTree()` once after batched edits                                                                |
| Synchronous scroll / animation / transition / gesture callbacks | `requestNextFlush()` for optionless property/class updates (defers flushing only, not structural node edits) |

6. **Host SDK boundaries**: Verify `README.md` before relying on MTS `onDestroy`
   (Lynx SDK 3.4+ / `@lynx-js/web-core` 0.29.0+), `requestNextFlush()` (SDK
   3.0+), or BTS `onUpdateData` delivery.

## 3. Isolated Scopes and Unit Testing

Use `@lynx-js/lynx-runtime/scope` to drive isolated instances without touching
global host slots:

- `createMainThreadScope(options?)`: drives `scope.render(data, renderOpts?)`,
  `scope.update(data, updateOpts?)` (pass `{ reloadTemplate: true }` to trigger
  MTS `onReload`), `scope.updateGlobalProps(props)`, `scope.runHostUpdate(fn)`,
  and `scope.destroy()`.
- `createBackgroundThreadScope({ initData, context? })`: exposes
  `scope.runtime.bindPage()` (check teardown via `page.isDestroyed()`), and
  drives `scope.update(data, opts?)`, `scope.updateGlobalProps(props)`, and
  `scope.destroy()` (BTS scope has no direct reload injector).
- Pass a shared in-memory `context` to test MTS ↔ BTS messaging, flush
  microtasks (`await new Promise(r => setImmediate(r))`) when asserting async
  message handlers, and always call `scope.destroy()` in teardown.

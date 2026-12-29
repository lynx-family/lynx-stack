---
name: vanilla-lynx
description: |
  Primary skill for authoring, modifying, reviewing, or optimizing interactive `.lynxml` pages (buttons, events, state, dynamic DOM updates, animations, or background logic) and Vanilla Lynx Rspeedy projects using declarative `<page>`, LynxRuntime, Element PAPI, and Lynx CSS — without ReactLynx or JSX.
---

# Author Vanilla Lynx Pages

Use this skill to author interactive Lynx pages directly with declarative
`<page>`, `LynxRuntime`, Element PAPI, and Lynx CSS — without ReactLynx or JSX.

## Choose the Output Format

- Choose `.lynxml` when the user asks for a single file, a `.lynxml` page, or
  build-free delivery.
- Choose Rspeedy when the user asks for Rspeedy, a TypeScript project scaffold,
  or a bundled app build.
- Generic words such as app, page, card, or project do not select a format by
  themselves. If a complete authoring request lacks a delivery or build signal,
  ask one concise clarification before generating the deliverable.
- For a focused snippet or source-level question, answer directly without
  forcing a format choice.

## Core Rules

- In `.lynxml`, declare the initial UI tree in `<page>` (with `<style>` first
  for parallel CSS parsing). Inside `LynxRuntime.onRenderPage`, read the page
  root with `const page = __GetPageElement()`, query dynamic nodes once with
  `__QuerySelector(page, "#id", {})` and cache those `ElementRef` / `RawText`
  handles for later updates (avoid repeating `__QuerySelector` inside event or
  timer callbacks), and obtain `pageId` from `__GetElementUniqueID(page)` when
  creating additional nodes dynamically. In TypeScript-only Rspeedy projects
  (no declarative `<page>`), create the page root explicitly with
  `__CreatePage('0', 0)` and build the initial tree with Element PAPI (see
  `references/rspeedy-project.md`).
- Use `LynxRuntime` (`@lynx-js/lynx-runtime`) for all page lifecycle hooks
  (`onRenderPage`, `onUpdateData`, `onReload`, `onGlobalPropsChanged`,
  `onDestroy`), cross-thread messaging (`sendMessage`, `onMessage`), and tree
  flushing (`flushElementTree`, `requestNextFlush`).
- Keep Element PAPI tree creation, mutation, event binding, and flushing on the
  main thread (`<script thread="main">` or `main-thread.ts`). Add a background
  thread (`<script thread="background">` or `background.ts`) only for heavier
  business logic, async requests, timers, native calls, or external bundles, and
  send JSON-serializable patches back to the main thread via
  `LynxRuntime.bindPage()`.
- Retain existing nodes on incremental updates and mutate changed text, classes,
  styles, or attributes in place instead of clearing and rebuilding containers.
  Keep `.lynxml` lean (no large inline Base64 assets) and create modals or
  off-screen subtrees lazily on demand.
- Never mutate tree membership (`__AppendElement`, `__RemoveElement`,
  `__ReplaceElements`) or call `LynxRuntime.flushElementTree()` synchronously
  inside main-thread scroll, animation, transition, or continuous gesture
  callbacks. Coalesce property/class flushes with
  `LynxRuntime.requestNextFlush()`, and defer unavoidable structural edits +
  flush into `requestAnimationFrame` with a generation guard and `onDestroy`
  cancellation.
- Rely only on Lynx-supported ECMAScript built-ins (`Intl` is not built in),
  Element PAPI, `LynxRuntime`, and Lynx runtime globals (`lynx`, `console`,
  timers, `requestAnimationFrame`/`cancelAnimationFrame`, and background-only
  `SystemInfo`/`NativeModules`/`fetch`). Never use ReactLynx, JSX, or
  browser/Node globals (`window`, `document`, `navigator`, `localStorage`,
  `performance`).
- For complete authoring requests, deliver the adapted file's full contents;
  never answer with only an example path.

## Flush Rules

| Update origin                                                                        | Flush call                                                                     |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Initial `onRenderPage`                                                               | Omit — host submits the initial render                                         |
| `onUpdateData` / `onReload` / `onGlobalPropsChanged`                                 | `LynxRuntime.flushElementTree(options)`                                        |
| Discrete UI events (`tap`) or async replies                                          | Batch updates, then `LynxRuntime.flushElementTree()` once                      |
| High-frequency sync callbacks (scroll/animation/transition) — property/class updates | `LynxRuntime.requestNextFlush()`                                               |
| High-frequency sync callbacks — structural node changes                              | Defer mutation + `LynxRuntime.flushElementTree()` into `requestAnimationFrame` |

## Minimal Interactive `.lynxml` Skeleton

```xml
<!doctype lynx>
<lynx engine-version="4.2">
<style>
.page { display: flex; flex-direction: column; align-items: center; padding: 24px; }
</style>
<page class="page">
  <text id="count">0</text>
  <view id="increment"><text>Add one</text></view>
</page>
<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"></script>
<script thread="main">
const tapOptions = {};
let count = 0, countRaw, button;

function setCount(next) {
  count = next;
  if (countRaw) __SetAttribute(countRaw, "text", String(count));
}
function onTap() { setCount(count + 1); LynxRuntime.flushElementTree(); }

LynxRuntime.onRenderPage((data) => {
  const page = __GetPageElement();
  countRaw = __GetChildren(__QuerySelector(page, "#count", {}))[0];
  button = __QuerySelector(page, "#increment", {});
  setCount(typeof data?.count === "number" ? data.count : 0);
  __AddEventListener(button, "tap", onTap, tapOptions);
});
LynxRuntime.onUpdateData((patch, options) => {
  if (options?.resetPageData) setCount(typeof patch?.count === "number" ? patch.count : 0);
  else if (typeof patch?.count === "number") setCount(patch.count);
  LynxRuntime.flushElementTree(options);
});
LynxRuntime.onReload((data, options) => {
  setCount(typeof data?.count === "number" ? data.count : 0);
  LynxRuntime.flushElementTree(options);
});
LynxRuntime.onDestroy(() => {
  if (button) __RemoveEventListener(button, "tap", onTap, tapOptions);
  button = countRaw = undefined;
});
</script>
</lynx>
```

See `assets/examples/counter.lynxml` for the styled complete counter, and
`assets/examples/ping-pong.lynxml` for a dual-thread handshake example.

## Reference Routing

Read only the reference files needed for the current task:

| Task                                                                                | Read                             |
| ----------------------------------------------------------------------------------- | -------------------------------- |
| Deliver single-thread or dual-thread Vanilla Lynx as `.lynxml` and run validation   | `references/lynxml.md`           |
| Main-thread runtime globals, Element PAPI APIs, text/image updates, and performance | `references/element-papi.md`     |
| Element event listeners and host callback reentrancy                                | `references/element-events.md`   |
| Synthetic Element Event PAPI (`__CreateEvent`, `__DispatchEvent`, propagation)      | `references/synthetic-events.md` |
| Lynx layout, styling differences, responsive sizing, and images                     | `references/style.md`            |
| Author or review an Rspeedy Vanilla Lynx TypeScript project                         | `references/rspeedy-project.md`  |
| Build and load a plain JS/TS background-thread external bundle                      | `references/external-bundles.md` |

Pair with `lynx-xml` (`@lynx-js/lynx-xml/skill`) for container format and
`lynxml build` target compilation, `lynx-runtime` (`@lynx-js/lynx-runtime/skill`)
for full `LynxRuntime` API and scope details, and `lynx-check-css-support` /
`lynx-api-docs` for CSS property and Lynx version compatibility lookups.

## Validation and Verification

- Validate `.lynxml` documents before delivery using the bundled static checker
  (`node "$SKILL_DIR/scripts/check-lynxml.mjs" path/to/page.lynxml`) or
  `npx @lynx-js/lynx-xml check path/to/page.lynxml`.
- For local or device verification, serve the `.lynxml` file (or build for a
  target host with `lynxml build`) and hand off execution, inspection, logs, and
  screenshots to `lynx-simulator` or `lynx-devtool`.

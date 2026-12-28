# Main-Thread Element PAPI Reference

Use this reference for main-thread JavaScript runtime boundaries, Element PAPI
node operations, and incremental UI update patterns.

## Main-Thread Runtime Environment

- Rely only on Lynx-supported ECMAScript built-ins (note that `Intl` is not built in),
  Element PAPI, `LynxRuntime`, and main-thread Lynx runtime globals
  (`lynx`, `console`, timers, and
  `requestAnimationFrame`/`cancelAnimationFrame`).
- Do not use ReactLynx, JSX, virtual DOM, or browser/Node globals such as
  `window`, `document`, `navigator`, `localStorage`, or `performance`. Use
  either `Date.now()` or the `requestAnimationFrame` callback timestamp
  consistently without mixing the two; `lynx.performance` is for trace/timing
  observation and has no `.now()`.
- Read system metadata from `lynx.SystemInfo` on the main thread (or
  `LynxRuntime.getSystemInfo()`). Fields are read-only.

## Element PAPI Surface

All main-thread Element PAPI declarations are published in
`@lynx-js/type-element-api`.

Treat `ElementRef` as an opaque main-thread handle. Never read or write its
properties, enumerate it, clone or spread it, serialize it, or attach application
state to it. Use Element PAPI APIs to inspect or mutate element state, and use
`__ElementIsEqual` to compare node references.

### Tree Query, Creation, and Mutation APIs

Obtain numeric `pageId` from `__GetElementUniqueID(page)` where
`page = __GetPageElement()`. Pass `pageId` as the first argument to specialized
page-owned creation APIs (`__CreateView`, `__CreateScrollView`, `__CreateText`,
`__CreateImage`, `__CreateFrame`, `__CreateWrapperElement`). For generic tag
creation, pass the tag name first and `pageId` second:
`__CreateElement(tag, pageId)`. `__CreateRawText` takes visible text instead of
`pageId`.

| API                                                                                                      | Contract & Use                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `__GetPageElement()`                                                                                     | Read the existing page root element created from `<page>`.                                                                                                                     |
| `__QuerySelector(node, selector, options)`                                                               | Query a descendant element (for example `__QuerySelector(page, "#count", {})`).                                                                                                |
| `__CreateScrollView(pageId)` / `__CreateView(pageId)` / `__CreateImage(pageId)` / `__CreateText(pageId)` | Create scrollable, container, image, or text nodes owned by `pageId`.                                                                                                          |
| `__CreateElement(tag: string, pageId: number)`                                                           | Create a generic element by tag name owned by `pageId` (`tag` first, `pageId` second).                                                                                         |
| `__CreateRawText(text: string)`                                                                          | Create a text leaf to append directly under a Text node.                                                                                                                       |
| `__AppendElement(parent: ElementRef, child: ElementRef)`                                                 | Attach `child` under `parent` (both arguments must be node handles, never ids).                                                                                                |
| `__ReplaceElements(parent: ElementRef, inserted, removed)`                                               | Replace `removed` children under `parent` with `inserted` (each accepts a node, node array, or `undefined`; for portable replacement pass arrays and `__GetChildren(parent)`). |
| `__GetChildren(parent: ElementRef)`                                                                      | Read direct children before subtree replacement or listener cleanup.                                                                                                           |

### Node Property, Event, and Utility APIs

| API                                                                                     | Contract & Use                                                                                       |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `__SetID(node, id)` / `__GetID(node)`                                                   | Set (`string` or `null`) or read a stable element id.                                                |
| `__SetClasses(node, classes)` / `__AddClass(node, className)` / `__GetClasses(node)`    | Replace classes (use `""` to clear), append one class, or read class names (`string[]`).             |
| `__SetInlineStyles(node, styles)` / `__GetInlineStyles(node)`                           | Apply runtime-computed inline styles or read the inline style string.                                |
| `__SetAttribute(node, name, value)` / `__GetAttributeByName(node, name)`                | Set or read a named element attribute.                                                               |
| `__SetDataset(node, dataset)` / `__AddDataset(node, key, value)` / `__GetDataset(node)` | Merge by key, set one entry, or read the dataset. Neither `{}` nor `undefined` clears existing keys. |
| `__AddEventListener(node, eventName, handler, options)`                                 | Bind a main-thread UI event. All 4 arguments are required; pass `{}` when no options are needed.     |
| `__RemoveEventListener(node, eventName, handler, options)`                              | Remove a node listener during replacement or teardown using the matching 4-argument tuple.           |
| `__GetElementUniqueID(node)` / `__ElementIsEqual(left, right)`                          | Obtain numeric `pageId` or compare opaque `ElementRef` handles.                                      |

Do not call compiler-only or legacy PAPIs (`__CreateFor`, `__CreateIf`,
`__UpdateIfNodeIndex`, `__UpdateForChildCount`, `__SetLepusInitData`,
`__CreateStyleObject`, `__SetStyleObject`, `__UpdateStyleObject`, or
`__AddEvent`) in main-thread code.

## Incremental Updates and Performance

- **Retain skeletons and patch in place**: Query or build stable containers,
  icons/images, and fixed or keyed slots once, keep their `ElementRef` handles,
  and mutate only changed text, classes, styles, or attributes.
- **Reserve `__ReplaceElements` for coarse mode switches**: Only replace
  subtrees for major view transitions (such as `loading` ↔ `error` ↔ `content`
  or switching modal kinds), not for counters, badges, progress bars, or button
  states. Remove element listeners on detached subtrees before replacing them.
- **Flush once per patch and mount off-screen UI lazily**: Track a `dirty` flag
  across section updaters so the top-level handler flushes once; create modals
  or drawers when opened rather than during initial render.
- **Scrollable page layout**: The page root does not scroll by itself. Wrap
  variable-height content in a `<scroll-view scroll-orientation="vertical">` with
  a viewport-bounded height (inherited through its layout chain or explicit).

## Text Updates

Create RawText nodes only as direct children of a Text node. For later text
updates, retain the RawText handle and mutate its `"text"` attribute in place
(`__SetAttribute(rawText, "text", nextText)`) to avoid allocating a new leaf on
frequent updates (such as counters or countdowns), or retain the Text parent and
replace its children when rebuilding inline text runs.

## Image Updates

When an existing image for the same logical item will switch sources, retain the
`<image>` handle and set `defer-src-invalidation` before its initial `src`. This
keeps the current resource visible until the replacement loads. Do not enable
`defer-src-invalidation` on list slots that are recycled across different items
— otherwise the newly bound item briefly displays the previous item's image.
Track the last assigned `src` and skip a later assignment when the value is
unchanged; static images do not need this attribute. Never destroy and recreate
an `<image>` node during an unrelated state update — recreating the node
re-triggers image loading and causes visible flicker.

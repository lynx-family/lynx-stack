---
applyTo: "packages/web-platform/web-elements/src/elements/XText/**"
---

When updating `x-text` truncation measurement, keep text-like inline containers such as `x-text`, `inline-text`, `raw-text`, and `lynx-wrapper` transparent so their descendants are measured with DFS. Treat `x-view` as one atomic inline box; measuring both the `x-view` and its child boxes can double-count inline views and make one visual line look like multiple lines.

Keep `x-svg` alongside `x-image` in text layout selectors, including `lynx-wrapper` and `inline-truncation` contexts. Both render through an `img` shadow part and use the existing generic element handling in `XTextTruncation` for character counting and clipping.

Text selection changes originate from `document.selectionchange`. Attach that listener through the element-reactive event enablement hook so it only exists while `selectionchange` is bound, track the exact `Document` used for registration so node adoption removes the listener from the original document, and dispatch the Lynx-facing event from the target text element without bubbling to avoid feeding it back into the document listener.

When reading a selection inside a shadow tree, keep the direct anchor/focus path for browsers that expose the text nodes, but fall back to `Selection.getComposedRanges({ shadowRoots })` when those endpoints are retargeted outside the text element. WebKit may report a non-empty selected string while `document.getSelection()` exposes collapsed endpoints at the shadow host.

The `layout` event's `detail` crosses threads through structured clone, so keep it a plain JSON object; never use a `Proxy` or getters. Measure every line eagerly, only when the event is enabled, and before showing `inline-truncation` or mutating text nodes, because the offsets refer to the original text. The measurement blocks the main thread, so keep the per-line wrap lookup a binary search instead of a per-character scan.

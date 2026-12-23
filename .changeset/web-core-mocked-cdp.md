---
"@lynx-js/web-core": minor
---

Add opt-in browser-side mocked Chrome DevTools Protocol support via `@lynx-js/web-core/cdp` with zero bundle overhead when not imported.

- `DOM`: `DOM.enable`, `DOM.disable`, `DOM.getDocument` (`depth`, `pierce`, `slot` distributed nodes, `attributes`), `DOM.getNodeForLocation`, `DOM.getBoxModel` (`content`, `padding`, `border`, `margin` quads in `<lynx-view>` content-viewport-relative coordinates), and `DOM.documentUpdated` on `<lynx-view>` reload with unified monotonic node ID invalidation.
- `CSS`: `CSS.enable`, `CSS.disable`, `CSS.getComputedStyleForNode`, `CSS.getMatchedStylesForNode` (with lazy CSSOM rule materialization and incremental mutation caching), `CSS.createStyleSheet`, `CSS.setStyleSheetText` (reusing `TemplateManager.decodeMarkupStyles` on the decode worker), and `CSS.setStyleTexts` (via `wasmInstance.set_inline_styles_in_str`).
- `Overlay`: `Overlay.enable`, `Overlay.disable`, `Overlay.highlightNode` (SVG box model quads and `showInfo` tooltip anchored to `<lynx-view>`'s content viewport, tracking scroll and layout changes), and `Overlay.hideHighlight`.
- `Page`: `Page.enable`, `Page.disable`, and `Page.captureScreenshot` (`png` / `jpeg` / `webp`, `quality`, `clip`) cropped to `<lynx-view>` via Region Capture (`CropTarget.fromElement` + `track.cropTo`).

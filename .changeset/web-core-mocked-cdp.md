---
"@lynx-js/web-core": minor
---

Add opt-in browser-side mocked Chrome DevTools Protocol support via `@lynx-js/web-core/cdp` with zero bundle overhead when not imported.

- `DOM`: `DOM.enable`, `DOM.disable`, `DOM.getDocument` (`depth`, `pierce`, `slot` distributed nodes, `attributes`), `DOM.getNodeForLocation`, `DOM.getBoxModel` (`content`, `padding`, `border`, `margin` quads), and `DOM.documentUpdated` on `<lynx-view>` reload with stale node ID invalidation.
- `CSS`: `CSS.enable`, `CSS.disable`, `CSS.getComputedStyleForNode`, `CSS.getMatchedStylesForNode`, `CSS.createStyleSheet`, `CSS.setStyleSheetText`, and `CSS.setStyleTexts`, compiling Lynx CSS (`rpx`, `sp`, `display: linear`, tag selectors, `@font-face`) through `@lynx-js/css-serializer` and the client WASM style pipeline.
- `Overlay`: `Overlay.enable`, `Overlay.disable`, `Overlay.highlightNode` (SVG box model quads and `showInfo` tooltip tracking scroll and layout changes), and `Overlay.hideHighlight`.
- `Page`: `Page.enable`, `Page.disable`, and `Page.captureScreenshot` (`png` / `jpeg` / `webp`, `quality`, `clip`) via `navigator.mediaDevices.getDisplayMedia`.

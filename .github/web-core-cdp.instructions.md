---
applyTo: "packages/web-platform/web-core/{ts/cdp/**,package.json,rsbuild.config.ts,tests/cdp*.spec.ts}"
---

Keep `@lynx-js/web-core/cdp` strictly opt-in with zero bundle-size overhead when not imported: never import `ts/cdp/**` from `ts/client/**`, `ts/server/**`, `ts/common/**`, `ts/encode/**`, or `rsbuild.config.ts`, and augment `<lynx-view>` (`LynxViewElement.prototype`) via `customElements` hooks rather than importing `LynxView.ts`.

Write `ts/cdp/**` directly against modern browser DOM APIs (`Chrome >= 92`, `Safari >= 16.4`) without JSDOM fallbacks or SSR feature guards in production code; stub missing APIs in `tests/` instead. For CSS text compilation, reuse `TemplateManager.decodeMarkupStyles` (the `decode.worker` `markupStyles` / `encodeMarkupStyles` pipeline) for `CSS.setStyleSheetText`, `wasmInstance.set_inline_styles_in_str` for `CSS.setStyleTexts` declaration edits, and native browser CSSOM (`CSSStyleSheet.cssRules`) for `CSS.getMatchedStylesForNode` so `@lynx-js/css-serializer` is never loaded on the main thread.

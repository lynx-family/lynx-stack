---
applyTo: "packages/web-platform/web-core/{ts/cdp/**,package.json,rsbuild.config.ts,tests/cdp*.spec.ts}"
---

Keep `@lynx-js/web-core/cdp` strictly opt-in with zero bundle-size overhead when not imported: never import `ts/cdp/**` from `ts/client/**`, `ts/server/**`, `ts/common/**`, `ts/encode/**`, or `rsbuild.config.ts`, and augment `<lynx-view>` (`LynxViewElement.prototype`) via `customElements.get` / `customElements.define` / `customElements.whenDefined` rather than importing runtime code from `ts/client/mainthread/LynxView.ts`.

For CSS text operations in `ts/cdp/**` (`CSS.createStyleSheet`, `CSS.setStyleSheetText`, `CSS.setStyleTexts`, `CSS.getMatchedStylesForNode`), lazily load `@lynx-js/css-serializer` and reuse the client WASM runtime (`ts/client/wasm.ts`: `RawStyleInfo`, `decode_legacy_json_style_sheet`, `set_inline_styles_in_str`) instead of pulling `binary/encode` into browser bundles. Preserve authored Lynx CSS for inspector/replaced stylesheets and edited inline styles, and transform only the newly edited declaration text when patching pre-decoded bundle `<style>` sheets so selectors are never double-scoped and expanded properties like `display: linear` are never clobbered on subsequent edits.

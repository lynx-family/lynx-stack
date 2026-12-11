---
'@lynx-js/web-core': patch
'@lynx-js/web-elements': patch
---

Guard disposed and unready main-thread lifecycle paths (`LynxViewInstance`, `createIFrameRealm`) and read `customElements.get` in `ScrollViewMouseDrag` for legacy browsers where `whenDefined` resolves to `undefined`.

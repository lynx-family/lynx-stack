---
"@lynx-js/web-core": patch
---

Implement `setProperty` on background `createElement()` instances so `lynx.getElementById(id).setProperty(...)` updates inline styles and CSS custom properties on web instead of throwing `TypeError: this._element.setProperty is not a function`.

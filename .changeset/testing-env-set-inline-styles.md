---
"@lynx-js/testing-environment": patch
---

Clear the old inline styles in `__SetInlineStyles` before the new ones are applied, as native Lynx does. An object used to be merged into the old styles, and `null` left them in place.

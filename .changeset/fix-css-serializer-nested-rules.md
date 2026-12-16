---
"@lynx-js/css-serializer": patch
---

Flatten nested CSS rules with fresh list items so a parent rule at the end of a list cannot create a cyclic `css-tree` list while preserving the existing nested-rule order.

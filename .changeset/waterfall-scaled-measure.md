---
'@lynx-js/web-elements': patch
---

Fix overlapping items in a waterfall `x-list` when the list or one of its ancestors is scaled with a CSS `transform` or `zoom`. Items are now stacked by their layout size instead of their on-screen size.

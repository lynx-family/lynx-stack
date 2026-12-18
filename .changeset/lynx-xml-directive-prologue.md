---
'@lynx-js/lynx-xml': patch
---

Preserve leading ECMAScript directive prologues (such as `"use strict";` or `'use strict'` without a semicolon) in `<script thread="main">` when `compileLynxXMLPage` inserts lowered `<page>` creation code.

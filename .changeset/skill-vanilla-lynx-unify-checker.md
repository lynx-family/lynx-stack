---
'@lynx-js/skill-vanilla-lynx': patch
---

Unify `scripts/check-lynxml.mjs` envelope and `<page>` validation onto `@lynx-js/lynx-xml/parser` (`parseLynxXML` and `validateLynxXMLPage`). The bundled static checker now validates both declarative `<page>` and script-only `.lynxml` documents while keeping full JavaScript AST, thread-global, and forbidden PAPI checks with exact source `line:column` diagnostics.

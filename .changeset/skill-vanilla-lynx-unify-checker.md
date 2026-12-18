---
'@lynx-js/skill-vanilla-lynx': patch
---

Unify `scripts/check-lynxml.mjs` envelope and `<page>` validation onto `@lynx-js/lynx-xml/parser` (`parseLynxXML` and `validateLynxXMLPage`). The bundled static checker now validates both declarative `<page>` and script-only `.lynxml` documents, aligns section ordering and optional doctype handling with `@lynx-js/lynx-xml/parser` (while standalone Native documents should still start with `<!doctype lynx>`), keeps Native-compatible checks for whitespace-only `engine-version` and literal closing tags with whitespace (such as `</script >` / `</style >`), and retains JavaScript AST, thread-global, and forbidden PAPI checks with mapped `line:column` diagnostics.

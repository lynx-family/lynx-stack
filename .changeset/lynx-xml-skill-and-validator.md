---
"@lynx-js/lynx-xml": minor
---

Add standalone `<page>` validation, `lynxml check`, and a format-only `lynx-xml` skill:

- Export `validateLynxXMLPage` and `ValidateLynxXMLPageResult` from `@lynx-js/lynx-xml/parser` so callers can validate declarative `<page>` semantics without invoking the transitional JS lowering transform.
- Add the `lynxml check <file|->` CLI command for syntax and `<page>` validation without executing scripts or emitting files.
- Ship a DSL-agnostic `lynx-xml` skill under `skills/lynx-xml/` (exposed via `./skill` and `./skill/references/*.md`), separating the `.lynxml` container format and `<page>` specification from transitional host lowering notes.

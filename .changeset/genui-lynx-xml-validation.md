---
"@lynx-js/genui": patch
---

Validate declarative `<page>` trees in `@lynx-js/genui/lynx-xml` using `validateLynxXMLPage` from `@lynx-js/lynx-xml/parser` instead of the lowering transform, and delegate root attribute checks in `normalizeLynxXmlArtifact` to `parseLynxXML` so valid root `config` JSON attributes are accepted.

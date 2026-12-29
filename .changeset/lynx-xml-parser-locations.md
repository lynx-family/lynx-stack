---
"@lynx-js/lynx-xml": minor
---

Expose UTF-16 `resourceLocations` on `LynxXMLResourceDocument` returned by `parseLynxXMLResources` and structured `offset` on `validateLynxXMLPage` failures so downstream validators and tooling can map script, style, and `<page>` diagnostics without rescanning XML.

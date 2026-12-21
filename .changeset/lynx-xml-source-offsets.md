---
"@lynx-js/lynx-xml": minor
---

Expose UTF-16 source offsets for `<page>` element spans (`openTagEndOffset`, `closeTagStartOffset`, `endOffset`) and the root `<lynx>` opening tag (`rootOpenTagOffset`, `rootOpenTagEndOffset`) from `parseLynxXML` and `parseLynxXMLResources`.

- **Type change (0.x breaking for manual TypeScript constructors)**: Callers reading objects returned by `parseLynxXML` or `parseLynxXMLResources` require no changes. Callers that manually construct `LynxXMLElementNode` objects (e.g. for `validateLynxXMLPage` / `lowerLynxXMLPage`) must now include `openTagEndOffset` and `endOffset`, and manual `LynxXMLParseSuccess` / `LynxXMLResourceDocument` constructors must include `rootOpenTagOffset` and `rootOpenTagEndOffset`.

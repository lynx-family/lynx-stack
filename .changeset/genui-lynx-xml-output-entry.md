---
"@lynx-js/genui": minor
---

Add a lightweight `@lynx-js/genui/lynx-xml/output` entry point exporting `extractLynxXmlArtifact`, `normalizeLynxXmlArtifact` (now validating declarative `<page>` semantics via `validateLynxXMLPage`), and `toNativeLynxXmlArtifact` without bundling assembly or prompt dependencies, and add `outputInstruction` to `buildLynxXmlSystemPrompt`.

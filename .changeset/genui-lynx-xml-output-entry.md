---
"@lynx-js/genui": minor
---

Add a lightweight `@lynx-js/genui/lynx-xml/output` entry point exporting `extractLynxXmlArtifact`, `normalizeLynxXmlArtifact` (now validating declarative `<page>` semantics via `validateLynxXMLPage`), and `toNativeLynxXmlArtifact` without bundling assembly or prompt dependencies, externalize `@lynx-js/lynx-xml` as a declared dependency of `@lynx-js/genui` instead of inlining it, and add `outputInstruction` to `buildLynxXmlSystemPrompt`.

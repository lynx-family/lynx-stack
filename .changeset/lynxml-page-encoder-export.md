---
"@lynx-js/lynx-xml": minor
"@lynx-js/web-core": minor
---

Use `lynxml build --target lynx card.page.lynxml` to generate a standalone `card.lynxml`. The new `@lynx-js/lynx-xml/transform` entry point exports `compileLynxXMLPage` for complete documents and `lowerLynxXMLPage` for parsed page trees. Web Core reuses the shared transform and exposes its Web-specific version of `lowerLynxXMLPage` through `@lynx-js/web-core/encode`.

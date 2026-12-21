---
applyTo: "{packages/lynx-xml/**,packages/web-platform/web-core/{ts/encode/xmlToTasmJSON.ts,ts/encode/lowerLynxXMLPage.ts,tests/xml-to-web-bundle.spec.ts,tests/template-manager.spec.ts}}"
---

Publish `packages/lynx-xml` as `@lynx-js/lynx-xml`. Keep the parser and its grammar tests in the `parser/` directory and import it through `@lynx-js/lynx-xml/parser` in Web Core. Keep the single-file Lynx XML boundary on the current Vanilla Lynx syntax: lowercase `<!doctype lynx>` when a doctype is present, a `<lynx engine-version="...">` root, optional raw `<style>` content, an optional `<page>` declarative element tree, an optional `<script thread="main">` (required when `<page>` is absent), and an optional `<script thread="background">`. Do not accept the legacy `version`, `main-thread`, `background`, XML declaration, uppercase doctype, or CDATA spellings. Keep parser tests and markup fixtures on the current syntax and add explicit rejection coverage before changing this boundary.

Keep reusable transforms in `packages/lynx-xml/transform` and expose them through `@lynx-js/lynx-xml/transform`. Use `lowerLynxXMLPage` for a parsed page tree and `compileLynxXMLPage` for a standalone document. Keep file I/O in the `lynxml` command and Web-specific attribute checks and chunk loading in Web Core.

When `<page>` is present in Web Core, lower it into `lepusCode.root` wrapped in a `{ once: true, capture: true }` `__RenderPage` listener on `lynx.getEngine()`. When `<script thread="main">` is also present, keep it verbatim in the sibling `lepusCode['main-thread']` chunk (no extra IIFE wrapper) and load it synchronously at the end of `root` via `__LoadLepusChunk("main-thread")`.

When encoding a Lynx XML card for Web, always register the fixed `/app-service.js` manifest entry expected by Lynx Core. Preserve an explicit background script verbatim; when the optional background block is absent, synthesize an empty chunk instead of omitting the entry and allowing a network fallback.

Parse the optional root `config` attribute as a JSON object in the shared LynXML parser. Merge its keys over the markup defaults in Web Core so the existing `pageConfig` encoder handles their wire representation.

Use `parseLynxXMLResources` for Web Core markup and keep the single-section `parseLynxXML` contract for existing consumers. Preserve the original bundle layout for single inline sections. For repeated scripts or external sources, resolve URLs only against an explicit preceding `<base href="..."/>` and preserve declaration order in the bundle. Fetch resources per view, including when the containing bundle is cached. Keep the CSS encoder behind the decode worker's lazy import and parse each stylesheet independently before combining rules in declaration order.

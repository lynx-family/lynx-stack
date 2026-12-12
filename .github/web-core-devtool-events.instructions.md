---
applyTo: "packages/web-platform/web-core/ts/client/{background,mainthread}/**,packages/web-platform/web-core/ts/client/endpoints.ts"
---

Keep the Web devtool event bridge per `LynxViewInstance` by routing it through that instance's `BackgroundThread` RPC. Preserve the native context-proxy shape on BTS: `lynx.getDevtool().dispatchEvent({ type, data })` emits a `devtoolMessage` `CustomEvent` whose `detail` is the full `{ type, data }` object, while `lynxView.sendDevtoolEvent(type, data)` reaches listeners registered with `lynx.getDevtool().addEventListener(type, listener)`.

CSS hot updates must use the decoded configuration installed in the current view, not a URL-only lookup in TemplateManager: different views or loading modes can decode the same URL differently. Use the same CSS scope decision as the initial decode; QueryComponent lazy styles retain their URL scope, while FetchBundle lazy and external styles remain unscoped.

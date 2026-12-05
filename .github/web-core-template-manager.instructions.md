---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/TemplateManager.ts,decodeWorker/**},packages/web-platform/web-core/tests/template-manager.spec.ts"
---

Cache `TemplateManager.fetchBundle` by URL, all four CSS transform flags, and explicit lazy/external mode. Within each variant, reuse the first load and its page overrides, including while pending. Cache hits must not refetch or dispose published stylesheets and script Blob URLs; failed loads must dispose unpublished partial resources.

Keep binary and JSON MTS wrappers consistent. Their chunk-local `window` must remain mutable for Web-gated compatibility shims without exposing the iframe's window by default.

---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/TemplateManager.ts,decodeWorker/**},packages/web-platform/web-core/tests/template-manager.spec.ts"
---

Cache `TemplateManager.fetchBundle` by bundle URL, all four CSS transform flags, and the explicit lazy/external decode mode. Those dimensions change executable wrappers or decoded styles and must remain independent. Within a decoding variant, reuse the first load, including while it is pending, and ignore later page override config instead of comparing or applying it. Do not refetch, replace the cached bundle, free its stylesheet, or revoke its published Lepus/background Blob URLs. Continue disposing unpublished partial resources after a load error.

Keep the binary and JSON MTS code wrappers consistent. Their chunk-local `window` binding must remain mutable so explicitly Web-gated compatibility shims can replace it without exposing the iframe's browser window by default.

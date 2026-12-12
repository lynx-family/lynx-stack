---
applyTo: "packages/web-platform/web-core/ts/client/{mainthread/TemplateManager.ts,background/background-apis/createTimingSystem.ts},packages/web-platform/web-core/tests/{template-manager,timing-system}.spec.ts,packages/web-platform/web-core-e2e/tests/fetch-event.spec.ts"
---

Streamed cards may render before their response ends. Keep `decode_end` at successful decode completion; do not move it to script startup. Snapshot first-paint timings when the page mounts and defer the single public setup report until decoding finishes. Deliver intervening updates afterward in order, without blocking rendering or duplicating setup events. Cached card replay must pair decode markers before scripts start, and lazy or external bundles must not complete host setup timing. Test the public event with an explicitly held-open response, including a timestamp captured before closing it, so a late private mutation or an early replacement timestamp cannot pass.

---
applyTo: "packages/web-platform/web-core/ts/{client,server}/**,packages/web-platform/web-core/tests/*context*.spec.ts"
---

Keep each card's same-thread context separate from its RPC context, including when cards share a worker. Background `getJSContext()` and main-thread `getCoreContext()` dispatch locally and synchronously. Cross-thread sends arrive only on the receiving thread's proxy for the sender, not on its local context.

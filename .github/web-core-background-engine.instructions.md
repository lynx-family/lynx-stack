---
applyTo: "packages/web-platform/web-core/ts/client/background/**,packages/web-platform/web-core/tests/register-dispose-handler.spec.ts"
---

Give each card separate, listener-only Engine and Native sources on each thread. Route render and data updates through Engine and `__DestroyLifetime` through Native. Never forward destruction through the cross-thread messaging channel. Deliver teardown before disposing either source, the background framework lifetime hook, or the element tree. Preserve the legacy render callbacks and test isolation between sources and cards sharing a worker.

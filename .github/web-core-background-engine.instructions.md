---
applyTo: "packages/web-platform/web-core/ts/client/background/**,packages/web-platform/web-core/tests/register-dispose-handler.spec.ts"
---

Create one engine context per background card in `createBackgroundLynx`; lynx-core forwards its `getEngine` method to the script-facing `lynx`. Pass that same context to `registerDisposeHandler`. Dispatch `__DestroyLifetime` synchronously with undefined data before the framework lifetime hook and `destroyCard`, then dispose the context. Keep the existing lifetime hook for ReactLynx compatibility, and verify that throwing listeners cannot prevent teardown or notify another card in a shared worker.

---
applyTo: "packages/web-platform/web-core/ts/client/mainthread/{LynxViewInstance,Background}.ts,packages/web-platform/web-core/tests/background-startup.spec.ts"
---

Register background scripts for every bundle, but start the background runtime only after the entry card's `updateBTSChunk` RPC resolves. Check both URL and decode mode: lazy and external variants may share the entry URL or arrive first. Cover pending and failed entry registration.

Only the entry card may automatically execute a main-thread `root` section. External sections named `root` remain available through `lynx.loadScript` without starting the host lifecycle.

Pass the decoded template and external-bundle flag to registration handlers and their tests. A URL-only lookup loses the mode of the supplied bundle.

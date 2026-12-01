---
applyTo: "packages/web-platform/web-core/ts/client/mainthread/{LynxViewInstance,Background}.ts,packages/web-platform/web-core/tests/background-startup.spec.ts"
---

Register background scripts for every bundle, but start the background runtime only after the entry bundle's `updateBTSChunk` RPC resolves. External and lazy manifests may arrive before the entry manifest; allowing them to start the runtime causes embedded entry modules to be requested from the network before registration. Keep regression coverage for non-entry bundles arriving first, pending entry registration, and failed entry registration.

Pass the decoded template and external-bundle flag explicitly when testing `onBTSScriptsLoaded`, as TemplateManager does in production. Do not mock a URL-only bundle lookup: the same URL can be decoded in different modes, and registration must use the supplied bundle and forward its external mode to the Worker.

Only the entry card may automatically execute a main-thread `root` section and start its page lifecycle. External sections have user-defined names, so a section named `root` must remain available for explicit `lynx.loadScript` without starting the host, including when an external decoding mode uses the entry URL.

Background registration also checks the decode mode before starting the entry runtime. A lazy or external variant can use the entry card's logical URL; register its scripts without treating that URL match as permission to start `app-service.js`.

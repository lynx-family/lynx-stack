---
applyTo: "packages/web-platform/web-core/ts/client/mainthread/{Background,pageWorkerGroup}.ts,packages/web-platform/web-core/ts/client/background/{index.ts,background-apis/createAnimationFrame.ts},packages/web-platform/web-core/tests/page-worker-group.spec.ts,packages/web-platform/web-core-e2e/tests/lynx-group-scope.spec.ts"
---

Keep the literal `new Worker(new URL(...))` in `createWebWorker`. rspack, webpack and Vite only emit a worker chunk for this form. For `new otherWindow.Worker(new URL(...))` they emit the unbundled worker source as an asset, without a build error. To create the worker in another realm or as a `SharedWorker`, reuse the arguments from `captureWorkerArguments`.

Do not use access to `window.top` to decide whether the page can own a worker. A frame below a cross-origin frame, or a `credentialless` frame, can reach a same-origin `window.top` but uses another storage partition. A worker of the page cannot read its `blob:` scripts, so its cards fail to load. Check every frame up to the page.

A dedicated worker stops with the document that created it, so without a same-origin page that can own it, use a `SharedWorker`. Keep its name random and look it up in the other frames of the page, because any same-origin tab in the same storage partition can join a shared worker by its name. Frames inside a shadow root are missing from `window.frames`, so fall back with a warning instead of silently not sharing.

Check for `requestAnimationFrame` in the worker itself. When it is unavailable, pair `setTimeout` with `clearTimeout` and sample the worker's `performance.now()` when the callback runs.

Removing or navigating a frame does not run `disconnectedCallback`, so a worker that outlives the frame needs the synchronous cleanup in the `pagehide` listener. Skip it when `event.persisted` is true. Anything the worker stores for each card, such as `napiLoaderOnRT<id>`, must be removed when the card is disposed.

Playwright disables `ThirdPartyStoragePartitioning` in Chromium, but browsers enable it. Also run changes to this code with the feature enabled, or failures that only happen across partitions stay hidden. Serve the pages that embed frames from the dev server: Chromium's Local Network Access checks block localhost frames inside documents from `route.fulfill` and top-level `data:` URLs. `page.workers()` does not include shared workers, so check what the cards do instead.

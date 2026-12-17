---
applyTo: "packages/web-platform/web-core/{ts/client/mainthread/TemplateManager.ts,tests/template-manager.spec.ts}"
---

TemplateManager owns shared decoded resources keyed by URL, decode mode, and CSS transforms. Each requesting view owns installation of that resource into its runtime. A view's initialization, configuration, styles, or scripts may fail or remain pending without invalidating the decoded resource or blocking other views. The first caller still waits for both decoding and its own installation; its installation errors reject that caller promptly. Concurrent callers keep waiting for shared EOF before their own installation.

Keep the first view's streaming installation separate from the shared decode queue so it can render before EOF. Capture decode timing timestamps from resource progress, preserve mark order for a view that initializes late, and flush decode_end at actual EOF independently of pending script registration. Do not redefine the public timing contract to mean first render or script readiness.

Only fetch, transfer, or decode failures invalidate the shared resource. They must revoke its script Blob URLs, dispose queued or stale sections, reject all resource waiters, and allow a new decode attempt. Tests for a view installation failure must instead verify the failed caller's error, healthy concurrent installation, retained Blob URLs, and retry without another fetch. Keep malformed-stream and stale decode-key cleanup tests alongside those isolation tests.

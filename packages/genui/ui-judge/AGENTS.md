# GenUI UI Judge

Keep UI Judge a Rust library for screenshots and deterministic image comparison.
Gate the HTTP adapter and `ui-judge-server` binary behind the `server` feature.
Do not add an npm or TypeScript facade.

Preserve the public exports in [src/lib.rs](src/lib.rs). Use the existing
headless runner unchanged and reject bare paths before runtime initialization.

## Server

- Honor `LYNX_USE_HOST` when set. Otherwise bind both IPv4 and IPv6 unspecified
  addresses. Drain accepted work on SIGINT or SIGTERM.
- Keep native Lynx capture on its dedicated current-thread worker with a bounded
  queue. Compare images concurrently on the bounded Rayon pool to avoid
  blocking Tokio workers.
- Accept only capture inputs on screenshot routes. Upload raw BMPs to TOS
  using GenUI Server's `TOS_*` settings and the optional
  `TOS_SCREENSHOT_STORAGE_PREFIX`. Return `{"url": ...}` for consumers to fetch.
  See [screenshot storage](README.md#screenshot-storage) for the upload contract.
- GenUI Server converts BMPs to PNG for scoring and owns model selection,
  evaluation and interaction planning. Keep model clients and model configuration
  out of UI Judge.

## Tests

Keep Rust tests deterministic and model-free. Keep `headless_e2e` running on
Linux and macOS against the real React fixture without credentials. Do not add
browsers, emulators, devices or PR comment jobs. Test evaluation and cancellation
in GenUI Server with deterministic model mocks.

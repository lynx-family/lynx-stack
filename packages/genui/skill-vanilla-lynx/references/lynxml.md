# Delivering Vanilla Lynx as `.lynxml`

Use this reference when authoring or reviewing interactive `.lynxml` pages. Full
container syntax, `<page>` rules, and `lynxml build` target options belong to
`lynx-xml` (`@lynx-js/lynx-xml/skill`); full `LynxRuntime` APIs belong to
`lynx-runtime` (`@lynx-js/lynx-runtime/skill`).

## Standard Page Structure

Order top-level sections as `<style>`, `<page>`, `<script thread="main">`, and
optional `<script thread="background">` directly inside `<lynx>`:

1. **`<style>`**: Place first so engines dispatch CSS parsing in parallel.
2. **`<page>`**: Declare the initial static UI tree with unique `id` attributes
   only on elements that scripts need to query.
3. **`<script thread="main">`**: Load the version-pinned
   `@lynx-js/lynx-runtime` MTS IIFE script first, followed by the main-thread
   script that registers `LynxRuntime.onRenderPage(...)`, reads
   `const page = __GetPageElement()`, queries and caches dynamic nodes once with
   `__QuerySelector(page, "#id", {})`, binds Element PAPI events, and cleans up
   in `LynxRuntime.onDestroy(...)`.
4. **`<script thread="background">`** (optional): Add only when the page needs
   heavier computation, async requests, timers, native calls, or external
   bundles. Load the version-pinned BTS IIFE script first, then call
   `const page = LynxRuntime.bindPage()` in the background script and exchange
   serializable messages with MTS via `sendMessage` / `onMessage`.

```xml
<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"></script>
<script thread="main">
  // Main-thread LynxRuntime + Element PAPI logic.
</script>
<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"></script>
<script thread="background">
  const page = LynxRuntime.bindPage();
  // Background-thread business logic.
</script>
```

Keep CSS and JavaScript raw (no CDATA or XML escaping), close tags without
internal whitespace (`</style>`, `</script>`, `</lynx>`), never embed a literal
closing tag inside its matching block, and keep `.lynxml` lean without large
inlined Base64 assets.

`engine-version` on `<lynx>` declares the target Lynx SDK version (default
`"4.2"` for declarative `<page>` + Fiber PAPI), while `@lynx-js/lynx-runtime`
uses its own independent pinned npm version (for example `0.0.5`, never
`@latest`) so the IIFE runtime contract remains deterministic.

For target hosts with narrower capabilities, keep the declarative `.lynxml` as
the source of truth and compile the deliverable (see `lynx-xml`
`references/build.md`):

- Hosts that support shared-scope synchronous resources and `<page>` can consume
  the source directly.
- Hosts without native `<page>` support need `lynxml build --target lynx` to
  lower `<page>`.
- Hosts without external `<script src>` or cross-script shared lexical scope
  also require inlining `@lynx-js/lynx-runtime/iife/{mts,bts}` before merging
  same-thread scripts (`--merge-resources`).

## Dual-Thread Guidelines

- Because MTS and BTS can start in either order and `sendMessage` has no startup
  buffer, pair a `probe` / `ready` handshake with a monotonic `revision` counter
  when initial or updated state must reach BTS (see
  `assets/examples/ping-pong.lynxml` and `@lynx-js/lynx-runtime/skill`).
- Increment `revision` on `onReload` and guard async callbacks with
  `isDestroyed()` so stale responses cannot overwrite reloaded state or fire
  after teardown.
- Keep all Element PAPI calls and flushes on the main thread; background code
  only returns JSON-serializable patches.

## Pre-delivery Validation

Run the bundled static checker (`SKILL_DIR` is the directory containing
`SKILL.md`) on authoring-time `.lynxml` source files (before inlining external
`@lynx-js/lynx-runtime` scripts via `--merge-resources`) before delivery:

```bash
# Validate a file on disk:
node "$SKILL_DIR/scripts/check-lynxml.mjs" path/to/page.lynxml

# Validate inline XML via stdin:
node "$SKILL_DIR/scripts/check-lynxml.mjs" - <<'EOF'
<!doctype lynx>
...
EOF
```

Add `--json` for structured `{ ok, files, warnings? }` output. Exit `0` means
checks ran without errors; exit `1` reports
`<target>:<line>:<column> error [<code>[/<thread>]] <message>`
(`envelope-error`, `syntax-error`, `unsupported-syntax`, `forbidden-api`,
`wrong-thread-global`, `undeclared-global`, `type-error`).

- Validation runs in two layers: Layer A (always active: envelope, `<page>`,
  closing-tag traps, Classic Script syntax, BTS wrapper boundaries, `@ts-*`
  suppression ban) and Layer B (type-driven Element PAPI, `lynx`, `LynxRuntime`,
  and thread-global checks powered by TypeScript 5.x/6.x `createProgram`).
- `typescript` is resolved dynamically from `LYNX_CHECK_TYPESCRIPT_PATH`, the
  current workspace, or package ancestors. If a compatible TypeScript 5.x/6.x
  installation is unavailable, the checker emits a `WARN` message (and
  `warnings` in `--json`) and falls back to Layer A without failing exit `0`.
  Automated callers that require Layer B should assert `warnings` is absent.
- For format-only validation, run `npx @lynx-js/lynx-xml check <file|->`.

- When authoring or modifying a document, fix reported issues and re-run until
  exit `0`.
- When performing a read-only review, report each emitted issue without editing
  source files.
- Always verify manual items outside static analysis: listener cleanup in
  `onDestroy`, flush routing (`options` preserved on host updates, no sync flush
  or structural mutation in scroll/animation callbacks), and no literal closing
  sequence inside source blocks.

## Examples

Adapt the smallest matching example directly under `assets/examples/`:

| Scenario                                                     | Example                                  |
| ------------------------------------------------------------ | ---------------------------------------- |
| Main-thread `<page>` + `LynxRuntime` counter                 | `assets/examples/counter.lynxml`         |
| Dual-thread `<page>` + `LynxRuntime` handshake & async patch | `assets/examples/ping-pong.lynxml`       |
| Background external-bundle loading with `LynxRuntime`        | `assets/examples/external-bundle.lynxml` |

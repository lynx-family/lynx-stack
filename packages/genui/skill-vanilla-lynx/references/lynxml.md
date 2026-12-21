# Delivering Vanilla Lynx as `.lynxml`

Use this reference when delivering Vanilla Lynx application code as a single
`.lynxml` file. The `.lynxml` container format itself (`<!doctype lynx>`,
`<lynx engine-version="..." config='...'>`, `<page>`, `<style>`, `<script>`,
and host compatibility) is owned by the `lynx-xml` skill
(`@lynx-js/lynx-xml/skill`); read it when available for full format rules.

## Two Ways to Wire Vanilla Lynx into `.lynxml`

Prefer ordering top-level sections as `<style>`, optional `<page>`,
`<script thread="main">`, and optional `<script thread="background">` directly
inside `<lynx>`. Placing `<style>` first lets engines dispatch CSS parsing in
parallel as soon as the stylesheet block is read while continuing to parse the
rest of the document.

1. **With a declarative `<page>` initial tree** (when `<page>` is used):
   - Place optional `<style>` first, then the static initial tree in `<page>`
     directly inside `<lynx>`.
   - In `<script thread="main">`, read the existing page inside the first
     render callback with `const page = __GetPageElement()`, locate dynamic
     nodes with `__QuerySelector(page, "#id", {})`, bind events, and mutate
     nodes with Element PAPI (see [`element-papi.md`](element-papi.md) and
     [`element-events.md`](element-events.md)). Do not call `__CreatePage` or
     recreate the initial `<page>` tree.
   - For hosts that do not yet natively support `<page>`, keep the declarative
     document as the source of truth and save a separate disposable lowered
     copy following the `lynx-xml` skill's `references/compatibility.md` before
     serving it to that host.
2. **Script-only `.lynxml` (no `<page>`)**:
   - Place optional `<style>`, required `<script thread="main">`, and optional
     `<script thread="background">` directly inside `<lynx engine-version="...">`.
   - Create the page root with `__CreatePage("0", 0)` and build the Element PAPI
     tree in `<script thread="main">` (see [`main-thread.md`](main-thread.md)).

In both modes, keep CSS and JavaScript raw (no CDATA or XML escaping), close all
blocks without internal whitespace (`</style>`, `</script>`, `</lynx>`), never
include a literal closing tag inside its matching block, and keep `.lynxml`
lean without large inlined Base64 assets.

## Assemble the Artifact

1. Read [`element-papi.md`](element-papi.md) and [`main-thread.md`](main-thread.md)
   for main-thread Element PAPI and lifecycle source, then place it in
   `<script thread="main">`.
2. Read [`style.md`](style.md) when styles are needed, then place the CSS in
   `<style>`.
3. Read [`event.md`](event.md) when wiring Engine/Native lifecycle channels,
   cross-thread communication, or synthetic/propagation Event PAPIs, and
   [`background.md`](background.md) when heavier work belongs in
   `<script thread="background">`.
4. Read [`external-build.md`](external-build.md) and
   [`external-runtime.md`](external-runtime.md) only when loading a separately
   built background bundle.
5. Validate before delivering. Do not introduce an app build step merely to
   assemble the source blocks.

## Pre-delivery Validation

Run the bundled static checker (`SKILL_DIR` is the directory containing
`SKILL.md`) on both declarative `<page>` and script-only `.lynxml` documents to
validate the document envelope, static `<page>` semantics, JS syntax, forbidden
PAPI APIs, and thread globals:

```bash
# Validate a file on disk:
node "$SKILL_DIR/scripts/check-lynxml.mjs" path/to/artifact.lynxml

# Validate inline XML via stdin:
node "$SKILL_DIR/scripts/check-lynxml.mjs" - <<'EOF'
<!doctype lynx>
...
EOF
```

Add `--json` for structured `{ ok, files }` output. Exit `0` means static
validation passed; exit `1` reports `<target>:<line>:<column> error [<code>[/<thread>]] <message>`
(`envelope-error`, `syntax-error`, `unsupported-syntax`, `forbidden-api`,
`wrong-thread-global`, `undeclared-global`). For format-only validation without
Vanilla JS/PAPI or extra Vanilla delivery checks (non-empty `<script thread="main">`
when `<page>` is omitted, whitespace-only `engine-version`, and literal closing
tags containing whitespace such as `</script >` or `</style >`),
`npx @lynx-js/lynx-xml check <file|->` validates the shared container and
`<page>` rules. Both checkers follow `@lynx-js/lynx-xml/parser` in allowing
arbitrary section order and omitted doctypes, though placing `<style>` first is
recommended for parallel CSS parsing and standalone documents delivered to
Native hosts should still start with `<!doctype lynx>`.

- When authoring or modifying a document, fix reported issues and re-run the
  check until it exits `0`.
- When performing a read-only review, do not modify source files; report each
  emitted issue in your findings.
- Always perform the [Manual Checks](#manual-checks) below after static checks
  pass (and state reduced coverage if `node` or CLI validation is unavailable),
  because dynamic handler wiring, listener pairing, and runtime flushes are
  outside static validation.

## Manual Checks

- The document closes every source block and ends with `</lynx>`.
- Each script is syntactically complete and references only globals supported on
  its thread.
- Every lifecycle and node-event handler referenced by name is declared on the
  expected thread.
- Later UI mutation paths reuse existing nodes for incremental updates, flush
  once after their final mutation, and defer tree-membership changes and flushes
  out of synchronous scroll, animation, or transition callbacks.
- No source block contains the literal closing sequence for its own tag.

## Examples

Read only the smallest matching complete script-only artifact and adapt it;
never return only its path:

| Scenario                                    | Example                                  |
| ------------------------------------------- | ---------------------------------------- |
| Main-thread rendering and a local UI update | `assets/examples/counter.lynxml`         |
| Main/background cross-thread communication  | `assets/examples/ping-pong.lynxml`       |
| Background external-bundle loading          | `assets/examples/external-bundle.lynxml` |

Do not combine the examples by default. Canvas and WebGL examples are
intentionally outside this public skill.

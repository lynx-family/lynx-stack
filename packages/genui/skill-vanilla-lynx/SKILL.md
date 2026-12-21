---
name: vanilla-lynx
description: |
  Authors, reviews, or explains Vanilla Lynx application code using Element PAPI and Lynx host APIs, whether delivered as a `.lynxml` artifact or an Rspeedy project, including dual-thread logic, styling, and external bundles. Excludes ReactLynx, Canvas/WebGL, standalone `.lynxml` format-only questions (use `lynx-xml`), standalone API/CSS lookups, device-side runtime debugging, and bundle analysis.
---

# Author Vanilla Lynx with Element PAPI

Use this skill to author Vanilla Lynx applications directly with Element PAPI
and Lynx Runtime APIs, without ReactLynx or JSX. Treat build-free `.lynxml` and
Rspeedy as peer delivery targets; `.lynxml` container syntax itself is owned by
the `lynx-xml` skill (`@lynx-js/lynx-xml/skill`).

## Choose the Output Format

- Choose `.lynxml` when the user asks for a single file, build-free or directly
  loadable output, or explicitly says not to add a build step.
- Choose Rspeedy when the user asks for Rspeedy, a project scaffold or build
  configuration, or an app bundle produced by a build.
- Generic words such as app, page, card, or project do not select a format by
  themselves. If a complete authoring request lacks a distinguishing delivery or
  build requirement, or gives conflicting format signals, ask one concise
  clarification before generating the deliverable. Do not generate both complete
  formats unless the user requests both.
- For a focused source-level question or snippet request, answer the requested
  scope without forcing an output-format decision.

## Core Rules

- Follow the main-thread JS environment and Element PAPI surface in
  `references/element-papi.md` (note that `Intl` is not built in, and browser or
  Node globals are unavailable). On the background thread, read system metadata
  from global `SystemInfo` (or `globalThis.SystemInfo`); on the main thread,
  read `lynx.SystemInfo`.
- For a complete authoring request, deliver the adapted artifact's full contents
  or write the requested file; never answer only with an example asset/reference
  path or instructions to read it. When delivering `.lynxml`, read
  `references/lynxml.md` (and `lynx-xml` skill when available).
- Keep Element PAPI tree creation, mutation, lifecycle rendering, and UI updates
  in the main-thread source (`<script thread="main">` for `.lynxml` or
  `main-thread.ts` for Rspeedy). Never call Element PAPI APIs or
  `__FlushElementTree()` from the background-thread source; it only sends
  serializable patches for the main thread to apply and flush.
- Rely on the SDK flush for initial render. For later UI updates, retain
  existing nodes and patch changed text, classes, styles, or attributes in place
  instead of clearing and rebuilding containers on incremental state changes,
  then flush once after the batch.
- Never insert, remove, or replace nodes (`__AppendElement`, `__RemoveElement`,
  `__ReplaceElements`) or call `__FlushElementTree()` synchronously inside
  main-thread scroll, animation, transition, or continuous gesture callbacks:
  keep show/hide UI mounted and toggle classes/`opacity`, coalesce optionless UI
  flushes into the next frame via `requestNextFlush()` (with
  `@lynx-js/lynx-runtime`) or a single-slot `requestAnimationFrame` helper, and
  defer unavoidable structural swaps or animation restarts (mutation + flush)
  into `requestAnimationFrame` with teardown cancellation.
- Keep `.lynxml` source lean (do not inline large Base64 fonts or images),
  create modals or off-screen subtrees lazily on demand, and defer
  non-first-screen background work or external bundle loading until after first
  paint or user interaction.
- Add background-thread source only for heavier business logic, async work,
  timers, native calls, or data processing. Bind background `__DestroyLifetime`
  only when that source owns listeners, timers, pending async work, retained
  state, or other resources that need cleanup. Keep cross-thread payloads
  serializable.
- Subscribe to rendering events (`__RenderPage`, `__UpdatePage`,
  `__UpdateGlobalProps`) on `lynx.getEngine()` and page destruction
  (`__DestroyLifetime`) on `lynx.getNative()` unless the page uses
  `@lynx-js/lynx-runtime`. Register initial lifecycle listeners synchronously,
  retain handler references, and remove listeners from their original context
  during Native teardown. Unused update handlers may be no-ops to prevent Native
  host fallback calls.
- Keep external bundle building and loading separate and background-only.
  External modules must be plain TypeScript or JavaScript; never use ReactLynx,
  JSX, or ReactLynx transforms in them. Match the rslib entry key to the first
  `loadScript` argument.

## Reference Routing

Read only the reference files needed for the current task. Preserve their
explicit constraints rather than replacing them with generic guidance.

| Task                                                                        | Read                             |
| --------------------------------------------------------------------------- | -------------------------------- |
| Main-thread runtime globals, Element PAPI APIs, text and image updates      | `references/element-papi.md`     |
| Element listener contracts, options, and host callback reentrancy           | `references/element-events.md`   |
| Manual `__CreatePage` tree building, lifecycle hooks, and updates           | `references/main-thread.md`      |
| Contexts, Engine/Native events, cross-thread bridges, and propagation PAPIs | `references/event.md`            |
| Heavier business logic in the background script                             | `references/background.md`       |
| Lynx CSS allowlist, layout rules, responsive sizing, and images             | `references/style.md`            |
| Deliver Vanilla Lynx as a `.lynxml` document (with or without `<page>`)     | `references/lynxml.md`           |
| Author or review a complete Rspeedy project or build workflow               | `references/rspeedy-project.md`  |
| Build background-thread code into an external bundle with rslib             | `references/external-build.md`   |
| Load or call a background-thread external bundle at runtime                 | `references/external-runtime.md` |

For standalone `.lynxml` format, `<page>` syntax, or compatibility rules, pair
with the `lynx-xml` skill (`@lynx-js/lynx-xml/skill`). For standalone CSS
property compatibility lookups, prefer the companion `lynx-api-docs` and
`lynx-check-css-support` skills when available.

## Runtime Validation

Prepare a reachable artifact URL before handing off device validation to
`lynx-devtool`:

- For a build-free `.lynxml` supported natively by the target host, do not run a
  build step. Run `npx http-server .` from the directory containing the
  unchanged artifact, keep the server running while Lynx Host opens its URL,
  then stop it. When delivering a declarative `<page>` document to a script-only
  host that does not yet support `<page>` natively, keep the declarative file as
  source, save a disposable lowered file following the `lynx-xml` skill's
  `references/compatibility.md`, and pass that lowered file's URL to
  `lynx-devtool`.
- For an Rspeedy project, use its configured development server (`rspeedy dev`)
  or build-and-serve workflow rather than a generic static server. Take the
  actual bundle URL from its output or checked-in configuration instead of
  guessing host, port, entry, output directory, or bundle path; keep the service
  running during validation, then stop it.

For device-side client discovery, opening the reachable URL, runtime inspection,
console logs, screenshots, and interactions, use the `lynx-devtool` skill. Do
not duplicate device-debugging workflow here or present `agent-lynx` as an
artifact builder or server.

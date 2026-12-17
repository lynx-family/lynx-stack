---
name: vanilla-lynx
description: |
  Authors, reviews, or explains Vanilla Lynx source that directly uses Element PAPI when delivered as a build-free `.lynxml` artifact or an Rspeedy project, including related build and serving workflows. Excludes ReactLynx, Canvas/WebGL, standalone API/CSS lookups, device-side runtime debugging, and bundle analysis.
---

# Author Vanilla Lynx with Element PAPI

Use this skill to author Vanilla Lynx directly with Element PAPI and Lynx Runtime APIs, without ReactLynx or JSX. Treat build-free `.lynxml` and Rspeedy as peer output formats.

## Choose the Output Format

- Choose `.lynxml` when the user asks for a single file, build-free or directly loadable output, or explicitly says not to add a build step.
- Choose Rspeedy when the user asks for Rspeedy, a project scaffold or build configuration, or an app bundle produced by a build.
- Generic words such as app, page, card, or project do not select a format by themselves. If a complete authoring request lacks a distinguishing delivery or build requirement, or gives conflicting format signals, ask one concise clarification before generating the deliverable. Do not generate both complete formats unless the user requests both.
- For a focused source-level question or snippet request, answer the requested scope without forcing an output-format decision.

## Core Rules

- Rely only on Lynx-supported ECMAScript built-ins (note that `Intl` is not built in), Element PAPI, and Lynx runtime globals documented by this skill (`lynx`, `console`, timers, `requestAnimationFrame`/`cancelAnimationFrame`, and background-only `SystemInfo`/`NativeModules`/`fetch`). Do not use ReactLynx, JSX, virtual DOM, or undeclared browser/Node globals such as `window`, `document`, `navigator`, `localStorage`, or `performance` (use either `Date.now()` or the `requestAnimationFrame` callback timestamp consistently without mixing the two; `lynx.performance` is for trace/timing observation and has no `.now()`).
- In Vanilla Lynx Fiber source, read system metadata from global `SystemInfo` (or `globalThis.SystemInfo`) on the background thread and `lynx.SystemInfo` on the main thread. Fields are read-only; check target types or API docs. See [runtime sources and framework aliases](references/main-thread.md#system-metadata) when checking availability.

## Authoring Guidelines

- For a complete authoring request, deliver the adapted artifact's full contents or write the requested file; never answer only with an example asset/reference path or instructions to read it. When authoring a build-free `.lynxml`, read `references/lynxml.md` and adapt the smallest matching template under `assets/examples/` (for example, `assets/examples/counter.lynxml` for a counter).
- Keep Element PAPI tree creation, mutation, lifecycle rendering, and UI updates in the main-thread source: `<script thread="main">` for `.lynxml` or `main-thread.ts` for Rspeedy. Never call Element PAPI APIs or `__FlushElementTree()` from the background-thread source; it only sends serializable patches for the main thread to apply and flush.
- Rely on the SDK flush for initial render. For later UI updates, retain existing nodes and patch changed text, classes, styles, or attributes in place instead of clearing and rebuilding containers on incremental state changes, then call `__FlushElementTree()` once after the batch.
- Keep `.lynxml` source lean (do not inline large Base64 fonts or images), create modals or off-screen subtrees lazily on demand, and defer non-first-screen background work or external bundle loading until after first paint or user interaction.
- Add background-thread source only for heavier business logic, async work, timers, native calls, or data processing. Bind background `__DestroyLifetime` only when that source owns listeners, timers, pending async work, retained state, or other resources that need cleanup. Keep cross-thread payloads serializable.
- Subscribe to rendering events (`__RenderPage`, `__UpdatePage`, `__UpdateGlobalProps`) on `lynx.getEngine()` and page destruction (`__DestroyLifetime`) on `lynx.getNative()`. These are listen-only sources; use the paired script contexts for app messages. Register initial lifecycle listeners synchronously, retain handler references, and remove listeners from their original context during Native teardown. Unused update handlers may be no-ops to prevent Native host fallback calls. See [event APIs](references/event.md) for context pairing, Event PAPI options, and propagation.
- Keep external bundle building and loading separate and background-only. External modules must be plain TypeScript or JavaScript; never use ReactLynx, JSX, or ReactLynx transforms in them. Match the rslib entry key to the first `loadScript` argument.

## Reference Routing

Read only the reference files needed for the current task. Preserve their explicit constraints rather
than replacing them with generic guidance.

| Task                                                                    | Read                             |
| ----------------------------------------------------------------------- | -------------------------------- |
| Author, assemble, or review a complete `.lynxml` document               | `references/lynxml.md`           |
| Author or review a complete Rspeedy project or build workflow           | `references/rspeedy-project.md`  |
| Build the main-thread Element PAPI tree or update UI                    | `references/main-thread.md`      |
| Choose communication contexts, wire lifecycle events, or use Event PAPI | `references/event.md`            |
| Implement heavier logic in the background script                        | `references/background.md`       |
| Author or review CSS using Lynx styling and layout rules                | `references/style.md`            |
| Build background-thread code into an external bundle with rslib         | `references/external-build.md`   |
| Load or call a background-thread external bundle at runtime             | `references/external-runtime.md` |

## Runtime Validation

Prepare a reachable artifact URL before handing off device validation to `lynx-devtool`:

- For a build-free `.lynxml`, do not run a build step. Run `npx http-server .` from the directory containing the unchanged artifact, keep the server running while Lynx Host opens a URL formed from one of the addresses printed by the server and the artifact filename, then stop it.
- For an Rspeedy project, use its configured development server (`rspeedy dev`) or build-and-serve workflow rather than a generic static server. Take the actual bundle URL from its output or checked-in configuration instead of guessing host, port, entry, output directory, or bundle path; keep the service running during validation, then stop it.

For device-side client discovery, opening the reachable URL, runtime inspection, console logs, screenshots, and interactions, use the `lynx-devtool` skill. Do not duplicate device-debugging workflow here or present `agent-lynx` as an artifact builder or server.

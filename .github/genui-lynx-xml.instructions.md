---
applyTo: "packages/genui/skill-vanilla-lynx/**,packages/genui/lynx-xml/**,packages/genui/server/{agent,app,service}/lynx-xml/**,packages/genui/package.json"
---

Keep provider-neutral prompts, artifact extraction, document validation, and deterministic fragment compilation in
`packages/genui/lynx-xml`; keep model providers, Agent wiring, streaming, and
request options in GenUI Server.

Expose shared Lynx XML utilities through `@lynx-js/genui/lynx-xml`. Keep document
extraction and normalization in `lynx-xml/src/output.ts`, expose only
`normalizeLynxXmlArtifact` for document validation, and keep extraction internal
to normalization and assembly. Server passes original model responses to
`assembleLynxXmlArtifact`; routes and Bench adapters import normalization from
the protocol package without old-path forwarding modules. Document-level validation does not establish JS,
CSS, or runtime correctness. The public GenUI package must declare dependencies
left external by the Lynx XML library, including `eslint-scope`, so this subpath
works in production installs without workspace devDependencies.

Keep `enableScriptReuse` opt-in at the API level and independent of Template and
StylePreset. Like StylePreset, new Create records and Bench groups enable it by
default, while explicit saved selections take precedence.
Use one top-level `definePage({...})` business-callback contract; assemble its
hoisted shared runtime only after model generation. The shared implementation
owns Page creation, lifecycle registration, event unsubscription and flushing,
and must never be sent in the generation prompt or executed on the server.
Keep prompt selection, deterministic assembly, Create persistence, Bench plans
and repairs, request validation, and Agent cache keys aligned. Preserve raw
model output and provider usage. Test lifecycle and event behavior with
deterministic runtime mocks and all eight option combinations; do not infer
real token or latency savings from the size of the assembled artifact.

Keep `stylePreset` opt-in and consistent across prompt construction, fragment
conversion, Agent cache keys, and Bench repairs. StylePreset uses `default`
for the built-in Lynx utility vocabulary: inject only referenced
rules before authored CSS in a single `<style>` block at runtime (TemplateBundle
rejects duplicate style sections), preserve original model output, and never
execute scripts or fetch stylesheets during conversion.
Template and StylePreset are independent: preset-only requests scan literal
classes in direct Element PAPI scripts with `applyLynxXmlStylePreset`, preserve
those scripts unchanged, and do not require a template or createFragment call.
Test all four combinations across prompts, compilation, requests, and caching.

`enableHtmlFragment` defaults to false and selects both the prompt and Agent
cache variant. Off generates a complete Element PAPI document directly. On
produces one intermediate document containing one `<template>` directly inside
`<lynx>`, alongside CSS and one main-thread script. Accept source blocks in
any order and skip raw scripts, styles, and comments when locating the template.
Require ids only on nodes referenced by handlers, updates, or cleanup; static
nodes do not need ids. After model generation,
compile the fragment, remove the template, and inject `createFragment(page,
pageId)`. This helper appends the initial tree and returns an XML-id-to-node map;
reuse one temporary element reference and a parent stack while building the
tree, and retain only explicitly identified nodes in the returned node map.
The model stores that map at main-thread script scope for later handlers. Do
not generate a separate nodeN variable for each element. Do not register a conversion
tool, retain a placeholder registry, or request another model round on success.
Keep failures explicit; Bench owns configured repairs and raw generation stays
single-call. The ordinary Lynx XML streaming service uses bounded shared recovery
for invalid token-limited output: one exact-boundary continuation when possible,
then compact regeneration, with at most three generation attempts in total.
Never trim a partial source before continuation or invent closing syntax. Preserve
the selected model, per-call output budget, cancellation, and tool scope.

Preserve the exact assembled intermediate model response in `metadata.modelOutput` and
the successful original fragment in `metadata.xmlFragment`. Off omits the
fragment metadata. Stream model text as source evidence, but preview and Judge
only the compiled final document. Preserve usage and finish reason when
postprocessing fails. Buffer continuation/regeneration responses, emit the final
validated document through `done`, and include aggregated usage and
`metadata.generationAttempts` when recovery ran. Test real Mastra generation and streaming,
including truncated and empty token-limited responses,
cache separation, and fragment handlers through render, tap, update, and cleanup.

Use the workspace `@lynx-js/skill-vanilla-lynx` dependency for shared document,
Element PAPI, lifecycle, main-thread event, and style guidance. Select and
sanitize Markdown in `src/vanilla-lynx-skill.ts`, import with `?raw`, and inline
it through Rslib and Rstest. Do not duplicate shared guidance or add runtime
filesystem reads, Rspeedy, external bundles, or a required `globalThis.processData`
contract. Keep local prompt overrides deterministic and tested.

The skill is published independently. Add an explicit skill changeset for shipped
Markdown, examples, or evals because automatic change detection only covers `src/**`.
Check the Lynx XML prompt snapshots and add a GenUI changeset when its output changes.

When updating the skill, keep its main-thread global constraints and
manual artifact checks, not its filesystem templates or checker CLI workflow.
Match the host's event sources in prompts, the ScriptReuse runtime, and examples:
render, page data, and GlobalProps use Engine; each script cleans up its own
resources on Native `__DestroyLifetime`, not via Engine or a forwarded message.

Generation currently targets a single main-thread script in every
Template/StylePreset/ScriptReuse combination. Omit background references,
cross-thread context routing, task dispatch, and cleanup forwarding from the
model instructions. Preserve main-thread clauses when imported sentences or
table rows describe both modes, including lifecycle names, listener cleanup,
event payloads, and local `lynx.getCoreContext()` usage. Do not apply the
runtime-text filter to styling guidance: CSS background properties remain valid.
Keep this prompt policy separate from parser and runtime compatibility with
existing background scripts, and keep the shared upstream skill unchanged.

Only the Template plus ScriptReuse combination selects compact imported
guidance, independently of StylePreset. Expose task-oriented ctx helpers for
dynamic node creation, append/replace, text, classes, attributes, and computed
inline styles; keep raw Element PAPI out of the model-facing contract while
retaining runtime compatibility with older output. Omit agent-owned Page
creation, initial-tree instructions, engine lifecycle registration, and
low-level event listener APIs. Retain opaque node handling, immutable raw-text
rules, image source-switch constraints, and local event payloads. Keep
main-thread app event context ownership inside the shared runtime: model code
uses ctx.listen(name, handler) and ctx.emit(name, data), while the legacy
three-argument listen form remains runtime-compatible. The ctx contract must
cover event names and explicit flushing; replaceChildren automatically disposes
listeners from discarded subtrees without removing listeners from reused nodes.
Preserve the full CSS property lists in all eight option combinations, but
rewrite runtime style mutations to ctx helpers for Template plus ScriptReuse.

When removing fenced examples from imported skill guidance, preserve the content
of `text` fences as plain text. These blocks contain normative allowed and
forbidden CSS property lists, not code examples. Test that both complete lists
survive in the assembled prompt with Template and StylePreset on and off; do not
duplicate the shared lists in local prompt source.

Keep fragment parsing bounded by length and nesting depth. Preserve source
order, XML entities and nonempty text whitespace, reject duplicate ids and
unsupported source elements, and never execute model JavaScript on the server.
Compile explicit `raw-text` leaves with `__CreateRawText`, preserving XML entities
and deliberate whitespace; accept text content or the `text` attribute, and
reject nested elements or ambiguous simultaneous text sources.
Keep `eslint-scope` external in the intermediate library build; bundle it once
in the consuming server to avoid duplicated CommonJS module tables.
While using `eslint-scope` 8, keep `@types/eslint-scope` on 3.x for declaration builds. Remove the type dependency and its Renovate version restriction together when migrating to a runtime version that ships declarations.

Keep shared product and mobile design intent in `packages/genui/server/design/design-guidance.ts`
and concrete Lynx APIs in `src/prompt.ts`. Require applied classes with explicit `display: flex` and
`flex-direction` on layout containers. Both `__AppendElement` arguments must
be nodes; reserve `pageId` for page-owned creation APIs. Default to one
definite-height vertical scroll view directly under Page, without a business
view wrapper, including when content height is uncertain. Permit a non-scrolling
root only for an explicitly requested fixed single-screen layout; fitting one
viewport alone is not an exception. Keep Page visually unstyled, consume host-provided safe-area
insets once, reserve fixed-bar space, specify image dimensions, and provide
legible text and 44px touch targets. Use supported literal CSS values and Lynx
accessibility attributes; do not import Web-only layout, ARIA, CSS variables,
or `env(safe-area-inset-*)`. User design systems may override visual defaults,
not runtime contracts.

Keep the local adaptation contract explicit about JavaScript lexical scope in
both direct and fragment modes. Render helpers receive parent nodes and other
render-local dependencies as parameters; call/apply/bind do not make caller-local
variables visible. State and node references shared with event, update, and
cleanup handlers must be declared in their shared scope and initialized before
use. Prompt checks reduce generation mistakes; they do not establish runtime
validity or replace artifact validation.

Compose the adaptation contract independently for Template, ScriptReuse, and
StylePreset. Describe Template's initial hierarchy as XML roots, with Element
PAPI constraints scoped to later JavaScript updates and node references from
`nodes` or `ctx.nodes`. Qualify the first-argument `pageId` rule as an Element
PAPI creation rule so it does not conflict with `createFragment(page, pageId)`.
With ScriptReuse, use `ctx.page` and `ctx.pageId`, preserve the supplied
`genui-page` class, and validate business fields and app-event payloads without
requiring model-owned engine payload normalization or Page initialization.
Use preset layout, scrolling, and shrink classes when StylePreset is enabled;
otherwise require authored CSS classes. StylePreset must not assign lifecycle
ownership. Preserve shared node, scope, scrolling, safe-area, and CSS constraints
across modes. Snapshot the complete prompt for all eight option combinations in
separate `test/__snapshots__/prompt/*.snap.txt` files, and independently assert
that both full upstream CSS property lists survive.

Keep the adaptation section concise: Template and ScriptReuse already specify
node-map access, initial-tree assembly, and lifecycle ownership, so do not
repeat those explanations there. Preserve the concrete local constraints for
node/id separation, helper scope, payload validation, explicit Flex layout,
Page styling, scroll hierarchy and height, fixed-bar space, safe-area insets,
and CSS values. Measure changes to this section separately from the full prompt;
character reduction alone is not evidence of token savings or generation quality.

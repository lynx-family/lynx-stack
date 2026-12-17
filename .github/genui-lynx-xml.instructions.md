---
applyTo: "packages/genui/skill-vanilla-lynx/**,packages/genui/lynx-xml/**,packages/genui/server/{agent,app,service}/lynx-xml/**,packages/genui/package.json"
---

Keep provider-neutral prompts, artifact extraction, document validation, and deterministic artifact assembly in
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

Generate exactly one declarative `<page>`. Use `@lynx-js/lynx-xml/parser` and
`@lynx-js/lynx-xml/transform` for page semantics. Keep markup in Web artifacts.
Call `toNativeLynxXmlArtifact` for script-only native hosts, including published
previews and screenshot requests. Keep existing script-only inputs readable.

Static pages may omit the main script. In interactive scripts, read the existing
page with `__GetPageElement()` from `LynxRuntime.onRenderPage`. Use Element PAPI
for nodes and events and the official `@lynx-js/lynx-runtime/iife/mts` entry for
host lifecycle and flushing. Inline the packaged script once after directives.
Preserve the XML markup and never execute generated scripts during assembly.
Keep page size and nesting bounded and reject duplicate ids.

Page markup and LynxRuntime are the generation contract for every request.
Keep them out of request options, history settings, Bench groups and cache keys.
Keep `stylePreset` optional in the prompt and assembly. Insert referenced CSS
before authored styles and test both prompt variants.

Stream original model text for inspection. Return it in `metadata.modelOutput`
for edits and follow-ups and send the assembled artifact in `done.text`.
Preserve usage and finish reasons on failure. Create makes one generation
attempt and Bench owns its configured repair budget. Exercise actual render,
tap, host updates and teardown in tests.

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
Generate at most one main-thread script. Filter background and cross-thread
guidance without dropping CSS background properties or main-thread event
rules. Preserve the full CSS allowlist and forbidden property lists from
`text` fences in both prompt variants. Keep the shared upstream skill unchanged.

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

Keep the local adaptation contract explicit about JavaScript lexical scope. Render helpers receive parent nodes and other
render-local dependencies as parameters; call/apply/bind do not make caller-local
variables visible. State and node references shared with event, update, and
cleanup handlers must be declared in their shared scope and initialized before
use. Prompt checks reduce generation mistakes; they do not establish runtime
validity or replace artifact validation.

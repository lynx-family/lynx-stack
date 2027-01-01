# @lynx-js/web-core-wasm

An experimental browser runtime for Lynx cards, behind a `<lynx-view-exp>` element
with the interface of `@lynx-js/web-core`'s `<lynx-view>`. The decode worker of
`@lynx-js/web-core` fetches the card's `.web.bundle` and takes it apart. An engine
compiled to WebAssembly (`src/`, over `web-core-engine`) reads the sections,
computes style and layout, and sends UI ops. The page's code (`ts/`) applies them to plain HTML
elements. The engine runs in one Worker of the page, with the main-thread script
of every view. What that script finds by name, the Element PAPI among it, is in
`ts/builtins/` ("The built-ins" below). A card's background script runs in a second
Worker, the one of `@lynx-js/web-core` on `@lynx-js/lynx-core` (`ts/background/`).
Scrolling is decided on the page's thread, by TypeScript (`ts/scroll/machine/`), so that
a drag does not wait for the Worker. The page itself loads no WebAssembly. The package
is private and not published.

A card's `tap` is the browser's `click`, as in web-core. Its `longpress`, which
web-core does not have, is found on the page (`ts/runtime/long-press.ts`) and
follows native Lynx, as does the rule that a handled `longpress` takes the place of
the `tap`. Both have the event object of native Lynx and that of web-core in one
(`docs/lynx-view-compat.md`, "Input").

The CSS hot update of `@lynx-js/css-extract-webpack-plugin` replaces the style sheet
of a shown card (`ts/engine-worker/entry-style.ts`), not that of a lazy bundle.

The `./cdp` entry (`ts/cdp/`) inspects the card a view shows through methods of the
Chrome DevTools Protocol, with the interface of `@lynx-js/web-core/cdp`. It is a
program of its own, which the client does not import, and asks the engine's Worker
for the card, which then loads a half of the inspector too
(`ts/engine-worker/inspector.ts`):

```ts
import { getCDPSession } from '@lynx-js/web-core-wasm/cdp';

const session = getCDPSession(view);
const { root } = await session.send('DOM.getDocument', { depth: -1 });
```

Where its answers differ from web-core's is in `docs/lynx-view-compat.md`, "The
`./cdp` entry".

- `docs/lynx-view-compat.md`: the interface against web-core's.
- `docs/ui-ops.md`: the format of the ops.
- `docs/host-members.md`: what the main-thread script realm asks of its host.
- `docs/text-field.md`: text fields.

## The built-ins

`ts/builtins/` is what the main-thread script of a card finds by name: the Lynx
names (the Element PAPI, `lynx`, `SystemInfo`) and the standard globals of which a
card needs a copy of its own (the timers and the animation frames).

All cards of a page run in one Worker, so each card has an object that stands for
its global object, its scope. A module there is a function that makes the state of
one card, which the runtime calls once per card, or a module that keeps no state.
The built-ins import nothing of the rest of `ts/`. The rest imports them from
`ts/builtins/index.ts`, and the reader of the records the host writes
(`splitRecord`) from `ts/builtins/record.ts`: the inspector on the page needs the
reader without the Element PAPI.

**The host.** The built-ins reach the engine only through the interface
`WebCoreWasmNative` of `ts/builtins/native.ts`. `ts/engine-realm/host/host.ts`
implements it for each card.

**No bare names.** A source reads a name of a card from the `scope` it is given, or
gets the value as a parameter. A bare `setTimeout` would be the one of the Worker,
which all cards share, and not the card's. The sources are therefore a TypeScript
project of their own, `tsconfig.builtins.json`, with `lib: ["ES2025"]` and without
the names of the DOM, of a Worker and of Node, so a bare use fails the build.
`ts/builtins/globals/bare-names.ts` has each name of a card once, with
`@ts-expect-error`: a declaration that makes one of them exist for the sources fails
the build too. A name that a module adds to the scope belongs on that list.

## Build

From the repository root:

```sh
pnpm turbo build --filter @lynx-js/web-core-wasm
```

- `build:wasm` writes the engine's module and its glue to `binary/engine`.
- The TypeScript build of the repository (`tsconfig.json` here, from
  `packages/web-platform/tsconfig.json`) writes one module per source file and the
  declarations to `dist`.
- `build` (`rsbuild.config.ts`) writes the production bundle of the client to
  `dist/client_prod`. A page needs one file of it:

  ```html
  <script type="module" src="…/dist/client_prod/static/js/client.js"></script>
  ```

When a change of the module's exports makes `build:wasm` fail, copy
`binary/engine/web_core_wasm.d.ts` to `ts/engine/`.

## Test

```sh
cargo test -p web-core-wasm --all-features
pnpm --filter @lynx-js/web-core-wasm test
```

The TypeScript build of the repository is the type check of the sources; the tests
are not type-checked.

The Rust tests read cards of `@lynx-js/web-core-e2e`, which `pnpm turbo build`
compiles to `packages/web-platform/web-core-e2e/dist`. `test` runs the Rstest
tests in `tests/`, on Node. What needs a browser is in the Playwright suite.

### The Playwright suite

`packages/web-platform/web-core-e2e` runs its suite against the built package
in the Playwright project `web-core-wasm`, beside the projects `webkit`,
`chromium` and `firefox`, which run it against web-core:

```sh
pnpm turbo build
pnpm --filter @lynx-js/web-core-e2e test:web-core-wasm --ignore-snapshots
```

An argument after the script's name goes to Playwright, as in
`-g 'api-SelectorQuery$'`. The variable `CHROME` names an installed Chrome to use
where Playwright's own browsers are not installed.

- **Two runtimes.** A test takes the tag of the element from `viewTag()` of
  `fixtures.ts`, or from `lynxViewTag` in code that runs in the page. A test
  asserts what a card shows and does (a computed style, a box, a text, an event),
  not how a runtime builds it, so the assertion is the same for all projects.
  Where this runtime behaves in a way of its own, the steps or expectations are
  under `isWebCoreWasm(test.info())`, with the reason. The dev server has a page
  for each runtime (`rsbuild.config.ts`), and
  `shell-project/webCoreWasmMiddleware.ts` chooses between them.
- **This runtime alone.** Its specs are in `tests/web-core-wasm/`, which only this
  project runs. They assert values and no images. `support/card.ts` shows a card
  written in the spec, `support/card-view.ts` a compiled one, and
  `support/engine-tap.ts` has the fixture that reads the engine's Worker.
- **Expected images.** They are Linux's; on another system there are none, so a
  local run uses `--ignore-snapshots`. No CI job runs the project yet. The project
  is compared with the images web-core draws in the project `chromium`. The images
  on which it is allowed to differ are listed in `accepted-differences.ts`, each
  with the ruling it follows and what was compared; the project then has an image
  of its own under `web-core-wasm/` in the snapshot directory. A difference of this
  runtime alone is not a reason to rewrite an image of web-core.
- **Not run.** `ssr-no-js.spec.ts` and `ssr-visibility.spec.ts`: there is no
  server-side rendering. `middleware.spec.ts`: a route of the dev server.
  `web-core.test.ts`: its cards are JSON artifacts, which this runtime refuses.
  `cdp.spec.ts` has `web-core-wasm/cdp.spec.ts` in its place. A test that calls
  `test.skip` names its reason there.

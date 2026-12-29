# @lynx-js/web-core-wasm

An experimental browser runtime for Lynx cards, behind a `<lynx-view-exp>` element
with the interface of `@lynx-js/web-core`'s `<lynx-view>`. The decode worker of
`@lynx-js/web-core` fetches the card's `.web.bundle` and takes it apart. An engine
compiled to WebAssembly (`src/`, over `web-core-engine`) reads the sections,
computes style and layout, and sends UI ops. The page's code (`ts/`) applies them to plain HTML
elements. The engine runs in one Worker of the page, with the main-thread script
of every view, and a card's background script in the Worker of
`@lynx-js/web-core`, on `@lynx-js/lynx-core`. Scrolling is decided on the page's
thread, by TypeScript (`ts/scroll/machine/`), so that a drag does not wait for the
Worker. The page itself loads no WebAssembly. The package is private and not published.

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

## Build

From the repository root:

```sh
pnpm turbo build --filter @lynx-js/web-core-wasm
```

`build:wasm` writes `binary/engine`, `build` writes `dist`.
When a change of the module's exports makes `build:wasm` fail, copy
`binary/engine/web_core_wasm.d.ts` to `ts/engine/`.

## Test

```sh
cargo test -p web-core-wasm --all-features
pnpm --filter @lynx-js/web-core-wasm test:type
pnpm --filter @lynx-js/web-core-wasm test
pnpm --filter @lynx-js/web-core-wasm check:runtime
pnpm --filter @lynx-js/web-core-wasm check
```

The `check:*` scripts open the built package in an installed Google Chrome
(`--chrome <path>` or the variable `CHROME` names another), and `check` runs
all of them. The Rust tests and the checks read the cards of
`@lynx-js/web-core-wasm-fixtures`, which the build compiles.

`@lynx-js/web-core-wasm-e2e` (`packages/web-platform/web-core-wasm-e2e`) runs
`web-core-e2e`'s Playwright suite against the built package, and against web-core for the
expected images. Its README says how.

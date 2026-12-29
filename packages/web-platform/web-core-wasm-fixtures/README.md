# web-core-wasm-fixtures

The cards that the Rust tests and the Chrome checks of `web-core-wasm` run,
compiled by this repository's ReactLynx and Rsbuild plugin for engine version
4.1.0. The package is private.

```sh
pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures
```

- `src/` holds the cards written for `web-core-wasm`; the comment at the head of
  each says what a check reads from it.
- `rsbuild.config.ts` compiles them, and five cards of `web-core-e2e` that the
  Rust tests decode, to `dist/<card>/<card>.web-<card>.bundle`. Each card has a
  compilation of its own. The build sets `DEBUG=lynx`, because the tests are
  written against the main-thread output the compiler writes with it.
- `scripts/build-web-core-e2e.ts` compiles the cards of `web-core-e2e` that
  `card-check.ts` opens to `dist/web-core-e2e/`.
- `src/web-core-wasm-nested-text` is `basic-element-text-nest-text` of
  `web-core-e2e` with `<text>` for its nested `<x-text>`: `x-text` is the name of
  an element of `web-elements`, and `web-core-wasm` has no style for it.
- `scripts/css-custom-sections.ts` adds two `encoding: 'CSS'` custom sections to
  `css-custom-sections` through the template plugin's `beforeEncode` hook.

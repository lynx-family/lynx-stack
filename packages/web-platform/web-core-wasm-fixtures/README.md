# web-core-wasm-fixtures

The cards that the Rust tests of `web-core-wasm` read (`src/fixtures.rs` there),
compiled by this repository's ReactLynx and Rsbuild plugin for engine version
4.1.0. The package is private.

```sh
pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures
```

- `src/css-custom-sections` is a card written for these tests.
- `rsbuild.config.ts` compiles it, and five cards of `web-core-e2e`, to
  `dist/<card>/<card>.web-<card>.bundle`. Each card has a compilation of its own.
  The build sets `DEBUG=lynx`, because the tests are written against the
  main-thread output the compiler writes with it.
- `scripts/css-custom-sections.ts` adds two `encoding: 'CSS'` custom sections to
  `css-custom-sections` through the template plugin's `beforeEncode` hook.

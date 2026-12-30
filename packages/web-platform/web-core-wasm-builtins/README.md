# @lynx-js/web-core-wasm-builtins

What the main-thread script of a Lynx card finds by name in the experimental web
runtime `@lynx-js/web-core-wasm`: the Lynx names (the Element PAPI, `lynx`,
`SystemInfo`) and the standard globals of which a card needs a copy of its own
(timers, `AbortController`, `EventTarget`, `console`). The package is private and
not published.

All cards of a page run in one Worker, so each card has an object that stands for
its global object, its scope. A module here is a function that makes the state of one
card, which the runtime calls once per card, or a module that keeps no state.

## Entries

- `.`: the functions that make the built-ins of a card, and the types the runtime
  implements.
- `./record`: `splitRecord`, the reader of the records the host writes. The page's
  inspector needs it without the Element PAPI, so it is an entry of its own.

## The host

The built-ins reach the engine only through the interface `WebCoreWasmNative` of
`src/native.ts`. The runtime implements it for each card.

## No bare names

A source reads a name of a card from the `scope` it is given, or gets the value as a
parameter. A bare `setTimeout` would be the one of the Worker, which all cards share,
and not the card's. The sources are therefore checked with `lib: ["ES2025"]` and
`types: []`, without the names of the DOM and of Node, and a bare use fails the type
check. `src/globals/bare-names.ts` has each name of a card once, with
`@ts-expect-error`: a declaration that makes one of them exist for the sources fails
the type check too. A name that a module adds to the scope belongs on that list. The
file is not published.

## Test

```sh
pnpm --filter @lynx-js/web-core-wasm-builtins test:type
pnpm --filter @lynx-js/web-core-wasm-builtins test
```

The TypeScript build of the repository writes `dist` (`tsconfig.json` here, from
`packages/web-platform/tsconfig.json`).

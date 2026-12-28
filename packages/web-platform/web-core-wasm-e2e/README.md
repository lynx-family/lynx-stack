# @lynx-js/web-core-wasm-e2e

The Playwright suite of `packages/web-platform/web-core-e2e`, run against
`@lynx-js/web-core-wasm`. The tests, cards and resources are that package's; what
was changed in a test for this runtime is marked `web-core-wasm-e2e` in a comment.

## Run

```sh
pnpm turbo build --filter '@lynx-js/web-core-wasm-e2e^...'
pnpm --filter @lynx-js/web-core-wasm-e2e test
pnpm --filter @lynx-js/web-core-wasm-e2e test:reference
```

The first command builds the two runtimes and the cards. The suite serves the cards of
`web-core-e2e`'s own build (`web-core-e2e/dist`) and compiles none.

It runs in the installed Google Chrome, or in the browser the variable `CHROME`
names. The cards name their images under `http://localhost:3080/dist/`; to run beside
something else on that port, set `LISTEN_PORT` to a free one, on which the server
then listens and to which Chrome is told to connect. An argument after the script's name goes to
Playwright: `test -g 'api-SelectorQuery$'`.

Playwright waits until Chrome's output is closed. When the installed Chrome has started
its updater, that process keeps it open after the last test. The run then ends
when the updater does, or after five minutes with `worker process did not exit` errors
and exit code 1, whatever the tests' results are.

## The two projects

| project         | runtime                    | element           | script           |
| --------------- | -------------------------- | ----------------- | ---------------- |
| `web-core-wasm` | `@lynx-js/web-core-wasm`   | `<lynx-view-exp>` | `test`           |
| `web-core`      | the workspace's `web-core` | `<lynx-view>`     | `test:reference` |

Both run the same tests. A spec takes the tag from its project: `viewTag()` of
`playwright-fixtures.ts`, or `lynxViewTag` in code that runs in the page.

## Expected images

They are in `tests/reactlynx.spec.ts-snapshots/`. web-core draws them, in the
`web-core` project, and `web-core-wasm` is compared with them. An image may be drawn again
when the card, the test or web-core changed and `test:reference` fails on it:

```sh
pnpm --filter @lynx-js/web-core-wasm-e2e reference:update -g '<test>$'
```

A difference of web-core-wasm alone is not a reason to rewrite an image. The images on which it is allowed
to differ are listed in `accepted-differences.ts`, each with the owner's ruling and what
was compared; the project then has an image of its own under `web-core-wasm/`. The
head of that file says when one is added and how it is written.

## Not run

- `ssr-no-js.spec.ts` and `ssr-visibility.spec.ts`: web-core-wasm has no
  server-side rendering.
- `middleware.spec.ts`: a route of `web-core-e2e`'s dev server.
- `web-core.test.ts`: its cards are JSON artifacts, which web-core-wasm refuses.
- `cdp.spec.ts` runs in the `web-core-wasm` project only: the published `./cdp`
  of web-core needs an application's bundler, which `web-core-e2e` has.
- The tests that call `test.skip` name their reason there.

The images are macOS's (`-darwin`), so the suite runs on macOS today, and no CI job runs
it.

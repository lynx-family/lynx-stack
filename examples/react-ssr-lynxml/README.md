# ReactLynx SSR to `.lynxml` Example (with Hono Server)

Full-stack example showing how the **same** ReactLynx component tree ([`src/App.tsx`](./src/App.tsx)) is:

1. Rendered on the server by a **Hono** HTTP server ([`src/server/index.ts`](./src/server/index.ts), [`src/server/app.ts`](./src/server/app.ts)) using `@lynx-js/react/server` (`--conditions=lynx-server`) into pure `.lynxml` and Lynx for Web Declarative Shadow DOM HTML;
2. Compiled from the client entry ([`src/client/index.tsx`](./src/client/index.tsx)) into a standard client `.web.bundle` via `@lynx-js/react-rsbuild-plugin` ([`rsbuild.config.client.ts`](./rsbuild.config.client.ts));
3. Immediately painted on first byte via DSD and seamlessly taken over by the client `.web.bundle` for interactive `useState` / `bindtap` updates.

## Server rendering

[Hono](./src/server/app.ts) passes the request data and output mode to [render](./src/server/render.ts). The XML route returns the validated document directly. The SSR route encodes it for Lynx for Web and returns an HTML document with Declarative Shadow DOM. The CSR comparison route only emits the client host.

The build emits server JavaScript and the client bundle. Pages are generated on request. Run `pnpm dev` in this directory to build and start Hono, or `pnpm preview` to serve the existing build.

## Reusing SSR elements

The client uses the standard Snapshot transform with no JSX annotation or extra registration arguments. The [server build](./scripts/compile-server.mjs) transforms the same source with `@lynx-js/react/server` as the JSX import source. Keep the project-relative filename, source and JSX options aligned across both builds to maximize reuse. This example compiles only `src/App.tsx` as shared JSX.

Each snapshot root carries the client Snapshot ID unchanged in `data-lynx-snapshot`. Its descendants use local `data-lynx-part` numbers starting at 1. Element 0 is the root. Web registers template boundaries and parts as it adopts the server DOM. ReactLynx then uses `__GetTemplateParts` to bind elements before applying BTS values and events.

Server and client compilers must agree on SlotV2 part numbering for the same snapshot ID. A mismatched ID, a gap in part numbering, a missing slot target, or an unavailable Parts API causes the affected snapshot to be created from BTS. Hydration trusts the host tags and has no independent count of expected parts. Dynamic children reconcile by position within each slot. Virtualized lists use client creation.

## Main-thread interaction before BTS render

See the [Chinese design note on SSR main-thread interaction](./ssr-main-thread.zh-CN.md) for the startup sequence, state handoff, and proposed fallback policies.

The example passes `enableMainThread: true` to `renderToLynxXML`. The server JS worklet transform emits IDs and closure data. The client bundle registers the corresponding functions. The server puts the encoded bindings on each affected element in `data-lynx-mts`. Treat every captured value and ref initializer as public client data. Keep captures JSON serializable.

Open `/?deferBts=1` and tap the hero after the client bundle loads. The main-thread handler toggles its opacity and increments `data-taps`. Release the background render from the browser console with `document.querySelector('lynx-view').sendGlobalEvent('startBts', [])`. The counter buttons now work and the next hero tap continues from the earlier count. The standalone XML route includes binding data and requires a matching main-thread bundle to activate it.

## Hono Server Routes

| Route                                    | Description                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /?title=...&count=...&delay=...`    | Dynamic SSR HTML with DSD `<lynx-view ssr url="/main.web.bundle" init-data="...">` + in-place BTS→MTS hydration |
| `GET /csr?title=...&count=...&delay=...` | Pure CSR comparison page (`<lynx-view url="/main.web.bundle">` without SSR DSD)                                 |
| `GET /page.lynxml?title=...&count=...`   | Raw dynamically rendered `.lynxml` document                                                                     |
| `GET /main.web.bundle`                   | Client ReactLynx bundle built by Rspeedy / Rsbuild                                                              |
| `GET /@lynx-web/*`                       | Self-hosted `@lynx-js/web-core` client JS/CSS/WASM assets                                                       |

## Commands

Run from the repository root:

```sh
# Build the client bundle and server JavaScript
pnpm turbo build --filter @lynx-js/example-react-ssr-lynxml

# Start the Hono SSR server (default http://127.0.0.1:3000)
pnpm --filter @lynx-js/example-react-ssr-lynxml serve

# Typecheck
pnpm --filter @lynx-js/example-react-ssr-lynxml test:type
```

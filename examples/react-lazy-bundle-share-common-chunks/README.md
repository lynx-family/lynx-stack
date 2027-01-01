# Lazy bundles with common chunks

PageA and PageB both import `shared.ts`. With `splitChunks` enabled and `engineVersion` set to 3.6 or later, the native build emits two shared bundles. One contains the background code that produces the page text. The other contains the main-thread worklet used by the tap handler. The two pages reuse each thread's bundle through `lynx.fetchBundle` and `lynx.loadScript`.

Run `pnpm dev` to open the demo in LynxExplorer, or `pnpm build` to inspect the output in `dist/`. Deploy the shared `.bundle` files alongside the lazy bundles under the configured asset prefix.

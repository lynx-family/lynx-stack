# Inline island

Run `pnpm --filter @lynx-js/example-island-inline dev` and open
`http://localhost:3488/island-inline.lynx.bundle` in Lynx Explorer. On Android
run `adb reverse tcp:3488 tcp:3488` first.

The build inlines the scripts and stylesheet from `../lynxml-external/xml/math.lynxml`
in the host bundle. Both results, 13 and 42, render in green. Use
`pnpm --filter @lynx-js/example-island-inline build` to generate
`dist/island-inline.lynx.bundle` on its own.

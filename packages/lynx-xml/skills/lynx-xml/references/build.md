# Building `.lynxml` for Target Hosts

Keep the authored declarative `.lynxml` document (with `<page>`) as the source
of truth, and treat compiled outputs produced for narrower hosts as disposable
build artifacts.

## Target Host Compatibility Matrix

Use `lynxml build --target lynx` (or `compileLynxXMLPage` from
`@lynx-js/lynx-xml/transform`) to adapt a document to the target SDK's
supported capabilities. The compiler does not infer host support from the
document's `engine-version`.

| Target host support                        | CLI flags after `--target lynx`     | `compileLynxXMLPage` options                   |
| ------------------------------------------ | ----------------------------------- | ---------------------------------------------- |
| Native `<page>` and multiple resources     | `--preserve-page`                   | `{ preservePage: true }`                       |
| Multiple resources only (no `<page>`)      | None (default)                      | `{}`                                           |
| Native `<page>` only (one block/thread)    | `--preserve-page --merge-resources` | `{ preservePage: true, mergeResources: true }` |
| One inline script/thread and one `<style>` | `--merge-resources`                 | `{ mergeResources: true }`                     |

Notes:

- Without `--preserve-page`, `lynxml build --target lynx` lowers `<page>` into
  main-thread element creation code while preserving scripts, stylesheets,
  `engine-version`, and `config`.
- `--merge-resources` merges same-thread scripts into a shared scope and
  concatenates styles in declaration order. It requires inline resources: resolve
  and inline any external `src` references in your build pipeline first.
- `lynxml check` validates the shared parser and static `<page>` contract.
  Individual hosts may apply stricter delivery rules (for example requiring
  `<!doctype lynx>` or rejecting host-reserved attributes).

## CLI Usage

```sh
# Compile a sibling card.lynxml from card.page.lynxml
npx @lynx-js/lynx-xml build --target lynx card.page.lynxml

# Write to an explicit output path
npx @lynx-js/lynx-xml build --target lynx card.page.lynxml -o dist/card.lynxml

# Pipe stdin to stdout for automation
npx @lynx-js/lynx-xml build --target lynx - < card.page.lynxml > dist/card.lynxml

# Lower <page> and merge multiple inline resources into single blocks
npx @lynx-js/lynx-xml build --target lynx --merge-resources card.page.lynxml -o dist/card.compat.lynxml
```

## Programmatic Transform

`@lynx-js/lynx-xml/transform` works in Node.js, browsers, and workers without
executing input scripts:

- `compileLynxXMLPage(source, options)` — compiles a complete document.
- `lowerLynxXMLPage(page)` — returns the main-thread creation script for an
  already parsed `page` AST node.
- `transformLynxXMLResources(resources, { resolveSrc })` — remaps external
  script and stylesheet URLs while preserving inline blocks, declaration order,
  and `async` flags.

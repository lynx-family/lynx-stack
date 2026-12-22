# Host Compatibility and Temporary `<page>` Lowering

The target contract of Lynx XML is native support for the full document format
(including `<page>`) on both Web and Native Lynx engines. During the transition
period, some hosts and loaders only accept script-only `.lynxml` documents.

## Current Consumer Support

| Consumer / Host                              | Pure Script | Declarative `<page>` | Static `<page>` (No Script) |
| -------------------------------------------- | ----------- | -------------------- | --------------------------- |
| `@lynx-js/lynx-xml/parser` & `lynxml check`  | Supported   | Supported            | Supported                   |
| Lynx Web Core                                | Supported   | Supported            | Supported                   |
| Script-only Native Lynx hosts (transitional) | Supported   | Lower first          | Lower first                 |
| Rspeedy `lynxml-loader`                      | Supported   | Island entries       | Island entries              |

Notes:

- `lynxml check` validates the shared parser and static `<page>` contract. Some
  hosts apply stricter rules (for example requiring an explicit `<!doctype lynx>`
  or rejecting Web-reserved attributes such as `part` or `l-disposed`).
- Always keep the authored declarative `.lynxml` document as the source of truth
  and treat lowered script-only output as a disposable artifact for older hosts.
- Enable `pluginIslands()` for inline and external Islands with `<page>`. Static Islands need no script. In a main script, assign `module.exports.create` or call `registerIsland(factory)`.

## Temporary Lowering for Script-Only Hosts

When targeting a host that does not yet natively instantiate `<page>`, compile a
standalone script-only `.lynxml` document with `lynxml build --target lynx`:

```sh
# Pipe stdin to stdout
npx @lynx-js/lynx-xml build --target lynx - < card.lynxml > card.compat.lynxml

# Write a sibling .lynxml from a .page.lynxml file
npx @lynx-js/lynx-xml build --target lynx card.page.lynxml
```

Programmatically, `@lynx-js/lynx-xml/transform` exposes `compileLynxXMLPage`
and `lowerLynxXMLPage` for the same transitional lowering step. Once all target
hosts natively support `<page>`, this compatibility step can be removed without
changing the `.lynxml` document format.

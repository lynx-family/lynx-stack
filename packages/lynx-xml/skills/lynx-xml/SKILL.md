---
name: lynx-xml
description: |
  Reference for the Lynx XML (`.lynxml`) container format and CLI: author purely static, script-free `.lynxml` documents, check `<lynx>` metadata, declarative `<page>` syntax, `<style>`/`<script>`/`<base>` resource tags, parser APIs, and `lynxml check` or `lynxml build` commands.
---

# Lynx XML (`.lynxml`) Document Format

Use this skill for tasks about the `.lynxml` plain-text delivery format itself:
document structure, `<lynx>` metadata and config, declarative `<page>` static
trees, `<style>`, `<script>`, and `<base>` resource blocks, format validation,
and target host builds with `lynxml build`.

`.lynxml` is a DSL-neutral container format. Keep purely static pages
script-free with `<style>` and `<page>`.

## Minimal Static Document

```xml
<!doctype lynx>
<lynx engine-version="4.2">
  <style>
    .page {
      display: flex;
      flex-direction: column;
      padding: 16px;
    }
  </style>
  <page class="page">
    <text>Hello, Lynx XML</text>
  </page>
</lynx>
```

## Reference Routing

Read only the references needed for the task:

| Task                                                                             | Read                   |
| -------------------------------------------------------------------------------- | ---------------------- |
| Document structure, `<lynx>` metadata/config, resource blocks, and raw-tag rules | `references/format.md` |
| Declarative `<page>` static tree syntax and initial-tree semantics               | `references/page.md`   |
| Building `.lynxml` for target host capabilities (`lynxml build`)                 | `references/build.md`  |

Minimal static templates live under `assets/examples/` (`static.lynxml` and
`styled-page.lynxml`).

## Validation

Validate `.lynxml` syntax, resource declarations, and `<page>` semantics with
`@lynx-js/lynx-xml`:

```sh
# Validate a file on disk (works in an empty directory via npx)
npx @lynx-js/lynx-xml check path/to/card.lynxml

# Validate inline XML from stdin
npx @lynx-js/lynx-xml check - < path/to/card.lynxml
```

When `@lynx-js/lynx-xml` is already installed in the project, run `lynxml check`
directly. Exit code `0` means the document envelope, resource declarations, and
`<page>` tree passed format checks; `lynxml check` does not execute scripts or
validate JS/CSS semantics.

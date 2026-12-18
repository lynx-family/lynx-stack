---
name: lynx-xml
description: |
  Author, inspect, validate, and explain the Lynx XML (`.lynxml`) single-file document format, including `<lynx>` metadata, declarative static `<page>` trees, `<style>` and `<script>` source blocks, format validation (`lynxml check`), and host compatibility. Excludes application logic authoring (Element PAPI, CSS property allowlists, or host runtime libraries).
---

# Lynx XML (`.lynxml`) Document Format

Use this skill for tasks about the `.lynxml` single-file delivery format itself:
document envelope syntax, declarative `<page>` static trees, `<style>` and
`<script>` block rules, format validation, and target host compatibility.

`.lynxml` is a plain-text page delivery format for Lynx engines. It is
independent of how application scripts are authored. If a request also asks you
to write interactive application logic, styling rules, or host runtime wiring,
pair this format skill with the corresponding authoring or runtime skill (for
example `vanilla-lynx` or `lynx-runtime`) instead of inventing script APIs here.

## Reference Routing

Read only the references needed for the task:

| Task                                                                     | Read                          |
| ------------------------------------------------------------------------ | ----------------------------- |
| Document structure, `<lynx>` metadata/config, valid section combinations | `references/format.md`        |
| Raw `<style>` / `<script>` text, escaping, and closing-tag rules         | `references/source-blocks.md` |
| Declarative `<page>` static tree syntax and initial-tree lifecycle       | `references/page.md`          |
| Current host support differences and temporary `<page>` lowering         | `references/compatibility.md` |

Minimal structural templates live under `assets/examples/` (`static.lynxml`,
`styled-page.lynxml`, `script-only.lynxml`, and `dual-thread-shell.lynxml`).

## Validation

Validate `.lynxml` syntax and `<page>` semantics with `@lynx-js/lynx-xml`:

```sh
# Validate a file on disk (works in an empty directory via npx)
npx @lynx-js/lynx-xml check path/to/card.lynxml

# Validate inline XML from stdin
npx @lynx-js/lynx-xml check - < path/to/card.lynxml
```

When `@lynx-js/lynx-xml` is already installed in the project, run `lynxml check`
directly. Exit code `0` means the document envelope and declared `<page>` tree
passed format checks; `lynxml check` does not execute scripts or validate JS/CSS
semantics.

# Lynx XML Document Structure and Resources

A Lynx XML (`.lynxml`) file is a plain-text page document describing engine
metadata, stylesheets, a declarative initial `<page>` tree, and thread-scoped
scripts.

## Top-Level Anatomy

```xml
<!doctype lynx>
<lynx engine-version="4.2" config='{"enableAsyncRequestImage":true}'>
  <base href="https://example.com/assets/" />

  <style>
    .page {
      display: flex;
      flex-direction: column;
    }
  </style>

  <page class="page">
    <text id="title">Hello</text>
  </page>

  <script thread="main" src="./runtime.js"></script>
  <script thread="main">
    // Main-thread program
  </script>

  <script thread="background" src="./worker.js"></script>
</lynx>
```

## Root Element (`<lynx>`)

- Start standalone documents with lowercase `<!doctype lynx>` followed by one
  lowercase `<lynx>` root element, and close with `</lynx>`.
- Do not add an XML declaration (`<?xml ...?>`), CDATA sections (`<![CDATA[`),
  or a `<config>` element.
- Provide exactly one non-empty, quoted `engine-version` attribute (for example
  `engine-version="4.2"`). Use the version requested by the user or required by
  the target environment; if neither is known, state `4.2` as an assumption.
- Optionally provide one `config` attribute whose value is a valid JSON object
  (for example `config='{"enableAsyncRequestImage":true}'`). Arrays, `null`,
  primitives, duplicate `config` attributes, and unknown root attributes are
  invalid. Specific PageConfig keys and their runtime semantics are defined by
  the target Lynx engine.

## Top-Level Sections and Resource Blocks

Place sections directly inside `<lynx>`. Parsers accept top-level sections in
any order, but placing `<style>` first (`<style>`, `<page>`,
`<script thread="main">`, `<script thread="background">`) lets engines dispatch
CSS parsing in parallel as soon as the stylesheet is read.

- `<base href="...">` — optional self-closing base URL (at most one per
  document, placed before relative `src` references). `href` must be an absolute
  hierarchical URL (for example `https://example.com/assets/`).
- `<style>` — optional inline stylesheet (no attributes) or external stylesheet
  (`<style src="...">`). Multiple `<style>` blocks cascade in declaration order.
- `<page>` — declarative static initial element tree (at most one per document;
  see [`page.md`](page.md)). A purely static page with `<page>` requires no
  `<script>`; when `<page>` is omitted, at least one `<script thread="main">` is
  required.
- `<script thread="main">` / `<script thread="background">` — optional inline or
  external (`src="..."`) thread-scoped scripts. Synchronous scripts on the same
  thread execute in declaration order.
- `src` and inline content are mutually exclusive: a `<style src>` or
  `<script src>` element may be self-closing or contain only ASCII whitespace,
  never non-whitespace inline text.
- `async` — optional boolean attribute for non-blocking external scripts (the
  parser treats `async` by attribute presence, so `async="false"` is still
  parsed as `async: true`; omit the attribute for synchronous loading and do not
  rely on declaration-order execution for `async` scripts).

## Raw Source Block Rules

- Keep CSS and JavaScript source text raw inside inline `<style>` and `<script>`
  blocks. Do not wrap them in CDATA or XML-escape operators such as `<` or `&`.
- Write closing tags without internal whitespace (`</style>`, `</script>`,
  `</lynx>`).
- Never place a literal `</script>` or `</style>` closing sequence (including
  optional whitespace before `>`, such as `</script >`) inside the matching
  source block, even inside a string literal or comment.
- Keep `.lynxml` source lean because engines parse it at load time: avoid
  inlining large Base64 fonts or images into `<style>` or `<script>`.

## Single-Block Subsets

`@lynx-js/lynx-xml/parser` exposes two entry points:

- `parseLynxXMLResources(source)` — parses the full resource format, including
  `<base>`, repeated `<style>`/`<script>` blocks, external `src`, and `async`.
- `parseLynxXML(source)` — parses the restricted single-block inline subset (at
  most one inline `<style>`, one inline `<script thread="main">`, and one inline
  `<script thread="background">`, with no `src` or `<base>`).

For hosts that require single inline blocks or lowered `<page>` trees, author
against the declarative source format and compile the deliverable with
`lynxml build` (see [`build.md`](build.md)).

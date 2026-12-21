# Lynx XML Document Structure

A Lynx XML (`.lynxml`) file is a self-contained plain-text page artifact
describing page metadata, an optional declarative initial element tree, an
optional stylesheet, and optional thread-scoped scripts.

## Top-Level Anatomy

```xml
<!doctype lynx>
<lynx engine-version="4.2" config='{"enableAsyncRequestImage":true}'>
  <style>
    .page {
      display: flex;
      flex-direction: column;
    }
  </style>

  <page class="page">
    <text id="title">Hello</text>
  </page>

  <script thread="main">
    // Main-thread program
  </script>

  <script thread="background">
    // Background-thread program
  </script>
</lynx>
```

## Root Element (`<lynx>`)

- Use one lowercase `<lynx>` root element.
- Include `<!doctype lynx>` (lowercase) before `<lynx>` for standalone
  documents. Do not add an XML declaration (`<?xml ...?>`) or a `<config>`
  element.
- Provide exactly one non-empty, quoted `engine-version` attribute (for example
  `engine-version="4.2"`).
- Optionally provide one `config` attribute whose value is a valid JSON object
  (for example `config='{"enableAsyncRequestImage":true}'`). Arrays, `null`,
  primitives, duplicate `config` attributes, and unknown root attributes are
  invalid.
- Specific PageConfig keys and their runtime semantics are defined by the target
  Lynx engine, not by the XML container syntax.

## Valid Top-Level Sections

Place at most one of each section directly inside `<lynx>`. Parsers accept
top-level sections in any order, but placing `<style>` first (`<style>`,
`<page>`, `<script thread="main">`, `<script thread="background">`) is
recommended so engines can dispatch CSS parsing in parallel as soon as the
stylesheet is read:

- `<style>` — optional raw stylesheet (no attributes).
- `<page>` — optional declarative static initial element tree (see `page.md`).
- `<script thread="main">` — optional when `<page>` is present; required when
  `<page>` is absent.
- `<script thread="background">` — optional background-thread script.

| `<page>` | `<script thread="main">` | `<script thread="background">` | Valid                                              |
| -------- | ------------------------ | ------------------------------ | -------------------------------------------------- |
| Present  | Absent                   | Absent                         | Yes (purely static page)                           |
| Present  | Present                  | Optional                       | Yes (declarative initial tree + script)            |
| Present  | Absent                   | Present                        | Yes (declarative initial tree + background script) |
| Absent   | Present                  | Optional                       | Yes (script-only page)                             |
| Absent   | Absent                   | Optional                       | No (missing page creation source)                  |

Keep `<lynx>` documents lean because engines parse them directly at load time;
avoid inlining large Base64 images or fonts.

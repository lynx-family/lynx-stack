# web-core-engine

The document crate of the experimental web runtime: a tree of a subset of the
W3C DOM (shadow trees, custom elements, the top layer), the style cascade over
the patched stylo of `web-core-style-engine`, box and text layout through
its module `layout_engine`, animations, scrolling, editing state, events, and the visual
order that `content-visibility: auto` reads.

The crate draws nothing. A host creates and places its own elements from what
the document answers. It names the engine through the public module `link`.

`lynx` is the Lynx layer over this generic document engine: the built-in
elements with their UA style sheet, and in `lynx::page` the page configuration
and the contract with the runtime's script. It uses the engine through `link`.

## Style sheets

`Document::append_rules` mounts rules as an author sheet of the document and
returns its `MountedSheet`. `Document::replace_rules` takes that handle by value,
mounts new rules at the sheet's place in the cascade order and returns the new
handle; `Document::remove_rules` takes it and removes the sheet. A dropped handle
leaves its sheet mounted. `Document::append_stylesheet` and
`Document::replace_stylesheet` do the same with CSS text. `lynx::page::style` has the same for the pre-parsed
sheets of a bundle.

A running animation takes the keyframes of a changed `@keyframes` rule in the next
flush and keeps its start time, its iteration and its play state
(`src/style/animation/keyframes.rs`). What a change of the rules does not reach:

- An animation whose `@keyframes` rule is gone goes on with the keyframes it has.
  CSS Animations 2 cancels it.
- An element that names a `@keyframes` rule which did not exist does not start the
  animation when the rule comes, unless its `animation` changes too.
- A sheet mounted to a shadow tree (`Document::add_shadow_sheet`) is not taken as a
  change of the rules, so its `@keyframes` do not reach an animation that already runs
  in that tree. The built-in elements mount theirs when the element is constructed, and
  nothing in the tree runs an animation then.
- Text is not laid out again for a new, changed or removed `@font-face` rule. The
  host decides when a font has changed (see "Text").

## Text

The engine holds no font. The host gives each document a text measurer with
`Document::set_text_measurer`, once and before the first layout of text; that
layout panics without one. A measurer (`link::TextMeasurer`) answers two questions
about a font, which it gets as a `FontDescription` (families, size, weight, slant,
stretch, letter spacing and direction): how wide each of some strings is, and the
ascent, the descent and the height of an "x". The engine keeps the answers.

A line is measured as strings of one style, and not as a sum of the widths of its
words or characters, so kerning, ligatures and the joining of letters are in its
width as far as the measurer has them. Where a line may break comes from the text
alone and does not depend on the language of the content.

Some things a browser takes into account are not measured:

- `font-feature-settings` and `font-variation-settings` are not in the description.
- `line-height: normal` is the ascent plus the descent of the font. It has no line
  gap, and a fallback face that draws some of the characters does not make the line
  higher.

An `@font-face` rule is data for the host. `Document::take_font_face_changes`
answers the faces the document's sheets have declared since the last call, with the
text of their descriptors, and the numbers of those that are gone. The host makes
the faces known to its measurer and to whatever draws the text.

When a font has become available or has changed, the host calls
`Document::fonts_changed` with the names of the families. The engine drops what it
measured in a font that names one of them and lays out again only the paragraphs
that use such a font. An empty list stands for every family.

## What an inspector reads

`Document::matched_styles` answers the inline declarations, the presentational
hints and the matched rules of an element in cascade order. The caller names
mounted sheets; a rule of one of them carries the sheet and its index among the
sheet's style rules (`src/style/matched.rs`). `Document::box_model` answers the
four quads of a node's box. Both answer from the last flush.

## The layout module

`layout_engine` holds the layout algorithms: CSS flexbox, CSS grid, grid lanes
(`display: grid-lanes`), Lynx's `display: linear` and `display: relative`, and
text layout from the widths a host measures (see "Text").

The module holds no document. A host implements `layout_engine::tree::LayoutTree`
over its own tree, answers style queries through the traits in
`layout_engine::style`, and stores the results. The style values are stylo's
computed values. The document tree of this crate is one host, in `src/layout`.

The module imports nothing from the rest of the crate. A search of
`src/layout_engine` for `crate::` finds only paths that start with
`crate::layout_engine::`.

## Tests

From the repository root:

```sh
cargo test -p web-core-engine --all-features
```

The tests and benchmarks lay text out with the measurers of
`src/layout_engine/text/measured/samples.rs`, whose answers are arithmetic: in most
of them a character is one em wide. The unit tests of `layout_engine` use the mock
tree in `tests/support`.
`tests/fixtures/composite_animations.json` is written by a test when
`WEB_CORE_ENGINE_UPDATE_FIXTURES` is set. The `layout-test-utils` feature adds
functions for tests and benchmarks only.

```sh
cargo bench -p web-core-engine --all-features
```

`layout_benches` measures `layout_engine` without a document, and
`document_layout_benches` lays a document out.

The job `rust-benchmark` of `.github/workflows/workflow-bench.yml` measures both
targets with CodSpeed, in the simulation and the walltime mode. It builds them for
the runner's target and not for wasm32, so the figures show a change between two
commits and are not the figures of the product's WebAssembly build. To build and run
them the same way locally, with `cargo-codspeed` installed:

```sh
cargo codspeed build -p web-core-engine --features layout-test-utils
cargo codspeed run -p web-core-engine
```

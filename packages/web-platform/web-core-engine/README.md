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
- A face of a removed `@font-face` rule that is loaded goes on being used by text
  that names its family. One that is not loaded is absent from then on.

## What an inspector reads

`Document::matched_styles` answers the inline declarations, the presentational
hints and the matched rules of an element in cascade order. The caller names
mounted sheets; a rule of one of them carries the sheet and its index among the
sheet's style rules (`src/style/matched.rs`). `Document::box_model` answers the
four quads of a node's box. Both answer from the last flush.

## The layout module

`layout_engine` holds the layout algorithms: CSS flexbox, CSS grid, grid lanes
(`display: grid-lanes`), Lynx's `display: linear` and `display: relative`, and
text layout on parley.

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

The tests read the fonts in `tests/fixtures`, whose sources and licences are
listed there. The unit tests of `layout_engine` use the mock tree in
`tests/support`.
`tests/fixtures/composite_animations.json` is written by a test when
`WEB_CORE_ENGINE_UPDATE_FIXTURES` is set. The `layout-test-utils` feature adds
functions for tests and benchmarks only.

```sh
cargo bench -p web-core-engine --all-features
```

`layout_benches` measures `layout_engine` without a document, and
`document_layout_benches` lays a document out.

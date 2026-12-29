# web-core-engine

The document crate of the experimental web runtime: box and text layout through
its module `layout_engine`.

## The layout module

`layout_engine` holds the layout algorithms: CSS flexbox, CSS grid, grid lanes
(`display: grid-lanes`), Lynx's `display: linear` and `display: relative`, and
text layout on parley.

The module holds no document. A host implements `layout_engine::tree::LayoutTree`
over its own tree, answers style queries through the traits in
`layout_engine::style`, and stores the results. The style values are stylo's
computed values.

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
The `layout-test-utils` feature adds
functions for tests and benchmarks only.

```sh
cargo bench -p web-core-engine --all-features
```

`layout_benches` measures `layout_engine` without a document.

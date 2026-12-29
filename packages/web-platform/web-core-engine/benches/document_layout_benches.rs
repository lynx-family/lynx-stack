// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The layout benchmarks that lay a document out, in one binary. Select a suite
//! with
//! `cargo bench -p web-core-engine --features layout-test-utils -- <module>`.
//!
//! cargo-nextest lists a binary's tests with `--format`, which divan does not
//! accept, so under cargo-nextest the binary lists nothing.

mod support;

mod deep_nesting;
mod flex_shapes;
mod flexbox;
mod grid;
mod grid_lanes;
mod linear;
mod relative;
mod relayout;

fn main() {
  if std::env::var_os("NEXTEST").is_none() {
    divan::main();
  }
}

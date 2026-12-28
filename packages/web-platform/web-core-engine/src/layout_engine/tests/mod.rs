// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Behaviour of the layout algorithms, the tree protocol and the text engine
//! through the functions a host calls: one module per subject. The box tests
//! drive the mock tree of `support`; the paragraph tests drive a text block
//! or an inline flow directly.

mod anchor_positioning;
mod anchor_size;
mod containment;
mod flexbox;
mod grid;
mod grid_lanes;
mod inline_boxes;
mod inline_flow;
mod linear;
mod protocol;
mod relative;
#[path = "../../../tests/support/mod.rs"]
mod support;
mod text_block;
mod text_verbatim;
mod web_text_replication;

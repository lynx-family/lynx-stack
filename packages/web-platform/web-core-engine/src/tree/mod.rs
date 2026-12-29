// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The document tree core: the arena set, [`Node`](node::Node), and
//! [`Document`](document::Document).

pub(crate) mod anonymous;
pub(crate) mod arena;
pub(crate) mod custom;
pub(crate) mod document;
pub(crate) mod node;
pub(crate) mod popover;
pub(crate) mod shadow;
pub(crate) mod top_layer;

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The DOM-free part of the image contract: how an image is named, and what
//! the host that loads and draws it answers.
//!
//! Nothing here knows about nodes, computed styles or layout.

pub(crate) mod image;
pub(crate) mod picture;

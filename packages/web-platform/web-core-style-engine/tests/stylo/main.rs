// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Integration tests of the patched stylo. They are modules of one test target,
//! so that a release build with LTO links stylo into one test binary.

mod lynx_anchor_positioning;
mod lynx_containment;
mod lynx_containment_bits;
mod lynx_disabled_properties;
mod lynx_display;
mod lynx_if_function;
mod lynx_lengths;
mod lynx_linear_properties;
mod lynx_relative_properties;
mod lynx_scroll_properties;
mod lynx_scroll_timeline_properties;
mod lynx_supported_properties;
mod lynx_svg_properties;
mod lynx_top_layer;
mod lynx_value_gating;
mod lynx_value_grammar;
mod support {
  pub mod test_element;
}

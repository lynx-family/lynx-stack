// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Behaviour of the style system, the DOM and layout through `Document`: one
//! module per subject, over the shared harness in `test_common`.

mod anchor_positioning;
mod anchor_size;
mod animation_driver;
mod at_rules;
mod color;
mod content_visibility;
mod custom_elements;
mod custom_properties;
mod grammar_animation;
mod grammar_background;
mod grammar_border_effects;
mod grammar_layout;
mod grammar_transform;
mod grammar_values;
mod harness_smoke;
mod if_function;
mod incremental_relayout;
mod inheritance_computed;
mod keyframes_change;
mod layout;
mod matched_styles;
mod media_queries;
mod mounted_sheet;
mod primitives;
mod query_selector;
mod scroll_anchoring;
mod selectors;
mod shadow;
mod sticky_box;
mod style;
mod supports;
mod top_layer;

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The style subsystem: the per-document Stylo engine, the DOM traits Stylo matches against, the
//! traversal-driven flush, mutation-time invalidation, post-flush damage
//! classes, the css-contain projection, and the DOM
//! selector-query APIs those same traits answer, the computed- and
//! resolved-value readback CSSOM and Typed OM ask for, plus the animation
//! timeline that drives Stylo's animation state between flushes.

pub(crate) mod animation;
pub(crate) mod animation_changes;
pub(crate) mod animation_events;
pub(crate) mod composite_animations;
pub(crate) mod computed;
pub(crate) mod curve_export;
pub(crate) mod damage;
pub(crate) mod device;
pub(crate) mod engine;
pub(crate) mod flush;
pub(crate) mod font_face;
pub(crate) mod invalidation;
pub(crate) mod matched;
pub(crate) mod query;
pub(crate) mod report;
pub(crate) mod script_animation;
pub(crate) mod timeline;
mod traits;

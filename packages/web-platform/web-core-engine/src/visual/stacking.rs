// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The stacking-context predicate, stack levels, and the used value of
//! `transform-style`.
//!
//! This is the full CSS trigger set, not Lynx's reduced one: `z-index`
//! follows CSS's per-context algorithm. Triggers whose properties are storage-only in the
//! patched stylo (`isolation`, `mix-blend-mode`, individual transforms) are still read
//! so they go live on a grammar rebase; they are unreachable from author CSS
//! today and therefore untestable through the cascade. A computed
//! `transform-style: preserve-3d` is a trigger through stylo's
//! `has_transform_or_perspective`.
//!
//! The used value of `transform-style` is `flat` wherever CSS Transforms 2
//! lists a grouping property value, under `backdrop-filter`, and, following
//! Chromium and `WebKit` rather than the specification text, wherever
//! `overflow` is not `visible` on either axis, `clip` included. The group test
//! is [`needs_group_rendering`] plus the builder's forced group for an animated
//! `opacity`, so the builder can rely on one invariant: an element with a used
//! `preserve-3d` opens no group layer, scroll slot or descendant clip.

use crate::layout_engine::style::containment::effective_containment;
use crate::layout_engine::style::{Contain, PositionProperty};
use stylo::properties::ComputedValues;
use stylo::values::computed::Image;
use stylo::values::computed::motion::OffsetPath;
use stylo::values::specified::box_::WillChangeBits;

use crate::layout::inline_flow::is_inline_box;
use crate::layout::skips_contents;
use crate::tree::node::Node;

pub(crate) fn z_index_applies(position: PositionProperty, is_item: bool) -> bool {
  position != PositionProperty::Static || is_item
}

pub(crate) fn establishes_stacking_context(
  node: &Node,
  style: &ComputedValues,
  z_applies: bool,
) -> bool {
  let position = *style.get_box().get_position();
  if matches!(position, PositionProperty::Fixed | PositionProperty::Sticky) {
    return true;
  }
  if z_applies && !style.get_z_index().is_auto() {
    return true;
  }
  let box_style = style.get_box();
  if box_style.has_transform_or_perspective() {
    return true;
  }
  if style.guarantees_stacking_context() {
    return true;
  }
  let effects = style.get_effects();
  if !effects.filter.0.is_empty() || !effects.backdrop_filter.0.is_empty() {
    return true;
  }
  if !matches!(box_style.offset_path, OffsetPath::None) {
    return true;
  }
  if style
    .get_svg()
    .mask_image
    .0
    .iter()
    .any(|image| !matches!(image, Image::None))
  {
    return true;
  }
  let will_change = box_style.will_change.bits;
  if will_change.intersects(
    WillChangeBits::STACKING_CONTEXT_UNCONDITIONAL
      | WillChangeBits::TRANSFORM
      | WillChangeBits::OPACITY
      | WillChangeBits::PERSPECTIVE
      | WillChangeBits::CONTAIN
      | WillChangeBits::POSITION,
  ) {
    return true;
  }
  if z_applies && will_change.intersects(WillChangeBits::Z_INDEX) {
    return true;
  }
  if node.animates_opacity() || node.animates_transform() {
    return true;
  }
  effective_containment(
    *style.get_contain(),
    *style.get_content_visibility(),
    skips_contents(node, style),
    *style.get_container_type(),
  )
  .intersects(Contain::LAYOUT | Contain::PAINT)
}

pub(crate) fn used_preserve_3d(node: &Node, style: &ComputedValues) -> bool {
  use crate::layout_engine::style::Overflow;
  use stylo::computed_values::transform_style::T as TransformStyle;

  style.get_box().transform_style == TransformStyle::Preserve3d
    && matches!(*style.get_overflow_x(), Overflow::Visible)
    && matches!(*style.get_overflow_y(), Overflow::Visible)
    && !needs_group_rendering(style)
    && !node.animates_opacity()
    && !effective_containment(
      *style.get_contain(),
      *style.get_content_visibility(),
      skips_contents(node, style),
      *style.get_container_type(),
    )
    .intersects(Contain::PAINT)
    && !is_inline_box(node)
}

pub(crate) fn needs_group_rendering(style: &ComputedValues) -> bool {
  use stylo::computed_values::isolation::T as Isolation;
  use stylo::computed_values::mix_blend_mode::T as MixBlendMode;
  use stylo::values::computed::basic_shape::ClipPath;

  let effects = style.get_effects();
  effects.opacity < 1.0
    || !effects.filter.0.is_empty()
    || !effects.backdrop_filter.0.is_empty()
    || effects.mix_blend_mode != MixBlendMode::Normal
    || style.get_svg().clip_path != ClipPath::None
    || style.get_box().isolation == Isolation::Isolate
    || style
      .get_svg()
      .mask_image
      .0
      .iter()
      .any(|image| !matches!(image, Image::None))
}

pub(crate) fn stack_level(style: &ComputedValues, z_applies: bool) -> i32 {
  if z_applies {
    style.get_z_index().integer_or(0)
  } else {
    0
  }
}

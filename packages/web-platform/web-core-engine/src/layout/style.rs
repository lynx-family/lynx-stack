// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Post-flush computed-style views lending Stylo [`ComputedValues`] directly
//! to `layout_engine` without cloning its `Arc` or re-entering Stylo's runtime
//! borrow checker.

use crate::layout_engine::geometry::Size;
use crate::layout_engine::style::containment::effective_containment;
use crate::layout_engine::style::{
  Contain, ContainIntrinsicSize, ContentVisibility, CoreStyle, Display, FlexboxStyle,
  GridLanesStyle, GridStyle, LinearStyle, LynxTextStyle, PositionProperty, RelativeStyle,
  TextContainerStyle, TextRunStyle,
};
use stylo::properties::ComputedValues;
use stylo::values::computed::motion::OffsetPath;
use stylo::values::specified::box_::WillChangeBits;

use super::committed_box;
use crate::tree::node::Node;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DisplayMode {
  None,
  Contents,
  Flex,
  Grid,
  GridLanes,
  Linear,
  Relative,
  Text,
  BlockFlow,
  Leaf,
}

pub(crate) fn display_mode(node: &Node, display: Display) -> DisplayMode {
  mode_of(node.used_display(display), node.is_lynx_text())
}

fn mode_of(display: Display, lynx_text: bool) -> DisplayMode {
  match display {
    Display::None => DisplayMode::None,
    Display::Contents => DisplayMode::Contents,
    _ if lynx_text => DisplayMode::Text,
    Display::Flex => DisplayMode::Flex,
    Display::Grid => DisplayMode::Grid,
    Display::GridLanes => DisplayMode::GridLanes,
    Display::Linear => DisplayMode::Linear,
    Display::LynxRelative => DisplayMode::Relative,
    Display::Block | Display::Inline => DisplayMode::BlockFlow,
    unsupported => panic!(
      "this engine does not support Stylo computed display {unsupported:?} \
             (raw={:#06x}, outside={:?}, inside={:?})",
      unsupported.to_u16(),
      unsupported.outside(),
      unsupported.inside(),
    ),
  }
}

fn is_root_element(node: &Node) -> bool {
  node.flat_parent().is_none_or(Node::is_document)
}

pub(crate) fn generates_no_box(style: &ComputedValues) -> bool {
  style.get_display().is_contents()
}

pub(crate) fn is_auto_content_visibility(node: &Node) -> bool {
  node.layout_computed_style().is_some_and(|style| {
    !generates_no_box(style) && *style.get_content_visibility() == ContentVisibility::Auto
  })
}

pub(crate) fn skips_contents(node: &Node, style: &ComputedValues) -> bool {
  match *style.get_content_visibility() {
    ContentVisibility::Visible => false,
    ContentVisibility::Hidden => !generates_no_box(style),
    ContentVisibility::Auto => {
      !generates_no_box(style) && node.arenas().relevance(node.id()).skips()
    }
  }
}

pub(crate) fn establishes_fixed_containing_block(node: &Node, style: &ComputedValues) -> bool {
  if generates_no_box(style) {
    return false;
  }
  let box_style = style.get_box();
  let effects = style.get_effects();
  let filters = !effects.filter.0.is_empty() || !effects.backdrop_filter.0.is_empty();
  !box_style.transform.0.is_empty()
    || node.animates_transform()
    || !matches!(
      box_style.perspective,
      stylo::values::generics::box_::Perspective::None
    )
    || box_style.transform_style == stylo::computed_values::transform_style::T::Preserve3d
    || !matches!(box_style.offset_path, OffsetPath::None)
    || box_style
      .will_change
      .bits
      .intersects(WillChangeBits::TRANSFORM | WillChangeBits::PERSPECTIVE | WillChangeBits::CONTAIN)
    || (box_style
      .will_change
      .bits
      .intersects(WillChangeBits::FIXPOS_CB_NON_SVG)
      && !is_root_element(node))
    || effective_containment(
      *style.get_contain(),
      *style.get_content_visibility(),
      skips_contents(node, style),
      *style.get_container_type(),
    )
    .intersects(Contain::LAYOUT | Contain::PAINT)
    || (filters && !is_root_element(node))
}

impl crate::tree::document::Document {
  #[must_use]
  pub fn skips_contents(&self, id: crate::tree::document::NodeId) -> bool {
    self.get(id).is_some_and(|node| {
      node
        .layout_computed_style()
        .is_some_and(|style| skips_contents(node, style))
    })
  }

  pub(crate) fn in_skipped_subtree(&self, id: crate::tree::document::NodeId) -> bool {
    std::iter::successors(self.get(id).and_then(Node::flat_parent_id), |above| {
      self.get(*above)?.flat_parent_id()
    })
    .any(|above| self.skips_contents(above))
  }

  #[must_use]
  pub fn effective_containment_text(&self, id: crate::tree::document::NodeId) -> Option<String> {
    use stylo_traits::ToCss;
    let style = self.get(id)?.computed_style()?;
    let contain = effective_containment(
      *style.get_contain(),
      *style.get_content_visibility(),
      false,
      *style.get_container_type(),
    );
    Some(contain.to_css_string())
  }
}

pub(crate) fn establishes_absolute_containing_block(node: &Node, style: &ComputedValues) -> bool {
  if generates_no_box(style) {
    return false;
  }
  *style.get_box().get_position() != PositionProperty::Static
    || node.arenas().top_layer().places_against_viewport(node.id())
    || style
      .get_box()
      .will_change
      .bits
      .intersects(WillChangeBits::POSITION)
    || establishes_fixed_containing_block(node, style)
}

pub(crate) fn box_parent(node: &Node) -> Option<&Node> {
  let mut current = node.flat_parent()?;
  loop {
    let style = StyleView::try_of(current)?;
    if !generates_no_box(style.values()) {
      return Some(current);
    }
    current = current.flat_parent()?;
  }
}

pub(crate) fn resolve_position(node: &Node, style: &ComputedValues) -> PositionProperty {
  if generates_no_box(style) {
    return PositionProperty::Static;
  }
  if node.arenas().top_layer().places_against_viewport(node.id()) {
    return PositionProperty::Fixed;
  }
  let parent_establishes = |fixed: bool| {
    box_parent(node).is_some_and(|parent| {
      StyleView::try_of(parent).is_some_and(|parent_style| {
        if fixed {
          establishes_fixed_containing_block(parent, parent_style.values())
        } else {
          establishes_absolute_containing_block(parent, parent_style.values())
        }
      })
    })
  };
  match *style.get_box().get_position() {
    computed @ (PositionProperty::Static
    | PositionProperty::Relative
    | PositionProperty::Sticky) => computed,
    PositionProperty::Absolute => {
      if parent_establishes(false) {
        PositionProperty::Absolute
      } else {
        PositionProperty::Fixed
      }
    }
    PositionProperty::Fixed => {
      if parent_establishes(true) {
        PositionProperty::Absolute
      } else {
        PositionProperty::Fixed
      }
    }
  }
}

pub(crate) struct StyleView<'dom> {
  node: &'dom Node,
  style: &'dom ComputedValues,
}

impl std::fmt::Debug for StyleView<'_> {
  fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    formatter
      .debug_tuple("StyleView")
      .field(&self.node.id())
      .finish()
  }
}

impl<'dom> StyleView<'dom> {
  pub(crate) fn try_of(node: &'dom Node) -> Option<Self> {
    Some(Self {
      node,
      style: node.layout_computed_style()?,
    })
  }

  pub(crate) fn of(node: &'dom Node) -> Self {
    Self::try_of(node).unwrap_or(Self {
      node,
      style: &super::ANONYMOUS_STYLE,
    })
  }

  pub(crate) const fn with_values(node: &'dom Node, style: &'dom ComputedValues) -> Self {
    Self { node, style }
  }

  pub(crate) fn values(&self) -> &'dom ComputedValues {
    self.style
  }

  pub(crate) fn display_mode(&self) -> DisplayMode {
    display_mode(self.node, *self.style.get_display())
  }
}

impl CoreStyle for StyleView<'_> {
  fn computed_values(&self) -> &ComputedValues {
    self.values()
  }

  fn position(&self) -> PositionProperty {
    resolve_position(self.node, self.values())
  }

  fn skips_contents(&self) -> bool {
    skips_contents(self.node, self.values())
  }

  fn natural_size(&self) -> Size<Option<f32>> {
    self.node.natural_size().dimensions()
  }

  fn contain_intrinsic_width(&self) -> ContainIntrinsicSize {
    committed_box::contain_intrinsic_width(self.node, self.values())
  }

  fn contain_intrinsic_height(&self) -> ContainIntrinsicSize {
    committed_box::contain_intrinsic_height(self.node, self.values())
  }

  #[inline]
  fn reads_percentage_basis(&self) -> bool {
    if self.node.views_own_layout_style(self.style) {
      self.node.layout_reads_percentage_basis()
    } else {
      reads_percentage_basis(self.node, self.style)
    }
  }
}

pub(crate) fn reads_percentage_basis(node: &Node, style: &ComputedValues) -> bool {
  super::paragraph::establishes_paragraph(display_mode(node, *style.get_display()))
    || crate::layout_engine::style::box_model_reads_percentage_basis(&StyleView::with_values(
      node, style,
    ))
}

impl FlexboxStyle for StyleView<'_> {}

impl GridStyle for StyleView<'_> {}

impl GridLanesStyle for StyleView<'_> {}

impl LinearStyle for StyleView<'_> {}

impl TextContainerStyle for StyleView<'_> {}

impl LynxTextStyle for StyleView<'_> {}

impl RelativeStyle for StyleView<'_> {}

struct ParagraphStyle<'a>(&'a ComputedValues);

impl CoreStyle for ParagraphStyle<'_> {
  fn computed_values(&self) -> &ComputedValues {
    self.0
  }
}

impl TextContainerStyle for ParagraphStyle<'_> {}

impl LynxTextStyle for ParagraphStyle<'_> {}

pub(crate) fn paragraph_limits_changed(old: &ComputedValues, new: &ComputedValues) -> bool {
  if old.custom_properties().non_inherited == new.custom_properties().non_inherited {
    return false;
  }

  let (old, new) = (ParagraphStyle(old), ParagraphStyle(new));
  old.text_maxline() != new.text_maxline() || old.text_maxlength() != new.text_maxlength()
}

pub(crate) fn inline_truncation_changed(old: &ComputedValues, new: &ComputedValues) -> bool {
  if old.custom_properties().non_inherited == new.custom_properties().non_inherited {
    return false;
  }

  let (old, new) = (ParagraphStyle(old), ParagraphStyle(new));
  old.is_inline_truncation() != new.is_inline_truncation()
}

pub(crate) fn converts_tail_color(style: &ComputedValues) -> bool {
  ParagraphStyle(style).tail_color_convert()
}

pub(crate) struct TextRunView<'dom> {
  run: &'dom ComputedValues,
}

impl std::fmt::Debug for TextRunView<'_> {
  fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    formatter.write_str("TextRunView")
  }
}

impl<'dom> TextRunView<'dom> {
  pub(crate) const fn from_values(run: &'dom ComputedValues) -> Self {
    Self { run }
  }

  pub(crate) fn of(node: &'dom Node) -> Self {
    Self {
      run: inline_style_of(node),
    }
  }
}

impl TextRunStyle for TextRunView<'_> {
  fn computed_text_values(&self) -> Option<&ComputedValues> {
    Some(self.run)
  }
}

pub(crate) fn inline_style_of(node: &Node) -> &ComputedValues {
  debug_assert!(node.is_text_node(), "text style requires a text node");
  node
    .flat_parent()
    .and_then(Node::layout_computed_style)
    .unwrap_or(&super::ANONYMOUS_STYLE)
}

#[cfg(test)]
mod tests {
  use core::mem::size_of;

  use crate::layout_engine::style::Display;

  use super::{DisplayMode, StyleView, TextRunView, mode_of};
  use crate::tree::custom::UsedDisplay;

  #[test]
  fn effective_containment_reads_contain_content_visibility_and_container_type() {
    let mut doc = crate::test_common::Doc::new();
    let elements = [
      "contain: paint",
      "content-visibility: hidden",
      "container-type: inline-size",
      "",
    ]
    .map(|style| {
      let element = doc.el(doc.root, "view");
      doc.set_inline(element, style);
      element
    });
    doc.flush();
    let text = |id| doc.dom.effective_containment_text(id).expect("styled");
    assert_eq!(text(elements[0]), "paint");
    assert!(
      text(elements[1]).contains("layout") || text(elements[1]) == "strict",
      "{}",
      text(elements[1])
    );
    assert!(
      text(elements[2]).contains("layout"),
      "{}",
      text(elements[2])
    );
    assert_eq!(text(elements[3]), "none");
  }

  #[test]
  fn supported_lynx_displays_map_to_layout_modes() {
    assert_eq!(mode_of(Display::None, false), DisplayMode::None);
    assert_eq!(mode_of(Display::Contents, false), DisplayMode::Contents);
    assert_eq!(mode_of(Display::Flex, false), DisplayMode::Flex);
    assert_eq!(mode_of(Display::Grid, false), DisplayMode::Grid);
    assert_eq!(mode_of(Display::GridLanes, false), DisplayMode::GridLanes);
    assert_eq!(mode_of(Display::Linear, false), DisplayMode::Linear);
    assert_eq!(mode_of(Display::LynxRelative, false), DisplayMode::Relative);
    assert_eq!(mode_of(Display::Block, false), DisplayMode::BlockFlow);
    assert_eq!(mode_of(Display::Inline, false), DisplayMode::BlockFlow);
  }

  #[test]
  fn a_lynx_text_element_is_a_paragraph_under_every_display_but_none_and_contents() {
    assert_eq!(mode_of(Display::None, true), DisplayMode::None);
    assert_eq!(mode_of(Display::Contents, true), DisplayMode::Contents);
    for display in [
      Display::Flex,
      Display::Grid,
      Display::GridLanes,
      Display::Linear,
      Display::LynxRelative,
      Display::Block,
      Display::Inline,
    ] {
      assert_eq!(mode_of(display, true), DisplayMode::Text, "{display:?}");
    }
  }

  #[test]
  fn a_used_display_rule_keeps_none_contents_and_its_list_and_replaces_the_rest() {
    let rule = UsedDisplay {
      keeps: &[Display::Grid],
      otherwise: Display::Linear,
    };
    for (computed, used) in [
      (Display::None, Display::None),
      (Display::Contents, Display::Contents),
      (Display::Grid, Display::Grid),
      (Display::Flex, Display::Linear),
      (Display::GridLanes, Display::Linear),
      (Display::LynxRelative, Display::Linear),
      (Display::Block, Display::Linear),
      (Display::Inline, Display::Linear),
    ] {
      assert_eq!(rule.of(computed), used, "{computed:?}");
    }
  }

  #[test]
  fn post_flush_style_views_stay_within_their_expected_footprint() {
    let word = size_of::<usize>();
    assert_eq!(size_of::<StyleView<'static>>(), 2 * word);
    assert_eq!(size_of::<TextRunView<'static>>(), word);
  }
}

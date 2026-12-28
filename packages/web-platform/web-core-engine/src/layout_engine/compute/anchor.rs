// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-anchor-position-1's anchor functions — `anchor()` (§3.2) and
//! `anchor-size()` (§5.1) — and the per-option geometry of an
//! anchor-positioned box ([`AnchoredGeometry`]).
//!
//! The computed style keeps the functions, and resolving them is layout's
//! job. They are resolvable only for an absolutely positioned box with a
//! target anchor; otherwise the fallback applies, and without one the
//! declaration is invalid at computed-value time. Every resolver in
//! [`super::util`] therefore handles them as unresolvable: a value that
//! reaches a resolver still carrying a function is one no absolute pass
//! substituted, so the box is not one the functions resolve for.
//!
//! Invalid at computed-value time is approximated as the property's *initial*
//! value, which is what it computes to for these non-inherited properties. The
//! approximation is that it is decided at layout time, per box, rather than
//! being visible in the computed value.
//!
//! Physical axes only: the patched stylo disables `writing-mode`, so every box is
//! `horizontal-tb` and only `direction` distinguishes inline-start from
//! inline-end.

use smallvec::SmallVec;
use stylo::logical_geometry::{PhysicalAxis, PhysicalSide};
use stylo::values::computed::position::AnchorSide;
use stylo::values::computed::{
  Inset, Length, LengthPercentage, Margin, MaxSize, Size as StyleSize, ToComputedValue,
};
use stylo::values::generics::length::{AnchorSizeKeyword, GenericAnchorSizeFunction};
use stylo::values::generics::position::{
  AnchorSideKeyword, GenericAnchorFunction, GenericAnchorSide, TreeScoped,
};
use stylo::values::generics::{NonNegative, Optional};
use stylo::values::specified::align::AlignFlags;
use stylo::values::specified::calc::{CalcNode as SpecifiedCalcNode, Leaf as SpecifiedLeaf};
use stylo::values::specified::length::NoCalcLength;
use stylo::values::{DashedIdent, specified};

use super::anchor_area::{
  AreaKeywords, area_default_alignment, position_area_carried, position_area_region,
};
use super::{AbsoluteContainingBlock, AbsolutePlacement, AxisAlignment};
use crate::layout_engine::geometry::{Edges, Point, Rect, Size};
use crate::layout_engine::style::{CoreStyle, direction};
use crate::layout_engine::tree::{AnchorSpec, LayoutTree};

#[must_use]
pub(super) fn anchor_size_axis(
  keyword: AnchorSizeKeyword,
  property_axis: PhysicalAxis,
) -> PhysicalAxis {
  match keyword {
    AnchorSizeKeyword::None => property_axis,
    AnchorSizeKeyword::Width | AnchorSizeKeyword::Inline | AnchorSizeKeyword::SelfInline => {
      PhysicalAxis::Horizontal
    }
    AnchorSizeKeyword::Height | AnchorSizeKeyword::Block | AnchorSizeKeyword::SelfBlock => {
      PhysicalAxis::Vertical
    }
  }
}

#[derive(Clone, Copy)]
pub(super) enum Property {
  Axis(PhysicalAxis),
  Inset(PhysicalSide),
}

impl Property {
  #[inline]
  fn axis(self) -> PhysicalAxis {
    match self {
      Self::Axis(axis) => axis,
      Self::Inset(PhysicalSide::Left | PhysicalSide::Right) => PhysicalAxis::Horizontal,
      Self::Inset(PhysicalSide::Top | PhysicalSide::Bottom) => PhysicalAxis::Vertical,
    }
  }
}

#[derive(Clone, Copy)]
pub(super) enum EdgeSide {
  Keyword(AnchorSideKeyword),
  Fraction(f32),
}

impl EdgeSide {
  fn of(side: AnchorSide) -> Self {
    match side {
      GenericAnchorSide::Keyword(keyword) => Self::Keyword(keyword),
      GenericAnchorSide::Percentage(percentage) => Self::Fraction(percentage.0),
    }
  }
}

pub(super) trait Anchors {
  fn size(&mut self, name: &TreeScoped<DashedIdent>, axis: PhysicalAxis) -> Option<f32>;

  fn inset(
    &mut self,
    name: &TreeScoped<DashedIdent>,
    side: EdgeSide,
    property: PhysicalSide,
  ) -> Option<f32>;
}

pub(super) struct Unresolvable;

impl Anchors for Unresolvable {
  #[inline]
  fn size(&mut self, _name: &TreeScoped<DashedIdent>, _axis: PhysicalAxis) -> Option<f32> {
    None
  }

  #[inline]
  fn inset(
    &mut self,
    _name: &TreeScoped<DashedIdent>,
    _side: EdgeSide,
    _property: PhysicalSide,
  ) -> Option<f32> {
    None
  }
}

#[inline]
fn spec_of(name: &TreeScoped<DashedIdent>) -> AnchorSpec<'_> {
  if name.value.0.is_empty() {
    AnchorSpec::Default
  } else {
    AnchorSpec::Named(name)
  }
}

#[derive(Debug, Default)]
pub(super) struct AnchorMemo {
  rects: SmallVec<[MemoRect; 4]>,
}

type MemoRect = (usize, Option<TreeScoped<DashedIdent>>, Option<Rect<f32>>);

impl AnchorMemo {
  fn rect<T: LayoutTree>(
    &mut self,
    tree: &T,
    state: &T::State,
    node: T::NodeId,
    option: usize,
    spec: AnchorSpec<'_>,
  ) -> Option<Rect<f32>> {
    let name = match spec {
      AnchorSpec::Default => None,
      AnchorSpec::Named(name) => Some(name),
    };
    if let Some((.., known)) = self
      .rects
      .iter()
      .find(|(asked, asked_name, _)| *asked == option && asked_name.as_ref() == name)
    {
      return *known;
    }
    let rect = tree.anchor_rect(state, node, option, spec);
    debug_assert!(
      rect.is_none_or(|rect| rect.size.width.is_finite()
        && rect.size.height.is_finite()
        && rect.size.width >= 0.0
        && rect.size.height >= 0.0
        && rect.origin.x.is_finite()
        && rect.origin.y.is_finite()),
      "an anchor's border box must be finite with a non-negative size"
    );
    self.rects.push((option, name.cloned(), rect));
    rect
  }
}

#[allow(
  clippy::struct_excessive_bools,
  reason = "two directions and two facts about the default anchor, not a state machine"
)]
struct HostAnchors<'a, T: LayoutTree> {
  tree: &'a T,
  state: &'a T::State,
  node: T::NodeId,
  option: usize,
  memo: &'a mut AnchorMemo,
  origin: Point<f32>,
  containing_size: Size<f32>,
  containing_rtl: bool,
  self_rtl: bool,
  has_default_anchor: bool,
  references_default_anchor: bool,
  compensates: Size<bool>,
}

impl<T: LayoutTree> HostAnchors<'_, T> {
  fn rect(&mut self, spec: AnchorSpec<'_>) -> Option<Rect<f32>> {
    if spec == AnchorSpec::Default {
      self.references_default_anchor = true;
    }
    let rect = self
      .memo
      .rect(self.tree, self.state, self.node, self.option, spec)?;
    Some(rect.translate(Point::new(-self.origin.x, -self.origin.y)))
  }
}

impl<T: LayoutTree> Anchors for HostAnchors<'_, T> {
  fn size(&mut self, name: &TreeScoped<DashedIdent>, axis: PhysicalAxis) -> Option<f32> {
    let rect = self.rect(spec_of(name))?;
    Some(match axis {
      PhysicalAxis::Horizontal => rect.size.width,
      PhysicalAxis::Vertical => rect.size.height,
    })
  }

  fn inset(
    &mut self,
    name: &TreeScoped<DashedIdent>,
    side: EdgeSide,
    property: PhysicalSide,
  ) -> Option<f32> {
    let horizontal = matches!(property, PhysicalSide::Left | PhysicalSide::Right);
    if let EdgeSide::Keyword(keyword) = side {
      let matching = match keyword {
        AnchorSideKeyword::Left | AnchorSideKeyword::Right => horizontal,
        AnchorSideKeyword::Top | AnchorSideKeyword::Bottom => !horizontal,
        _ => true,
      };
      if !matching {
        return None;
      }
    }
    let spec = spec_of(name);
    let rect = self.rect(spec)?;
    let (low, high) = if horizontal {
      (rect.origin.x, rect.origin.x + rect.size.width)
    } else {
      (rect.origin.y, rect.origin.y + rect.size.height)
    };
    let start_end = |rtl: bool| {
      if horizontal && rtl {
        (high, low)
      } else {
        (low, high)
      }
    };
    let starts_low = matches!(property, PhysicalSide::Left | PhysicalSide::Top);
    let edge = match side {
      EdgeSide::Keyword(AnchorSideKeyword::Inside) => {
        if starts_low {
          low
        } else {
          high
        }
      }
      EdgeSide::Keyword(AnchorSideKeyword::Outside) => {
        if starts_low {
          high
        } else {
          low
        }
      }
      EdgeSide::Keyword(AnchorSideKeyword::Left | AnchorSideKeyword::Top) => low,
      EdgeSide::Keyword(AnchorSideKeyword::Right | AnchorSideKeyword::Bottom) => high,
      EdgeSide::Keyword(AnchorSideKeyword::Start) => start_end(self.containing_rtl).0,
      EdgeSide::Keyword(AnchorSideKeyword::End) => start_end(self.containing_rtl).1,
      EdgeSide::Keyword(AnchorSideKeyword::SelfStart) => start_end(self.self_rtl).0,
      EdgeSide::Keyword(AnchorSideKeyword::SelfEnd) => start_end(self.self_rtl).1,
      EdgeSide::Keyword(AnchorSideKeyword::Center) => {
        let (start, end) = start_end(self.containing_rtl);
        start + 0.5 * (end - start)
      }
      EdgeSide::Fraction(fraction) => {
        let (start, end) = start_end(self.containing_rtl);
        start + fraction * (end - start)
      }
    };
    let axis = if horizontal {
      PhysicalAxis::Horizontal
    } else {
      PhysicalAxis::Vertical
    };
    if self.has_default_anchor {
      let compensates = match axis {
        PhysicalAxis::Horizontal => &mut self.compensates.width,
        PhysicalAxis::Vertical => &mut self.compensates.height,
      };
      if !*compensates {
        *compensates = match spec {
          AnchorSpec::Default => true,
          AnchorSpec::Named(name) => {
            self
              .tree
              .anchor_scrolls_with_default(self.state, self.node, self.option, name, axis)
          }
        };
      }
    }
    Some(match property {
      PhysicalSide::Left | PhysicalSide::Top => edge,
      PhysicalSide::Right => self.containing_size.width - edge,
      PhysicalSide::Bottom => self.containing_size.height - edge,
    })
  }
}

enum Outcome<'a, V> {
  Resolved(f32),
  Fallback(&'a V),
  Invalid,
}

#[inline]
fn settle<V>(resolved: Option<f32>, fallback: &Optional<V>) -> Outcome<'_, V> {
  match (resolved, fallback) {
    (Some(value), _) => Outcome::Resolved(value),
    (None, Optional::Some(fallback)) => Outcome::Fallback(fallback),
    (None, Optional::None) => Outcome::Invalid,
  }
}

fn size_outcome<'a, V>(
  function: &'a GenericAnchorSizeFunction<V>,
  property: Property,
  anchors: &mut impl Anchors,
) -> Outcome<'a, V> {
  let resolved = anchors.size(
    &function.target_element,
    anchor_size_axis(function.size, property.axis()),
  );
  settle(resolved, &function.fallback)
}

fn inset_outcome<'a, P, V>(
  function: &'a GenericAnchorFunction<P, V>,
  side: Option<EdgeSide>,
  property: Property,
  anchors: &mut impl Anchors,
) -> Outcome<'a, V> {
  let resolved = match (property, side) {
    (Property::Inset(property), Some(side)) => {
      anchors.inset(&function.target_element, side, property)
    }
    _ => None,
  };
  settle(resolved, &function.fallback)
}

#[inline]
fn length(px: f32) -> LengthPercentage {
  LengthPercentage::new_length(Length::new(px))
}

fn substitute_calc(
  value: &LengthPercentage,
  property: Property,
  anchors: &mut impl Anchors,
) -> Option<LengthPercentage> {
  let specified::LengthPercentage::Calc(calc) =
    specified::LengthPercentage::from_computed_value(value)
  else {
    return Some(value.clone());
  };
  let mut numeric = calc.0;
  substitute_node(&mut numeric.node, property, anchors).ok()?;
  let substituted = specified::CalcLengthPercentage(numeric).compute_without_context();
  debug_assert!(
    substituted.is_some(),
    "a computed calc() rebuilt without anchor functions has only absolute leaves"
  );
  substituted
}

fn calc_side(side: &GenericAnchorSide<Box<SpecifiedCalcNode>>) -> Option<EdgeSide> {
  match side {
    GenericAnchorSide::Keyword(keyword) => Some(EdgeSide::Keyword(*keyword)),
    GenericAnchorSide::Percentage(node) => match node.resolve() {
      Ok(SpecifiedLeaf::Percentage(percentage)) => Some(EdgeSide::Fraction(percentage.get())),
      _ => None,
    },
  }
}

fn substitute_node(
  node: &mut SpecifiedCalcNode,
  property: Property,
  anchors: &mut impl Anchors,
) -> Result<(), ()> {
  let fallback_node = |fallback: &SpecifiedCalcNode, anchors: &mut _| {
    let mut fallback = fallback.clone();
    substitute_node(&mut fallback, property, anchors)?;
    Ok(Some(fallback))
  };
  node.map_node(|node| match node {
    SpecifiedCalcNode::AnchorSize(function) => match size_outcome(function, property, anchors) {
      Outcome::Resolved(size) => Ok(Some(SpecifiedCalcNode::Leaf(SpecifiedLeaf::Length(
        NoCalcLength::from_px(size),
      )))),
      Outcome::Fallback(fallback) => fallback_node(&fallback.node, anchors),
      Outcome::Invalid => Err(()),
    },
    SpecifiedCalcNode::Anchor(function) => {
      let side = calc_side(&function.side);
      match inset_outcome(function, side, property, anchors) {
        Outcome::Resolved(inset) => Ok(Some(SpecifiedCalcNode::Leaf(SpecifiedLeaf::Length(
          NoCalcLength::from_px(inset),
        )))),
        Outcome::Fallback(fallback) => fallback_node(&fallback.node, anchors),
        Outcome::Invalid => Err(()),
      }
    }
    _ => Ok(None),
  })
}

pub(super) fn substitute_style_size(
  value: &StyleSize,
  property: Property,
  anchors: &mut impl Anchors,
) -> StyleSize {
  match value {
    StyleSize::AnchorSizeFunction(function) => match size_outcome(function, property, anchors) {
      Outcome::Resolved(size) => StyleSize::LengthPercentage(NonNegative(length(size))),
      Outcome::Fallback(fallback) => substitute_style_size(fallback, property, anchors),
      Outcome::Invalid => StyleSize::Auto,
    },
    StyleSize::AnchorContainingCalcFunction(calc) => substitute_calc(&calc.0, property, anchors)
      .map_or(StyleSize::Auto, |value| {
        StyleSize::LengthPercentage(NonNegative(value))
      }),
    other => other.clone(),
  }
}

pub(super) fn substitute_max_size(
  value: &MaxSize,
  property: Property,
  anchors: &mut impl Anchors,
) -> MaxSize {
  match value {
    MaxSize::AnchorSizeFunction(function) => match size_outcome(function, property, anchors) {
      Outcome::Resolved(size) => MaxSize::LengthPercentage(NonNegative(length(size))),
      Outcome::Fallback(fallback) => substitute_max_size(fallback, property, anchors),
      Outcome::Invalid => MaxSize::None,
    },
    MaxSize::AnchorContainingCalcFunction(calc) => substitute_calc(&calc.0, property, anchors)
      .map_or(MaxSize::None, |value| {
        MaxSize::LengthPercentage(NonNegative(value))
      }),
    other => other.clone(),
  }
}

pub(super) fn substitute_margin(
  value: &Margin,
  property: Property,
  anchors: &mut impl Anchors,
) -> Margin {
  match value {
    Margin::AnchorSizeFunction(function) => match size_outcome(function, property, anchors) {
      Outcome::Resolved(size) => Margin::LengthPercentage(length(size)),
      Outcome::Fallback(fallback) => substitute_margin(fallback, property, anchors),
      Outcome::Invalid => Margin::LengthPercentage(length(0.0)),
    },
    Margin::AnchorContainingCalcFunction(calc) => Margin::LengthPercentage(
      substitute_calc(calc, property, anchors).unwrap_or_else(|| length(0.0)),
    ),
    other => other.clone(),
  }
}

pub(super) fn substitute_inset(
  value: &Inset,
  property: Property,
  anchors: &mut impl Anchors,
) -> Inset {
  match value {
    Inset::AnchorSizeFunction(function) => match size_outcome(function, property, anchors) {
      Outcome::Resolved(size) => Inset::LengthPercentage(length(size)),
      Outcome::Fallback(fallback) => substitute_inset(fallback, property, anchors),
      Outcome::Invalid => Inset::Auto,
    },
    Inset::AnchorFunction(function) => {
      let side = Some(EdgeSide::of(function.side));
      match inset_outcome(function, side, property, anchors) {
        Outcome::Resolved(inset) => Inset::LengthPercentage(length(inset)),
        Outcome::Fallback(fallback) => substitute_inset(fallback, property, anchors),
        Outcome::Invalid => Inset::Auto,
      }
    }
    Inset::AnchorContainingCalcFunction(calc) => {
      substitute_calc(calc, property, anchors).map_or(Inset::Auto, Inset::LengthPercentage)
    }
    other => other.clone(),
  }
}

const ANY_PROPERTY: Property = Property::Axis(PhysicalAxis::Horizontal);

#[inline]
pub(super) fn unresolvable_style_size(value: &StyleSize) -> StyleSize {
  substitute_style_size(value, ANY_PROPERTY, &mut Unresolvable)
}

#[inline]
pub(super) fn unresolvable_max_size(value: &MaxSize) -> MaxSize {
  substitute_max_size(value, ANY_PROPERTY, &mut Unresolvable)
}

#[inline]
pub(super) fn unresolvable_margin(value: &Margin) -> Margin {
  substitute_margin(value, ANY_PROPERTY, &mut Unresolvable)
}

#[inline]
pub(super) fn unresolvable_inset(value: &Inset) -> Inset {
  substitute_inset(value, ANY_PROPERTY, &mut Unresolvable)
}

#[inline]
fn is_anchor_size(value: &StyleSize) -> bool {
  matches!(
    value,
    StyleSize::AnchorSizeFunction(_) | StyleSize::AnchorContainingCalcFunction(_)
  )
}

#[inline]
fn is_anchor_max_size(value: &MaxSize) -> bool {
  matches!(
    value,
    MaxSize::AnchorSizeFunction(_) | MaxSize::AnchorContainingCalcFunction(_)
  )
}

#[inline]
fn is_anchor_margin(value: &Margin) -> bool {
  matches!(
    value,
    Margin::AnchorSizeFunction(_) | Margin::AnchorContainingCalcFunction(_)
  )
}

#[inline]
pub(super) fn is_anchor_inset(value: &Inset) -> bool {
  matches!(
    value,
    Inset::AnchorFunction(_)
      | Inset::AnchorSizeFunction(_)
      | Inset::AnchorContainingCalcFunction(_)
  )
}

#[inline]
pub fn uses_anchor_positioning(style: &impl CoreStyle) -> bool {
  let size = style.size();
  let min_size = style.min_size();
  let max_size = style.max_size();
  let margin = style.margin();
  let inset = style.inset();
  is_anchor_size(size.width)
    || is_anchor_size(size.height)
    || is_anchor_size(min_size.width)
    || is_anchor_size(min_size.height)
    || is_anchor_max_size(max_size.width)
    || is_anchor_max_size(max_size.height)
    || is_anchor_margin(margin.left)
    || is_anchor_margin(margin.right)
    || is_anchor_margin(margin.top)
    || is_anchor_margin(margin.bottom)
    || is_anchor_inset(inset.left)
    || is_anchor_inset(inset.right)
    || is_anchor_inset(inset.top)
    || is_anchor_inset(inset.bottom)
    || !style.position_area().is_none()
    || style.justify_self().0.value() == AlignFlags::ANCHOR_CENTER
    || style.align_self().0.value() == AlignFlags::ANCHOR_CENTER
    || style.names_position_anchor()
}

pub(super) struct GeometryValues<'a> {
  pub(super) size: Size<&'a StyleSize>,
  pub(super) min_size: Size<&'a StyleSize>,
  pub(super) max_size: Size<&'a MaxSize>,
  pub(super) margin: Edges<&'a Margin>,
  pub(super) inset: Edges<&'a Inset>,
}

impl<'a> GeometryValues<'a> {
  #[inline]
  pub(super) fn of<S: CoreStyle>(style: &'a S) -> Self {
    Self {
      size: style.size(),
      min_size: style.min_size(),
      max_size: style.max_size(),
      margin: style.margin(),
      inset: style.inset(),
    }
  }
}

pub(super) struct AnchoredGeometry {
  size: Size<StyleSize>,
  min_size: Size<StyleSize>,
  max_size: Size<MaxSize>,
  margin: Edges<Margin>,
  inset: Edges<Inset>,
  pub(super) placement: AbsolutePlacement,
  pub(super) default_anchor_missing: bool,
  pub(super) compensates: Size<bool>,
  pub(super) carried: Edges<bool>,
}

impl AnchoredGeometry {
  #[allow(
    clippy::too_many_lines,
    reason = "one ordered pass over §3.1, §3.2, §4 and §5; splitting it scatters the order"
  )]
  #[allow(
    clippy::too_many_arguments,
    reason = "the absolute pass's inputs plus the option and its memo"
  )]
  pub(super) fn resolve<T: LayoutTree>(
    tree: &T,
    state: &T::State,
    node: T::NodeId,
    base: &impl CoreStyle,
    base_uses: bool,
    style: &impl CoreStyle,
    option: usize,
    containing_block: &AbsoluteContainingBlock,
    memo: &mut AnchorMemo,
  ) -> Option<Self> {
    if option == 0 && !base_uses {
      return None;
    }
    let self_rtl = base.direction() == direction::T::Rtl;
    let containing_rtl = containing_block.rtl;

    let default_rect = memo
      .rect(tree, state, node, option, AnchorSpec::Default)
      .map(|rect| {
        rect.translate(Point::new(
          -containing_block.origin.x,
          -containing_block.origin.y,
        ))
      });
    let has_default_anchor = default_rect.is_some();

    let scrollable = match default_rect {
      Some(_) if containing_block.is_padding_box => {
        let scrollable = containing_block.scrollable;
        debug_assert!(
          scrollable.is_none_or(|scrollable| scrollable.width >= containing_block.size.width
            && scrollable.height >= containing_block.size.height),
          "a scrollable containing block is never smaller than the padding box"
        );
        scrollable
      }
      _ => None,
    };
    let pre_modification = Rect::new(Point::ZERO, scrollable.unwrap_or(containing_block.size));
    let original = scrollable.map_or_else(
      || containing_block.original(),
      |size| Rect::new(Point::ZERO, size),
    );

    let position_area = style.position_area();
    let area_keywords = (!position_area.is_none())
      .then(|| AreaKeywords::physical(position_area, containing_rtl, self_rtl));
    let (area, area_keywords) = match (area_keywords, default_rect) {
      (Some(keywords), Some(anchor)) => (
        position_area_region(keywords, pre_modification, anchor),
        Some(keywords),
      ),
      _ => (pre_modification, None),
    };

    let mut anchors = HostAnchors {
      tree,
      state,
      node,
      option,
      memo,
      origin: Point::new(
        containing_block.origin.x + area.origin.x,
        containing_block.origin.y + area.origin.y,
      ),
      containing_size: area.size,
      containing_rtl,
      self_rtl,
      has_default_anchor,
      references_default_anchor: !position_area.is_none(),
      compensates: Size::new(false, false),
    };
    let (horizontal, vertical) = (
      Property::Axis(PhysicalAxis::Horizontal),
      Property::Axis(PhysicalAxis::Vertical),
    );
    let raw_size = style.size();
    let raw_min = style.min_size();
    let raw_max = style.max_size();
    let raw_margin = style.margin();
    let raw_inset = style.inset();
    let mut geometry = Self {
      size: Size::new(
        substitute_style_size(raw_size.width, horizontal, &mut anchors),
        substitute_style_size(raw_size.height, vertical, &mut anchors),
      ),
      min_size: Size::new(
        substitute_style_size(raw_min.width, horizontal, &mut anchors),
        substitute_style_size(raw_min.height, vertical, &mut anchors),
      ),
      max_size: Size::new(
        substitute_max_size(raw_max.width, horizontal, &mut anchors),
        substitute_max_size(raw_max.height, vertical, &mut anchors),
      ),
      margin: Edges {
        left: substitute_margin(raw_margin.left, horizontal, &mut anchors),
        right: substitute_margin(raw_margin.right, horizontal, &mut anchors),
        top: substitute_margin(raw_margin.top, vertical, &mut anchors),
        bottom: substitute_margin(raw_margin.bottom, vertical, &mut anchors),
      },
      inset: {
        let mut substitute = |value: &Inset, side: PhysicalSide| {
          let compensates = anchors.compensates;
          let inset = substitute_inset(value, Property::Inset(side), &mut anchors);
          if matches!(inset, Inset::Auto) {
            anchors.compensates = compensates;
          }
          inset
        };
        Edges {
          left: substitute(raw_inset.left, PhysicalSide::Left),
          right: substitute(raw_inset.right, PhysicalSide::Right),
          top: substitute(raw_inset.top, PhysicalSide::Top),
          bottom: substitute(raw_inset.bottom, PhysicalSide::Bottom),
        }
      },
      placement: AbsolutePlacement {
        area,
        original,
        align: Size::new(
          authored_alignment(style.justify_self().0, containing_block),
          authored_alignment(style.align_self().0, containing_block),
        ),
        auto_inset: Edges {
          left: false,
          right: false,
          top: false,
          bottom: false,
        },
        sensitive: Size::new(false, false),
      },
      default_anchor_missing: false,
      compensates: Size::new(false, false),
      carried: Edges {
        left: false,
        right: false,
        top: false,
        bottom: false,
      },
    };
    let HostAnchors {
      mut references_default_anchor,
      mut compensates,
      ..
    } = anchors;
    let auto_inset = geometry
      .inset
      .as_ref()
      .map(|inset| matches!(inset, Inset::Auto));
    geometry.placement.auto_inset = auto_inset;
    let area_carried = match (area_keywords, default_rect) {
      (Some(keywords), Some(anchor)) => position_area_carried(keywords, pre_modification, anchor),
      _ => Edges {
        left: false,
        right: false,
        top: false,
        bottom: false,
      },
    };
    geometry.carried = Edges {
      left: !auto_inset.left || area_carried.left,
      right: !auto_inset.right || area_carried.right,
      top: !auto_inset.top || area_carried.top,
      bottom: !auto_inset.bottom || area_carried.bottom,
    };

    if let Some(keywords) = area_keywords {
      let align = &mut geometry.placement.align;
      if align.width.is_normal() {
        align.width.flags = area_default_alignment(
          keywords,
          PhysicalAxis::Horizontal,
          (auto_inset.left, auto_inset.right),
          containing_rtl,
        );
      }
      if align.height.is_normal() {
        align.height.flags = area_default_alignment(
          keywords,
          PhysicalAxis::Vertical,
          (auto_inset.top, auto_inset.bottom),
          containing_rtl,
        );
      }
      geometry.zero_auto_edges(PhysicalAxis::Horizontal);
      geometry.zero_auto_edges(PhysicalAxis::Vertical);
      compensates = Size::new(true, true);
    }

    for axis in [PhysicalAxis::Horizontal, PhysicalAxis::Vertical] {
      let alignment = match axis {
        PhysicalAxis::Horizontal => geometry.placement.align.width,
        PhysicalAxis::Vertical => geometry.placement.align.height,
      };
      if alignment.flags.value() != AlignFlags::ANCHOR_CENTER {
        continue;
      }
      references_default_anchor = true;
      let resolved = match default_rect {
        Some(anchor) => {
          geometry.zero_auto_edges(axis);
          match axis {
            PhysicalAxis::Horizontal => compensates.width = true,
            PhysicalAxis::Vertical => compensates.height = true,
          }
          let center = match axis {
            PhysicalAxis::Horizontal => anchor.origin.x + anchor.size.width / 2.0 - area.origin.x,
            PhysicalAxis::Vertical => anchor.origin.y + anchor.size.height / 2.0 - area.origin.y,
          };
          AxisAlignment {
            flags: alignment.flags,
            anchor_center: Some(center),
          }
        }
        None => AxisAlignment {
          flags: alignment.flags.with_value(AlignFlags::CENTER),
          anchor_center: None,
        },
      };
      match axis {
        PhysicalAxis::Horizontal => geometry.placement.align.width = resolved,
        PhysicalAxis::Vertical => geometry.placement.align.height = resolved,
      }
    }
    geometry.compensates = compensates;
    geometry.default_anchor_missing = references_default_anchor && !has_default_anchor;

    let base_size = base.size();
    let base_min = base.min_size();
    let base_max = base.max_size();
    let base_margin = base.margin();
    let mut sensitive = Size::new(
      *base_size.width != geometry.size.width
        || *base_min.width != geometry.min_size.width
        || *base_max.width != geometry.max_size.width
        || *base_margin.left != geometry.margin.left
        || *base_margin.right != geometry.margin.right,
      *base_size.height != geometry.size.height
        || *base_min.height != geometry.min_size.height
        || *base_max.height != geometry.max_size.height
        || *base_margin.top != geometry.margin.top
        || *base_margin.bottom != geometry.margin.bottom,
    );
    if super::util::used_aspect_ratio(base.aspect_ratio()).is_some()
      && (sensitive.width || sensitive.height)
    {
      sensitive = Size::new(true, true);
    }
    geometry.placement.sensitive = sensitive;
    Some(geometry)
  }

  fn zero_auto_edges(&mut self, axis: PhysicalAxis) {
    let zero_inset = |inset: &mut Inset| {
      if matches!(inset, Inset::Auto) {
        *inset = Inset::LengthPercentage(length(0.0));
      }
    };
    let zero_margin = |margin: &mut Margin| {
      if matches!(margin, Margin::Auto) {
        *margin = Margin::LengthPercentage(length(0.0));
      }
    };
    match axis {
      PhysicalAxis::Horizontal => {
        zero_inset(&mut self.inset.left);
        zero_inset(&mut self.inset.right);
        zero_margin(&mut self.margin.left);
        zero_margin(&mut self.margin.right);
      }
      PhysicalAxis::Vertical => {
        zero_inset(&mut self.inset.top);
        zero_inset(&mut self.inset.bottom);
        zero_margin(&mut self.margin.top);
        zero_margin(&mut self.margin.bottom);
      }
    }
  }

  #[inline]
  pub(super) fn values(&self) -> GeometryValues<'_> {
    GeometryValues {
      size: self.size.as_ref(),
      min_size: self.min_size.as_ref(),
      max_size: self.max_size.as_ref(),
      margin: self.margin.as_ref(),
      inset: self.inset.as_ref(),
    }
  }

  pub(super) fn sort_size(&self) -> Size<f32> {
    imcb_size_auto_zero(self.placement.area.size, self.inset.as_ref())
  }
}

pub(super) fn imcb_size_auto_zero(area: Size<f32>, inset: Edges<&Inset>) -> Size<f32> {
  let used =
    |inset: &Inset, basis: f32| super::util::resolve_inset(inset, Some(basis)).unwrap_or(0.0);
  Size::new(
    (area.width - used(inset.left, area.width) - used(inset.right, area.width)).max(0.0),
    (area.height - used(inset.top, area.height) - used(inset.bottom, area.height)).max(0.0),
  )
}

#[inline]
pub(super) fn authored_alignment(
  flags: AlignFlags,
  containing_block: &AbsoluteContainingBlock,
) -> AxisAlignment {
  if containing_block.honors_self_alignment || flags.value() == AlignFlags::ANCHOR_CENTER {
    AxisAlignment::of(flags)
  } else {
    AxisAlignment::NORMAL
  }
}

#[cfg(test)]
mod tests {
  use stylo::logical_geometry::PhysicalAxis::{Horizontal, Vertical};
  use stylo::values::generics::length::AnchorSizeKeyword;

  use super::anchor_size_axis;

  #[test]
  fn keywords_map_onto_physical_axes() {
    for property in [Horizontal, Vertical] {
      assert_eq!(
        anchor_size_axis(AnchorSizeKeyword::None, property),
        property
      );
      for keyword in [
        AnchorSizeKeyword::Width,
        AnchorSizeKeyword::Inline,
        AnchorSizeKeyword::SelfInline,
      ] {
        assert_eq!(anchor_size_axis(keyword, property), Horizontal);
      }
      for keyword in [
        AnchorSizeKeyword::Height,
        AnchorSizeKeyword::Block,
        AnchorSizeKeyword::SelfBlock,
      ] {
        assert_eq!(anchor_size_axis(keyword, property), Vertical);
      }
    }
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Shared styling-engine-free host for the unit tests of `layout_engine` and the
//! containment benchmark, which both include this file by path and name the
//! crate `web_core_engine`.

#![allow(
  dead_code,
  reason = "the benchmark uses a part of what the unit tests use"
)]

use std::cell::{Cell, RefCell};
use std::fmt;

use stylo::computed_values::{
  box_sizing, direction, flex_direction, flex_wrap, linear_direction, relative_center,
  relative_layout_once,
};
use stylo::typed_om::NumericBaseType;
use stylo::values::computed::length::{FitTolerance, NonNegativeLengthPercentageOrNormal};
use stylo::values::computed::length_percentage::{CalcNode, CalcPercentageLeaf, ComputedLeaf};
use stylo::values::computed::lynx_layout::{RelativeAlign, RelativeReference};
use stylo::values::computed::{
  AspectRatio, Au, BorderSideWidth, Contain, ContainIntrinsicSize, ContainerType,
  ContentDistribution, ContentVisibility, Display, FlexBasis, GridAutoFlow, GridLine,
  GridTemplateComponent, ImplicitGridTracks, Inset, ItemPlacement, JustifyItems, Length,
  LengthPercentage, Margin, MaxSize, NonNegativeLengthPercentage, NonNegativeNumber, Overflow,
  Percentage, PositionArea, PositionProperty, PositionTryOrder, Ratio, SelfAlignment,
  Size as StyleSize,
};
use stylo::values::generics::position::PreferredRatio;
use stylo::values::generics::{NonNegative, Optional, grid as generic_grid};
use stylo::values::specified::align::AlignFlags;
use stylo_traits::values::specified::AllowedNumericType;
use web_core_engine::layout_engine::compute::{
  LeafMeasureInput, LeafMetrics, NaturalSize, compute_cached_layout, compute_flexbox_layout,
  compute_grid_lanes_layout, compute_grid_layout, compute_leaf_layout,
  compute_leaf_layout_with_measurement_for_testing, compute_linear_layout, compute_relative_layout,
  compute_skipped_contents_size, hide_skipped_contents, hide_subtree,
};
use web_core_engine::layout_engine::geometry::{Edges, Line, Point, Rect, Size};
use web_core_engine::layout_engine::style::containment::effective_containment;
use web_core_engine::layout_engine::style::{
  CoreStyle, DashedIdent, FlexboxStyle, GridLanesStyle, GridStyle, LinearStyle, PhysicalAxis,
  RelativeStyle, TreeScoped,
};
use web_core_engine::layout_engine::tree::{
  AnchorOutcome, AnchorSpec, AvailableSpace, Layout, LayoutInput, LayoutOutput, LayoutSlot,
  LayoutTree, RequestedAxis,
};

pub(super) fn px(value: f32) -> LengthPercentage {
  LengthPercentage::new_length(Length::new(value))
}

pub(super) fn pct(fraction: f32) -> LengthPercentage {
  LengthPercentage::new_percent(Percentage(fraction))
}

pub(super) fn calc_lp(length: f32, percentage: f32) -> LengthPercentage {
  LengthPercentage::new_calc(
    CalcNode::Sum(
      vec![
        CalcNode::Leaf(ComputedLeaf::Length(Length::new(length))),
        CalcNode::Leaf(ComputedLeaf::Percentage(CalcPercentageLeaf::new(
          percentage,
          Optional::Some(NumericBaseType::Length),
        ))),
      ]
      .into(),
    ),
    AllowedNumericType::All,
  )
}

pub(super) fn npx(value: f32) -> NonNegativeLengthPercentage {
  NonNegative(px(value))
}

pub(super) fn npct(fraction: f32) -> NonNegativeLengthPercentage {
  NonNegative(pct(fraction))
}

pub(super) fn ncalc(length: f32, percentage: f32) -> NonNegativeLengthPercentage {
  NonNegative(calc_lp(length, percentage))
}

pub(super) fn nn(value: f32) -> NonNegativeNumber {
  NonNegativeNumber::from(value)
}

pub(super) fn size_auto() -> StyleSize {
  StyleSize::auto()
}

pub(super) fn size_px(value: f32) -> StyleSize {
  StyleSize::LengthPercentage(npx(value))
}

pub(super) fn size_pct(fraction: f32) -> StyleSize {
  StyleSize::LengthPercentage(npct(fraction))
}

pub(super) fn size_calc(length: f32, percentage: f32) -> StyleSize {
  StyleSize::LengthPercentage(ncalc(length, percentage))
}

pub(super) fn size_min_content() -> StyleSize {
  StyleSize::MinContent
}

pub(super) fn size_max_content() -> StyleSize {
  StyleSize::MaxContent
}

pub(super) fn size_fit_content_px(value: f32) -> StyleSize {
  StyleSize::FitContentFunction(npx(value))
}

pub(super) fn size_fit_content_pct(fraction: f32) -> StyleSize {
  StyleSize::FitContentFunction(npct(fraction))
}

pub(super) fn max_none() -> MaxSize {
  MaxSize::none()
}

pub(super) fn max_px(value: f32) -> MaxSize {
  MaxSize::LengthPercentage(npx(value))
}

pub(super) fn max_pct(fraction: f32) -> MaxSize {
  MaxSize::LengthPercentage(npct(fraction))
}

pub(super) fn max_min_content() -> MaxSize {
  MaxSize::MinContent
}

pub(super) fn max_max_content() -> MaxSize {
  MaxSize::MaxContent
}

pub(super) fn max_fit_content_px(value: f32) -> MaxSize {
  MaxSize::FitContentFunction(npx(value))
}

pub(super) fn margin_px(value: f32) -> Margin {
  Margin::LengthPercentage(px(value))
}

pub(super) fn margin_pct(fraction: f32) -> Margin {
  Margin::LengthPercentage(pct(fraction))
}

pub(super) fn margin_auto() -> Margin {
  Margin::Auto
}

pub(super) fn inset_auto() -> Inset {
  Inset::Auto
}

pub(super) fn inset_px(value: f32) -> Inset {
  Inset::LengthPercentage(px(value))
}

pub(super) fn inset_pct(fraction: f32) -> Inset {
  Inset::LengthPercentage(pct(fraction))
}

pub(super) fn border_px(value: f32) -> BorderSideWidth {
  BorderSideWidth(Au::from_f32_px(value))
}

pub(super) fn contain_intrinsic_px(value: f32) -> ContainIntrinsicSize {
  ContainIntrinsicSize::Length(NonNegative(Length::new(value)))
}

pub(super) fn contain_intrinsic_auto_px(value: f32) -> ContainIntrinsicSize {
  ContainIntrinsicSize::AutoLength(NonNegative(Length::new(value)))
}

pub(super) fn basis_auto() -> FlexBasis {
  FlexBasis::auto()
}

pub(super) fn basis_px(value: f32) -> FlexBasis {
  FlexBasis::Size(size_px(value))
}

pub(super) fn basis_pct(fraction: f32) -> FlexBasis {
  FlexBasis::Size(size_pct(fraction))
}

pub(super) fn basis_fit_content_px(value: f32) -> FlexBasis {
  FlexBasis::Size(size_fit_content_px(value))
}

pub(super) fn basis_content() -> FlexBasis {
  FlexBasis::Content
}

pub(super) fn gap_normal() -> NonNegativeLengthPercentageOrNormal {
  NonNegativeLengthPercentageOrNormal::Normal
}

pub(super) fn gap_px(value: f32) -> NonNegativeLengthPercentageOrNormal {
  NonNegativeLengthPercentageOrNormal::LengthPercentage(npx(value))
}

pub(super) fn gap_pct(fraction: f32) -> NonNegativeLengthPercentageOrNormal {
  NonNegativeLengthPercentageOrNormal::LengthPercentage(npct(fraction))
}

pub(super) fn ratio(value: f32) -> AspectRatio {
  AspectRatio {
    auto: false,
    ratio: PreferredRatio::Ratio(Ratio::new(value, 1.0)),
  }
}

pub(super) fn items(flags: AlignFlags) -> ItemPlacement {
  ItemPlacement(flags)
}

pub(super) fn self_align(flags: AlignFlags) -> SelfAlignment {
  SelfAlignment(flags)
}

pub(super) fn content(flags: AlignFlags) -> ContentDistribution {
  ContentDistribution::new(flags)
}

pub(super) fn justify_items(flags: AlignFlags) -> JustifyItems {
  let specified = stylo::values::specified::align::JustifyItems(ItemPlacement(flags));
  JustifyItems {
    specified,
    computed: specified,
  }
}

pub(super) const RELATIVE_NONE: i32 = -1;

pub(super) const RELATIVE_PARENT: i32 = 0;

pub(super) type TestTrack = generic_grid::TrackSize<LengthPercentage>;

pub(super) type TestTrackBreadth = generic_grid::TrackBreadth<LengthPercentage>;

pub(super) type TestTrackListValue = generic_grid::TrackListValue<LengthPercentage, i32>;

pub(super) type TestRepeatCount = generic_grid::RepeatCount<i32>;

pub(super) fn breadth_px(value: f32) -> TestTrackBreadth {
  generic_grid::TrackBreadth::Breadth(px(value))
}

pub(super) fn breadth_pct(fraction: f32) -> TestTrackBreadth {
  generic_grid::TrackBreadth::Breadth(pct(fraction))
}

pub(super) fn breadth_fr(value: f32) -> TestTrackBreadth {
  generic_grid::TrackBreadth::Flex(generic_grid::Flex(value))
}

pub(super) fn breadth_auto() -> TestTrackBreadth {
  generic_grid::TrackBreadth::Auto
}

pub(super) fn breadth_min_content() -> TestTrackBreadth {
  generic_grid::TrackBreadth::MinContent
}

pub(super) fn breadth_max_content() -> TestTrackBreadth {
  generic_grid::TrackBreadth::MaxContent
}

pub(super) fn track(breadth: TestTrackBreadth) -> TestTrack {
  generic_grid::TrackSize::Breadth(breadth)
}

pub(super) fn track_px(value: f32) -> TestTrack {
  track(breadth_px(value))
}

pub(super) fn track_pct(fraction: f32) -> TestTrack {
  track(breadth_pct(fraction))
}

pub(super) fn track_fr(value: f32) -> TestTrack {
  track(breadth_fr(value))
}

pub(super) fn track_auto() -> TestTrack {
  track(breadth_auto())
}

pub(super) fn track_min_content() -> TestTrack {
  track(breadth_min_content())
}

pub(super) fn track_max_content() -> TestTrack {
  track(breadth_max_content())
}

pub(super) fn track_minmax(min: TestTrackBreadth, max: TestTrackBreadth) -> TestTrack {
  generic_grid::TrackSize::Minmax(min, max)
}

pub(super) fn track_fit_content(limit: TestTrackBreadth) -> TestTrack {
  generic_grid::TrackSize::FitContent(limit)
}

pub(super) fn track_repeat(count: TestRepeatCount, tracks: Vec<TestTrack>) -> TestTrackListValue {
  generic_grid::TrackListValue::TrackRepeat(generic_grid::TrackRepeat {
    count,
    line_names: vec![stylo::OwnedSlice::default(); tracks.len() + 1].into(),
    track_sizes: tracks.into(),
  })
}

pub(super) fn template_values(
  values: Vec<TestTrackListValue>,
  auto_repeat_index: usize,
) -> GridTemplateComponent {
  let count = values.len();
  GridTemplateComponent::TrackList(Box::new(generic_grid::TrackList {
    auto_repeat_index,
    values: values.into(),
    line_names: vec![stylo::OwnedSlice::default(); count + 1].into(),
  }))
}

pub(super) fn track_list(tracks: Vec<TestTrack>) -> GridTemplateComponent {
  template_values(
    tracks
      .into_iter()
      .map(generic_grid::TrackListValue::TrackSize)
      .collect(),
    usize::MAX,
  )
}

pub(super) fn template_none() -> GridTemplateComponent {
  GridTemplateComponent::None
}

pub(super) fn implicit_tracks(tracks: Vec<TestTrack>) -> ImplicitGridTracks {
  generic_grid::ImplicitGridTracks(tracks.into())
}

pub(super) fn grid_line(line: i32) -> GridLine {
  GridLine {
    line_num: line,
    ..GridLine::auto()
  }
}

pub(super) fn grid_span(span: i32) -> GridLine {
  GridLine {
    line_num: span,
    is_span: true,
    ..GridLine::auto()
  }
}

pub(super) fn grid_auto_placement() -> GridLine {
  GridLine::auto()
}

pub(super) fn tolerance_normal() -> FitTolerance {
  FitTolerance::Normal
}

pub(super) fn tolerance_px(value: f32) -> FitTolerance {
  FitTolerance::LengthPercentage(npx(value))
}

pub(super) fn tolerance_pct(fraction: f32) -> FitTolerance {
  FitTolerance::LengthPercentage(npct(fraction))
}

pub(super) fn tolerance_infinite() -> FitTolerance {
  FitTolerance::Infinite
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TestDisplay {
  Flex,
  Grid,
  GridLanes,
  Linear,
  Relative,
  Leaf,
}

#[derive(Debug, Clone)]
pub(super) struct TestStyle {
  pub(super) display: Display,
  pub(super) position: PositionProperty,
  pub(super) inset: Edges<Inset>,
  pub(super) size: Size<StyleSize>,
  pub(super) min_size: Size<StyleSize>,
  pub(super) max_size: Size<MaxSize>,
  pub(super) aspect_ratio: AspectRatio,
  pub(super) natural_size: Size<Option<f32>>,
  pub(super) margin: Edges<Margin>,
  pub(super) padding: Edges<NonNegativeLengthPercentage>,
  pub(super) border: Edges<BorderSideWidth>,
  pub(super) overflow: Point<Overflow>,
  pub(super) box_sizing: box_sizing::T,
  pub(super) direction: direction::T,
  pub(super) linear_direction: linear_direction::T,
  pub(super) linear_weight_sum: NonNegativeNumber,
  pub(super) flex_direction: flex_direction::T,
  pub(super) flex_wrap: flex_wrap::T,
  pub(super) gap: Size<NonNegativeLengthPercentageOrNormal>,
  pub(super) align_content: ContentDistribution,
  pub(super) align_items: ItemPlacement,
  pub(super) justify_content: ContentDistribution,
  pub(super) flex_basis: FlexBasis,
  pub(super) flex_grow: NonNegativeNumber,
  pub(super) flex_shrink: NonNegativeNumber,
  pub(super) linear_weight: NonNegativeNumber,
  pub(super) align_self: SelfAlignment,
  pub(super) order: i32,
  pub(super) template_rows: GridTemplateComponent,
  pub(super) template_columns: GridTemplateComponent,
  pub(super) auto_rows: ImplicitGridTracks,
  pub(super) auto_columns: ImplicitGridTracks,
  pub(super) auto_flow: GridAutoFlow,
  pub(super) justify_items: JustifyItems,
  pub(super) grid_row: Line<GridLine>,
  pub(super) grid_column: Line<GridLine>,
  pub(super) justify_self: SelfAlignment,
  pub(super) position_area: PositionArea,
  pub(super) position_try_order: PositionTryOrder,
  pub(super) fit_tolerance: FitTolerance,
  pub(super) font_size: f32,
  pub(super) relative_layout_once: relative_layout_once::T,
  pub(super) relative_id: RelativeReference,
  pub(super) relative_align: Edges<RelativeAlign>,
  pub(super) relative_adjacent: Edges<RelativeReference>,
  pub(super) relative_center: relative_center::T,
  pub(super) containment: Contain,
  pub(super) container_type: ContainerType,
  pub(super) contain_intrinsic_width: ContainIntrinsicSize,
  pub(super) contain_intrinsic_height: ContainIntrinsicSize,
  pub(super) skips_contents: bool,
}

impl Default for TestStyle {
  fn default() -> Self {
    Self {
      display: Display::Flex,
      position: PositionProperty::Relative,
      inset: Edges::uniform(inset_auto()),
      size: Size::new(size_auto(), size_auto()),
      min_size: Size::new(size_auto(), size_auto()),
      max_size: Size::new(max_none(), max_none()),
      aspect_ratio: AspectRatio::auto(),
      natural_size: Size::NONE,
      margin: Edges::uniform(margin_px(0.0)),
      padding: Edges::uniform(npx(0.0)),
      border: Edges::uniform(border_px(0.0)),
      overflow: Point::new(Overflow::Visible, Overflow::Visible),
      box_sizing: box_sizing::T::ContentBox,
      direction: direction::T::Ltr,
      linear_direction: linear_direction::T::Column,
      linear_weight_sum: nn(0.0),
      flex_direction: flex_direction::T::Row,
      flex_wrap: flex_wrap::T::NOWRAP,
      gap: Size::new(gap_normal(), gap_normal()),
      align_content: ContentDistribution::normal(),
      align_items: ItemPlacement::normal(),
      justify_content: ContentDistribution::normal(),
      flex_basis: basis_auto(),
      flex_grow: nn(0.0),
      flex_shrink: nn(1.0),
      linear_weight: nn(0.0),
      align_self: SelfAlignment::auto(),
      order: 0,
      template_rows: template_none(),
      template_columns: template_none(),
      auto_rows: implicit_tracks(Vec::new()),
      auto_columns: implicit_tracks(Vec::new()),
      auto_flow: GridAutoFlow::ROW,
      justify_items: justify_items(AlignFlags::NORMAL),
      grid_row: Line::new(grid_auto_placement(), grid_auto_placement()),
      grid_column: Line::new(grid_auto_placement(), grid_auto_placement()),
      justify_self: SelfAlignment::auto(),
      position_area: PositionArea::none(),
      position_try_order: PositionTryOrder::normal(),
      fit_tolerance: tolerance_normal(),
      font_size: 16.0,
      relative_layout_once: relative_layout_once::T::True,
      relative_id: RELATIVE_NONE,
      relative_align: Edges::uniform(RELATIVE_NONE),
      relative_adjacent: Edges::uniform(RELATIVE_NONE),
      relative_center: relative_center::T::None,
      containment: Contain::empty(),
      container_type: ContainerType::NORMAL,
      contain_intrinsic_width: ContainIntrinsicSize::None,
      contain_intrinsic_height: ContainIntrinsicSize::None,
      skips_contents: false,
    }
  }
}

impl CoreStyle for TestStyle {
  fn display(&self) -> Display {
    self.display
  }

  fn has_position_try_fallbacks(&self) -> bool {
    true
  }

  fn position(&self) -> PositionProperty {
    self.position
  }

  fn inset(&self) -> Edges<&Inset> {
    self.inset.as_ref()
  }

  fn size(&self) -> Size<&StyleSize> {
    self.size.as_ref()
  }

  fn min_size(&self) -> Size<&StyleSize> {
    self.min_size.as_ref()
  }

  fn max_size(&self) -> Size<&MaxSize> {
    self.max_size.as_ref()
  }

  fn aspect_ratio(&self) -> AspectRatio {
    self.aspect_ratio
  }

  fn natural_size(&self) -> Size<Option<f32>> {
    self.natural_size
  }

  fn margin(&self) -> Edges<&Margin> {
    self.margin.as_ref()
  }

  fn padding(&self) -> Edges<&NonNegativeLengthPercentage> {
    self.padding.as_ref()
  }

  fn border(&self) -> Edges<BorderSideWidth> {
    self.border.clone()
  }

  fn overflow(&self) -> Point<Overflow> {
    self.overflow
  }

  fn box_sizing(&self) -> box_sizing::T {
    self.box_sizing
  }

  fn direction(&self) -> direction::T {
    self.direction
  }

  fn container_type(&self) -> ContainerType {
    self.container_type
  }

  fn containment(&self) -> Contain {
    effective_containment(
      self.containment,
      ContentVisibility::Visible,
      self.skips_contents,
      self.container_type,
    )
  }

  fn contain_intrinsic_width(&self) -> ContainIntrinsicSize {
    self.contain_intrinsic_width.clone()
  }

  fn contain_intrinsic_height(&self) -> ContainIntrinsicSize {
    self.contain_intrinsic_height.clone()
  }

  fn skips_contents(&self) -> bool {
    self.skips_contents
  }

  fn justify_content(&self) -> ContentDistribution {
    self.justify_content
  }

  fn align_items(&self) -> ItemPlacement {
    self.align_items
  }

  fn align_self(&self) -> SelfAlignment {
    self.align_self
  }

  fn justify_self(&self) -> SelfAlignment {
    self.justify_self
  }

  fn position_area(&self) -> PositionArea {
    self.position_area
  }

  fn position_try_order(&self) -> PositionTryOrder {
    self.position_try_order
  }

  fn order(&self) -> i32 {
    self.order
  }

  fn gap(&self) -> Size<&NonNegativeLengthPercentageOrNormal> {
    self.gap.as_ref()
  }

  fn align_content(&self) -> ContentDistribution {
    self.align_content
  }
}

impl FlexboxStyle for TestStyle {
  fn flex_direction(&self) -> flex_direction::T {
    self.flex_direction
  }

  fn flex_wrap(&self) -> flex_wrap::T {
    self.flex_wrap
  }

  fn flex_basis(&self) -> &FlexBasis {
    &self.flex_basis
  }

  fn flex_grow(&self) -> NonNegativeNumber {
    self.flex_grow
  }

  fn flex_shrink(&self) -> NonNegativeNumber {
    self.flex_shrink
  }
}

impl GridStyle for TestStyle {
  fn grid_template_rows(&self) -> &GridTemplateComponent {
    &self.template_rows
  }

  fn grid_template_columns(&self) -> &GridTemplateComponent {
    &self.template_columns
  }

  fn grid_auto_rows(&self) -> &ImplicitGridTracks {
    &self.auto_rows
  }

  fn grid_auto_columns(&self) -> &ImplicitGridTracks {
    &self.auto_columns
  }

  fn grid_auto_flow(&self) -> GridAutoFlow {
    self.auto_flow
  }

  fn justify_items(&self) -> JustifyItems {
    self.justify_items
  }

  fn grid_row_start(&self) -> &GridLine {
    &self.grid_row.start
  }

  fn grid_row_end(&self) -> &GridLine {
    &self.grid_row.end
  }

  fn grid_column_start(&self) -> &GridLine {
    &self.grid_column.start
  }

  fn grid_column_end(&self) -> &GridLine {
    &self.grid_column.end
  }
}

impl GridLanesStyle for TestStyle {
  fn fit_tolerance(&self) -> &FitTolerance {
    &self.fit_tolerance
  }

  fn font_size(&self) -> f32 {
    self.font_size
  }
}

impl LinearStyle for TestStyle {
  fn linear_direction(&self) -> linear_direction::T {
    self.linear_direction
  }

  fn linear_weight_sum(&self) -> NonNegativeNumber {
    self.linear_weight_sum
  }

  fn linear_weight(&self) -> NonNegativeNumber {
    self.linear_weight
  }
}

impl RelativeStyle for TestStyle {
  fn relative_layout_once(&self) -> relative_layout_once::T {
    self.relative_layout_once
  }

  fn relative_id(&self) -> RelativeReference {
    self.relative_id
  }

  fn relative_align(&self) -> Edges<RelativeAlign> {
    self.relative_align
  }

  fn relative_adjacent(&self) -> Edges<RelativeReference> {
    self.relative_adjacent
  }

  fn relative_center(&self) -> relative_center::T {
    self.relative_center
  }
}

#[derive(Debug, Clone, Copy)]
pub(super) enum TestMeasure {
  Intrinsic {
    min_content_size: Size<f32>,
    max_content_size: Size<f32>,
    first_baseline: Option<f32>,
    last_baseline: Option<f32>,
  },
  Function(fn(LeafMeasureInput) -> LeafMetrics),
  Picture(Size<f32>),
}

impl TestMeasure {
  fn measure(self, input: LeafMeasureInput) -> LeafMetrics {
    let measured = match self {
      Self::Intrinsic {
        min_content_size,
        max_content_size,
        first_baseline,
        last_baseline,
      } => {
        let size = Size::new(
          if input.available_space.width == AvailableSpace::MinContent {
            min_content_size.width
          } else {
            max_content_size.width
          },
          if input.available_space.height == AvailableSpace::MinContent {
            min_content_size.height
          } else {
            max_content_size.height
          },
        );
        LeafMetrics::new(size)
          .with_first_baseline(first_baseline)
          .with_last_baseline(last_baseline)
      }
      Self::Function(measure) => measure(input),
      Self::Picture(_) => unreachable!("a picture is sized by its natural size"),
    };

    LeafMetrics::new(Size::new(
      input.known_dimensions.width.unwrap_or(measured.size.width),
      input
        .known_dimensions
        .height
        .unwrap_or(measured.size.height),
    ))
    .with_first_baseline(measured.first_baseline)
    .with_last_baseline(measured.last_baseline)
  }
}

pub(super) type TestId = usize;

#[derive(Debug, Clone)]
pub(super) struct TestSourceNode {
  pub(super) display: TestDisplay,
  pub(super) style: TestStyle,
  pub(super) children: Vec<TestId>,
  pub(super) measure: TestMeasure,
}

#[derive(Debug, Default)]
pub(super) struct TestSessionNode {
  pub(super) static_position: Cell<Option<Point<f32>>>,
  pub(super) output: Cell<LayoutOutput>,
  pub(super) measure_inputs: RefCell<Vec<LeafMeasureInput>>,
}

#[derive(Debug, Default)]
pub(super) struct TestState {
  slots: Vec<LayoutSlot>,
  cache_enabled: bool,
  anchor_outcomes: Vec<(TestId, AnchorOutcome)>,
}

#[derive(Debug)]
pub(super) struct TestTree {
  pub(super) nodes: Vec<TestSourceNode>,
  pub(super) session: Vec<TestSessionNode>,
  state: RefCell<TestState>,
  pub(super) child_layout_calls: Cell<usize>,
  pub(super) layout_writes: Cell<usize>,
  pub(super) static_position_writes: Cell<usize>,
  pub(super) leaf_measure_calls: Cell<usize>,
  pub(super) record_measure_inputs: Cell<bool>,
  pub(super) anchors: Vec<(&'static str, Size<f32>)>,
  pub(super) anchor_rects: Vec<(&'static str, Rect<f32>)>,
  pub(super) default_anchor: Option<&'static str>,
  pub(super) option_default_anchors: Vec<(usize, Option<&'static str>)>,
  pub(super) scrolls_with_default: Vec<&'static str>,
  pub(super) position_options: Vec<(TestId, Vec<TestStyle>)>,
  pub(super) hoisted: Vec<(TestId, TestId, usize)>,
  pub(super) out_of_flow_writes: RefCell<Vec<TestId>>,
}

impl Default for TestTree {
  fn default() -> Self {
    Self {
      nodes: Vec::new(),
      session: Vec::new(),
      state: RefCell::new(TestState::default()),
      child_layout_calls: Cell::new(0),
      layout_writes: Cell::new(0),
      static_position_writes: Cell::new(0),
      leaf_measure_calls: Cell::new(0),
      record_measure_inputs: Cell::new(true),
      anchors: Vec::new(),
      anchor_rects: Vec::new(),
      default_anchor: None,
      option_default_anchors: Vec::new(),
      scrolls_with_default: Vec::new(),
      position_options: Vec::new(),
      hoisted: Vec::new(),
      out_of_flow_writes: RefCell::new(Vec::new()),
    }
  }
}

#[derive(Clone, Copy)]
pub(super) struct TestRef {
  index: TestId,
}

impl fmt::Debug for TestRef {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter.debug_tuple("TestRef").field(&self.index).finish()
  }
}

pub(super) struct TestChildren<'t> {
  ids: std::slice::Iter<'t, TestId>,
}

impl Iterator for TestChildren<'_> {
  type Item = TestRef;

  fn next(&mut self) -> Option<TestRef> {
    let index = *self.ids.next()?;
    Some(TestRef { index })
  }
}

impl LayoutTree for TestTree {
  type NodeId = TestRef;
  type State = TestState;
  type Style<'tree> = &'tree TestStyle;
  type ChildIter<'tree> = TestChildren<'tree>;

  fn children(&self, node: TestRef) -> TestChildren<'_> {
    TestChildren {
      ids: self.nodes[node.index].children.iter(),
    }
  }

  fn style(&self, node: TestRef) -> &TestStyle {
    &self.nodes[node.index].style
  }

  fn layout<'state>(&self, state: &'state TestState, node: TestRef) -> &'state LayoutSlot {
    &state.slots[node.index]
  }

  fn layout_mut<'state>(
    &self,
    state: &'state mut TestState,
    node: TestRef,
  ) -> &'state mut LayoutSlot {
    &mut state.slots[node.index]
  }

  fn set_unrounded_layout(&self, state: &mut TestState, node: TestRef, layout: Layout) {
    self
      .layout_writes
      .set(self.layout_writes.get().saturating_add(1));
    if matches!(
      self.nodes[node.index].style.position,
      PositionProperty::Absolute | PositionProperty::Fixed
    ) {
      self.out_of_flow_writes.borrow_mut().push(node.index);
    }
    state.slots[node.index].set_unrounded(layout);
  }

  fn hoisted_children(
    &self,
    _state: &TestState,
    node: TestRef,
  ) -> smallvec::SmallVec<[web_core_engine::layout_engine::tree::HoistedChild<TestRef>; 2]> {
    self
      .hoisted
      .iter()
      .filter(|&&(block, ..)| block == node.index)
      .map(
        |&(_, hoisted, via)| web_core_engine::layout_engine::tree::HoistedChild {
          node: TestRef { index: hoisted },
          via,
        },
      )
      .collect()
  }

  fn hoisted_parent_offset(
    &self,
    state: &TestState,
    containing_block: TestRef,
    node: TestRef,
  ) -> Point<f32> {
    let parent_of = |child: TestId| {
      self
        .nodes
        .iter()
        .position(|candidate| candidate.children.contains(&child))
    };
    let mut offset = Point::ZERO;
    let mut current = parent_of(node.index);
    while let Some(ancestor) = current {
      if ancestor == containing_block.index {
        break;
      }
      let location = state.slots[ancestor].unrounded.location;
      offset = Point::new(offset.x + location.x, offset.y + location.y);
      current = parent_of(ancestor);
    }
    offset
  }

  fn set_static_position(&self, state: &mut TestState, node: TestRef, position: Point<f32>) {
    self
      .static_position_writes
      .set(self.static_position_writes.get().saturating_add(1));
    self.session[node.index].static_position.set(Some(position));
    state.slots[node.index].static_position = position;
  }

  fn anchor_rect(
    &self,
    _state: &TestState,
    _node: TestRef,
    option: usize,
    spec: AnchorSpec<'_>,
  ) -> Option<Rect<f32>> {
    let name = match spec {
      AnchorSpec::Default => self.default_anchor_name(option)?,
      AnchorSpec::Named(name) => &*name.value.0,
    };
    self.anchor_named(name)
  }

  fn anchor_scrolls_with_default(
    &self,
    _state: &TestState,
    _node: TestRef,
    _option: usize,
    name: &TreeScoped<DashedIdent>,
    _axis: PhysicalAxis,
  ) -> bool {
    self
      .scrolls_with_default
      .iter()
      .any(|shared| **shared == *name.value.0)
  }

  fn position_option_count(&self, node: TestRef) -> usize {
    self
      .options_of(node.index)
      .map_or(0, |options| options.len() + 1)
  }

  fn position_option_style(&self, node: TestRef, index: usize) -> &TestStyle {
    if index == 0 {
      return &self.nodes[node.index].style;
    }
    &self
      .options_of(node.index)
      .expect("an option index below the count")[index - 1]
  }

  fn set_anchor_outcome(&self, state: &mut TestState, node: TestRef, outcome: AnchorOutcome) {
    state.anchor_outcomes.push((node.index, outcome));
  }

  fn compute_layout(
    &self,
    state: &mut TestState,
    node: TestRef,
    input: LayoutInput,
  ) -> LayoutOutput {
    self
      .child_layout_calls
      .set(self.child_layout_calls.get() + 1);
    let source = &self.nodes[node.index];
    let display = source.display;

    if source.style.display.is_none() {
      hide_subtree(self, state, node);
      return LayoutOutput::HIDDEN;
    }

    if source.style.skips_contents {
      hide_skipped_contents(self, state, node, input);
      let size = |tree: &Self, _state: &mut TestState, node: TestRef, input| {
        compute_skipped_contents_size(&tree.style(node), input)
      };
      let output = if state.cache_enabled {
        compute_cached_layout(self, state, node, input, size)
      } else {
        size(self, state, node, input)
      };
      self.session[node.index].output.set(output);
      return output;
    }

    let compute_uncached = |tree: &Self, state: &mut TestState, node: TestRef, input| match display
    {
      TestDisplay::Flex => compute_flexbox_layout(tree, state, node, input),
      TestDisplay::Grid => compute_grid_layout(tree, state, node, input),
      TestDisplay::GridLanes => compute_grid_lanes_layout(tree, state, node, input),
      TestDisplay::Linear => compute_linear_layout(tree, state, node, input),
      TestDisplay::Relative => compute_relative_layout(tree, state, node, input),
      TestDisplay::Leaf => {
        let style = &source.style;
        let measure = source.measure;
        if let TestMeasure::Picture(size) = measure {
          return compute_leaf_layout(input, style, NaturalSize::from_size(size));
        }
        let session = &tree.session[node.index];
        compute_leaf_layout_with_measurement_for_testing(input, style, |measure_input| {
          tree
            .leaf_measure_calls
            .set(tree.leaf_measure_calls.get() + 1);
          if tree.record_measure_inputs.get() {
            session.measure_inputs.borrow_mut().push(measure_input);
          }
          measure.measure(measure_input)
        })
      }
    };
    let output = if state.cache_enabled {
      compute_cached_layout(self, state, node, input, compute_uncached)
    } else {
      compute_uncached(self, state, node, input)
    };
    self.session[node.index].output.set(output);
    output
  }
}

pub(super) fn snapshot_layout(layout: &Layout) -> Layout {
  let mut snapshot = Layout::with_order(layout.order);
  snapshot.location = layout.location;
  snapshot.size = layout.size;
  snapshot.content_size = layout.content_size;
  snapshot.border = layout.border;
  snapshot.padding = layout.padding;
  snapshot.margin = layout.margin;
  snapshot
}

impl TestTree {
  fn default_anchor_name(&self, option: usize) -> Option<&'static str> {
    self
      .option_default_anchors
      .iter()
      .find(|(index, _)| *index == option)
      .map_or(self.default_anchor, |&(_, name)| name)
  }

  fn anchor_named(&self, name: &str) -> Option<Rect<f32>> {
    if let Some((_, rect)) = self.anchor_rects.iter().find(|(anchor, _)| *anchor == name) {
      return Some(*rect);
    }
    let (_, size) = self.anchors.iter().find(|(anchor, _)| *anchor == name)?;
    Some(Rect::new(Point::ZERO, *size))
  }

  fn options_of(&self, id: TestId) -> Option<&Vec<TestStyle>> {
    self
      .position_options
      .iter()
      .find(|(node, _)| *node == id)
      .map(|(_, options)| options)
  }

  pub(super) fn anchor_outcomes(&self, id: TestId) -> Vec<AnchorOutcome> {
    self
      .state
      .borrow()
      .anchor_outcomes
      .iter()
      .filter(|(node, _)| *node == id)
      .map(|&(_, outcome)| outcome)
      .collect()
  }

  pub(super) fn node(&self, id: TestId) -> TestRef {
    debug_assert!(id < self.nodes.len());
    TestRef { index: id }
  }

  pub(super) fn compute_layout(&self, id: TestId, input: LayoutInput) -> LayoutOutput {
    let mut state = self.state.borrow_mut();
    LayoutTree::compute_layout(self, &mut state, self.node(id), input)
  }

  pub(super) fn compute_root_layout(&self, id: TestId, available_space: Size<AvailableSpace>) {
    self.with_layout_state(true, |tree, state| {
      web_core_engine::layout_engine::compute::compute_root_layout(
        tree,
        state,
        tree.node(id),
        available_space,
      );
    });
  }

  pub(super) fn clear_layout_cache(&self, id: TestId) {
    let mut state = self.state.borrow_mut();
    LayoutTree::clear_layout_cache(self, &mut state, self.node(id));
  }

  pub(super) fn with_layout_state<R>(
    &self,
    _commits_layout: bool,
    run: impl FnOnce(&Self, &mut TestState) -> R,
  ) -> R {
    run(self, &mut self.state.borrow_mut())
  }

  pub(super) fn enable_cache(&mut self) {
    self.state.get_mut().cache_enabled = true;
  }

  pub(super) fn push_leaf(
    &mut self,
    style: TestStyle,
    intrinsic_size: Size<f32>,
    first_baseline: Option<f32>,
  ) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style,
      children: Vec::new(),
      measure: TestMeasure::Intrinsic {
        min_content_size: intrinsic_size,
        max_content_size: intrinsic_size,
        first_baseline,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_baseline_leaf(
    &mut self,
    style: TestStyle,
    intrinsic_size: Size<f32>,
    first_baseline: Option<f32>,
    last_baseline: Option<f32>,
  ) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style,
      children: Vec::new(),
      measure: TestMeasure::Intrinsic {
        min_content_size: intrinsic_size,
        max_content_size: intrinsic_size,
        first_baseline,
        last_baseline,
      },
    })
  }

  pub(super) fn push_intrinsic_leaf(
    &mut self,
    style: TestStyle,
    min_content_size: Size<f32>,
    max_content_size: Size<f32>,
  ) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style,
      children: Vec::new(),
      measure: TestMeasure::Intrinsic {
        min_content_size,
        max_content_size,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_measured_leaf(
    &mut self,
    style: TestStyle,
    measure: fn(LeafMeasureInput) -> LeafMetrics,
  ) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style,
      children: Vec::new(),
      measure: TestMeasure::Function(measure),
    })
  }

  pub(super) fn push_picture(&mut self, style: TestStyle, size: Size<f32>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style: TestStyle {
        natural_size: Size::new(Some(size.width), Some(size.height)),
        ..style
      },
      children: Vec::new(),
      measure: TestMeasure::Picture(size),
    })
  }

  pub(super) fn push_flex(&mut self, style: TestStyle, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Flex,
      style,
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_grid(&mut self, style: TestStyle, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Grid,
      style,
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_grid_lanes(&mut self, style: TestStyle, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::GridLanes,
      style,
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_linear(&mut self, style: TestStyle, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Linear,
      style,
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_relative(&mut self, style: TestStyle, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Relative,
      style,
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push_contents(&mut self, children: Vec<TestId>) -> TestId {
    self.push(TestSourceNode {
      display: TestDisplay::Leaf,
      style: TestStyle {
        display: Display::Contents,
        ..TestStyle::default()
      },
      children,
      measure: TestMeasure::Intrinsic {
        min_content_size: Size::ZERO,
        max_content_size: Size::ZERO,
        first_baseline: None,
        last_baseline: None,
      },
    })
  }

  pub(super) fn push(&mut self, node: TestSourceNode) -> TestId {
    debug_assert_eq!(self.nodes.len(), self.session.len());
    let id = self.nodes.len();
    self.nodes.push(node);
    self.session.push(TestSessionNode::default());
    self.state.get_mut().slots.push(LayoutSlot::default());
    id
  }

  pub(super) fn source_node_mut(&mut self, id: TestId) -> &mut TestSourceNode {
    &mut self.nodes[id]
  }

  pub(super) fn committed_input(&self, id: TestId) -> Option<LayoutInput> {
    self.state.borrow().slots.get(id)?.committed_input()
  }

  pub(super) fn set_layout_for_testing(&self, id: TestId, layout: Layout) {
    self.state.borrow_mut().slots[id].unrounded = layout;
  }

  pub(super) fn session_node(&self, id: TestId) -> &TestSessionNode {
    &self.session[id]
  }

  pub(super) fn layout(&self, id: TestId) -> Layout {
    snapshot_layout(&self.state.borrow().slots[id].unrounded)
  }

  pub(super) fn static_position(&self, id: TestId) -> Option<Point<f32>> {
    self.session_node(id).static_position.get()
  }

  pub(super) fn measure_inputs(&self, id: TestId) -> Vec<LeafMeasureInput> {
    self.session_node(id).measure_inputs.borrow().clone()
  }
}

pub(super) fn fixed_leaf_style(width: f32, height: f32) -> TestStyle {
  TestStyle {
    size: Size::new(size_px(width), size_px(height)),
    flex_basis: basis_px(width),
    ..TestStyle::default()
  }
}

pub(super) fn fixed_leaf(tree: &mut TestTree, width: f32, height: f32) -> TestId {
  tree.push_leaf(
    fixed_leaf_style(width, height),
    Size::new(width, height),
    None,
  )
}

pub(super) fn flex_container(tree: &mut TestTree, style: TestStyle, children: &[TestId]) -> TestId {
  tree.push_flex(style, children.to_vec())
}

pub(super) fn relative_container(
  tree: &mut TestTree,
  style: TestStyle,
  children: &[TestId],
) -> TestId {
  tree.push_relative(style, children.to_vec())
}

pub(super) fn linear_container(
  tree: &mut TestTree,
  style: TestStyle,
  children: &[TestId],
) -> TestId {
  tree.push_linear(style, children.to_vec())
}

pub(super) fn perform_layout(
  tree: &TestTree,
  root: TestId,
  known_dimensions: Size<Option<f32>>,
  available_space: Size<AvailableSpace>,
) -> LayoutOutput {
  tree.compute_layout(
    root,
    LayoutInput::commit(
      known_dimensions,
      available_space.definite_values(),
      available_space,
      Size::new(false, false),
    ),
  )
}

pub(super) fn definite_layout(
  tree: &TestTree,
  root: TestId,
  width: f32,
  height: f32,
) -> LayoutOutput {
  perform_layout(
    tree,
    root,
    Size::new(Some(width), Some(height)),
    Size::new(
      AvailableSpace::Definite(width),
      AvailableSpace::Definite(height),
    ),
  )
}

pub(super) fn measure_layout(
  tree: &TestTree,
  root: TestId,
  known_dimensions: Size<Option<f32>>,
  available_space: Size<AvailableSpace>,
) -> LayoutOutput {
  tree.compute_layout(
    root,
    LayoutInput::measure(
      known_dimensions,
      available_space.definite_values(),
      available_space,
      RequestedAxis::Both,
    ),
  )
}

pub(super) fn assert_close(actual: f32, expected: f32) {
  let error = (actual - expected).abs();
  assert!(
    error <= 0.01,
    "expected {expected}, got {actual} (absolute error {error})"
  );
}

pub(super) fn assert_point(actual: Point<f32>, expected: Point<f32>) {
  assert_close(actual.x, expected.x);
  assert_close(actual.y, expected.y);
}

pub(super) fn assert_size(actual: Size<f32>, expected: Size<f32>) {
  assert_close(actual.width, expected.width);
  assert_close(actual.height, expected.height);
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Limits {
  pub(super) size: Size<Option<f32>>,
  pub(super) min: Size<Option<f32>>,
  pub(super) max: Size<Option<f32>>,
}

impl Limits {
  pub(super) const NONE: Self = Self {
    size: Size::NONE,
    min: Size::NONE,
    max: Size::NONE,
  };

  pub(super) const fn size(self, width: Option<f32>, height: Option<f32>) -> Self {
    let size = Size::new(width, height);
    Self { size, ..self }
  }

  pub(super) const fn min(self, width: Option<f32>, height: Option<f32>) -> Self {
    let min = Size::new(width, height);
    Self { min, ..self }
  }

  pub(super) const fn max(self, width: Option<f32>, height: Option<f32>) -> Self {
    let max = Size::new(width, height);
    Self { max, ..self }
  }

  pub(super) fn turned(self) -> Self {
    let turned = |size: Size<Option<f32>>| Size::new(size.height, size.width);
    Self {
      size: turned(self.size),
      min: turned(self.min),
      max: turned(self.max),
    }
  }

  pub(super) fn style(self) -> TestStyle {
    let size = |value: Option<f32>| value.map_or_else(size_auto, size_px);
    let max = |value: Option<f32>| value.map_or_else(max_none, max_px);
    TestStyle {
      size: Size::new(size(self.size.width), size(self.size.height)),
      min_size: Size::new(size(self.min.width), size(self.min.height)),
      max_size: Size::new(max(self.max.width), max(self.max.height)),
      ..TestStyle::default()
    }
  }
}

pub(super) fn wrapping_text(input: LeafMeasureInput) -> LeafMetrics {
  let width = input
    .known_dimensions
    .width
    .unwrap_or(match input.available_space.width {
      AvailableSpace::Definite(width) => width.min(200.0),
      AvailableSpace::MinContent => 10.0,
      AvailableSpace::MaxContent => 200.0,
    });
  LeafMetrics::new(Size::new(width, (200.0 / width).ceil() * 10.0))
}

pub(super) fn vertical_text(mut input: LeafMeasureInput) -> LeafMetrics {
  let (known, available) = (input.known_dimensions, input.available_space);
  input.known_dimensions = Size::new(known.height, known.width);
  input.available_space = Size::new(available.height, available.width);
  let transposed = wrapping_text(input);
  LeafMetrics::new(Size::new(transposed.size.height, transposed.size.width))
}

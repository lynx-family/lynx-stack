// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! CSS Grid Layout Level 3 grid-lanes integration tests over a plain
//! `Vec`-backed host.

use stylo::computed_values::direction;
use stylo::values::computed::{Contain, Display, Overflow, PositionProperty};
use stylo::values::specified::align::AlignFlags;

use super::support;
use super::support::{
  TestId, TestRepeatCount, TestStyle, TestTrack, assert_close, assert_point, assert_size, content,
  gap_px, grid_line as line, grid_span as span, implicit_tracks, inset_px, justify_items,
  margin_auto, margin_px, max_px, self_align, size_auto, size_px, snapshot_layout, template_none,
  template_values, tolerance_infinite, tolerance_normal, tolerance_pct, tolerance_px,
  track_fr as fr, track_list, track_max_content as max_content, track_min_content as min_content,
  track_pct, track_px as px, track_repeat,
};
use crate::layout_engine::compute::{LeafMeasureInput, LeafMetrics};
use crate::layout_engine::geometry::{Edges, Line, Point, Size};
use crate::layout_engine::tree::{
  AvailableSpace, Layout, LayoutGoal, LayoutInput, LayoutOutput, LayoutTree, RequestedAxis,
};

type TestTree = support::TestTree;

fn lanes_style(columns: &[TestTrack], rows: &[TestTrack]) -> TestStyle {
  TestStyle {
    display: Display::GridLanes,
    template_columns: if columns.is_empty() {
      template_none()
    } else {
      track_list(columns.to_vec())
    },
    template_rows: if rows.is_empty() {
      template_none()
    } else {
      track_list(rows.to_vec())
    },
    justify_items: justify_items(AlignFlags::NORMAL),
    fit_tolerance: tolerance_px(0.0),
    ..TestStyle::default()
  }
}

fn leaf_style(width: f32, height: f32) -> TestStyle {
  TestStyle {
    size: Size::new(size_px(width), size_px(height)),
    ..TestStyle::default()
  }
}

fn fixed(tree: &mut TestTree, width: f32, height: f32) -> TestId {
  tree.push_leaf(leaf_style(width, height), Size::new(width, height), None)
}

fn styled(tree: &mut TestTree, style: TestStyle, width: f32, height: f32) -> TestId {
  tree.push_leaf(style, Size::new(width, height), None)
}

fn auto_layout(tree: &TestTree, root: TestId) -> LayoutOutput {
  support::perform_layout(tree, root, Size::NONE, Size::MAX_CONTENT)
}

fn sized_layout(
  tree: &TestTree,
  root: TestId,
  width: Option<f32>,
  height: Option<f32>,
) -> LayoutOutput {
  let available = |value: Option<f32>| value.map_or(AvailableSpace::MaxContent, Into::into);
  support::perform_layout(
    tree,
    root,
    Size::new(width, height),
    Size::new(available(width), available(height)),
  )
}

fn locations(tree: &TestTree, ids: &[TestId]) -> Vec<Point<f32>> {
  ids.iter().map(|&id| tree.layout(id).location).collect()
}

#[test]
fn orientation_follows_the_templates_that_name_tracks() {
  let cases: [(Vec<TestTrack>, Vec<TestTrack>, Size<f32>); 4] = [
    (Vec::new(), Vec::new(), Size::new(20.0, 40.0)),
    (vec![px(30.0)], Vec::new(), Size::new(30.0, 40.0)),
    (Vec::new(), vec![px(30.0)], Size::new(40.0, 30.0)),
    (vec![px(30.0)], vec![px(40.0)], Size::new(30.0, 40.0)),
  ];
  for (columns, rows, expected) in cases {
    let mut tree = TestTree::default();
    let first = fixed(&mut tree, 20.0, 20.0);
    let second = fixed(&mut tree, 20.0, 20.0);
    let root = tree.push_grid_lanes(lanes_style(&columns, &rows), vec![first, second]);

    assert_size(auto_layout(&tree, root).size, expected);
  }
}

#[test]
fn a_container_without_items_or_tracks_is_its_own_box() {
  let mut tree = TestTree::default();
  let root = tree.push_grid_lanes(
    TestStyle {
      padding: Edges::uniform(support::npx(4.0)),
      ..lanes_style(&[], &[])
    },
    Vec::new(),
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(8.0, 8.0));
  assert_size(output.content_size, Size::new(8.0, 8.0));
  assert_eq!(output.first_baseline, None);
}

#[test]
fn items_land_in_the_shortest_lane_and_stack_from_its_end() {
  let mut tree = TestTree::default();
  let heights = [30.0, 20.0, 10.0, 25.0];
  let children = heights
    .iter()
    .map(|&height| fixed(&mut tree, 10.0, height))
    .collect::<Vec<_>>();
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0), px(50.0)], &[]),
    children.clone(),
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(150.0, 35.0));
  assert_eq!(
    locations(&tree, &children),
    vec![
      Point::new(0.0, 0.0),
      Point::new(50.0, 0.0),
      Point::new(100.0, 0.0),
      Point::new(100.0, 10.0),
    ]
  );
}

#[test]
fn fit_tolerance_decides_which_lanes_count_as_equally_short() {
  let cases = [
    (
      tolerance_px(0.0),
      16.0,
      vec![0.0, 0.0, 0.0, 10.0, 20.0, 30.0],
    ),
    (
      tolerance_normal(),
      16.0,
      vec![0.0, 0.0, 0.0, 20.0, 10.0, 30.0],
    ),
    (
      tolerance_normal(),
      40.0,
      vec![0.0, 0.0, 0.0, 30.0, 20.0, 10.0],
    ),
  ];
  let lanes = [
    vec![0.0, 50.0, 100.0, 100.0, 50.0, 100.0],
    vec![0.0, 50.0, 100.0, 50.0, 100.0, 0.0],
    vec![0.0, 50.0, 100.0, 0.0, 50.0, 100.0],
  ];
  for ((tolerance, font_size, tops), lefts) in cases.into_iter().zip(lanes) {
    let mut tree = TestTree::default();
    let children = [30.0, 20.0, 10.0, 20.0, 10.0, 5.0]
      .iter()
      .map(|&height| fixed(&mut tree, 10.0, height))
      .collect::<Vec<_>>();
    let root = tree.push_grid_lanes(
      TestStyle {
        fit_tolerance: tolerance,
        font_size,
        ..lanes_style(&[px(50.0), px(50.0), px(50.0)], &[])
      },
      children.clone(),
    );

    auto_layout(&tree, root);

    assert_eq!(
      locations(&tree, &children),
      lefts
        .into_iter()
        .zip(tops)
        .map(|(left, top)| Point::new(left, top))
        .collect::<Vec<_>>()
    );
  }
}

#[test]
fn a_percentage_tolerance_resolves_against_the_used_grid_axis_size() {
  for (tolerance, expected_last) in [
    (tolerance_pct(0.2), Point::new(0.0, 30.0)),
    (tolerance_px(0.0), Point::new(50.0, 15.0)),
  ] {
    let mut tree = TestTree::default();
    let children = [30.0, 15.0, 5.0]
      .iter()
      .map(|&height| fixed(&mut tree, 10.0, height))
      .collect::<Vec<_>>();
    let root = tree.push_grid_lanes(
      TestStyle {
        fit_tolerance: tolerance,
        ..lanes_style(&[px(50.0), px(50.0)], &[])
      },
      children.clone(),
    );

    auto_layout(&tree, root);

    assert_point(tree.layout(children[2]).location, expected_last);
  }
}

#[test]
fn an_infinite_tolerance_distributes_items_strictly_in_order() {
  for (tolerance, expected_last) in [
    (tolerance_infinite(), Point::new(0.0, 1000.0)),
    (tolerance_px(40.0), Point::new(50.0, 1.0)),
  ] {
    let mut tree = TestTree::default();
    let children = [1000.0, 1.0, 1.0, 1.0]
      .iter()
      .map(|&height| fixed(&mut tree, 10.0, height))
      .collect::<Vec<_>>();
    let root = tree.push_grid_lanes(
      TestStyle {
        fit_tolerance: tolerance,
        ..lanes_style(&[px(50.0), px(50.0), px(50.0)], &[])
      },
      children.clone(),
    );

    auto_layout(&tree, root);

    assert_point(tree.layout(children[3]).location, expected_last);
  }
}

#[test]
fn an_auto_placed_span_takes_consecutive_lanes_and_moves_the_cursor_past_them() {
  let mut tree = TestTree::default();
  let wide = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(30.0)),
      grid_column: Line::new(span(2), support::grid_auto_placement()),
      ..TestStyle::default()
    },
    10.0,
    30.0,
  );
  let narrow = fixed(&mut tree, 10.0, 10.0);
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0), px(50.0)], &[]),
    vec![wide, narrow],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(150.0, 30.0));
  assert_point(tree.layout(wide).location, Point::new(0.0, 0.0));
  assert_size(tree.layout(wide).size, Size::new(100.0, 30.0));
  assert_point(tree.layout(narrow).location, Point::new(100.0, 0.0));
}

#[test]
fn a_span_wider_than_the_explicit_grid_materialises_implicit_tracks() {
  let mut tree = TestTree::default();
  let wide = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(20.0)),
      grid_column: Line::new(span(3), support::grid_auto_placement()),
      ..TestStyle::default()
    },
    10.0,
    20.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      auto_columns: implicit_tracks(vec![px(30.0)]),
      ..lanes_style(&[px(50.0), px(50.0)], &[])
    },
    vec![wide],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(130.0, 20.0));
  assert_size(tree.layout(wide).size, Size::new(130.0, 20.0));
}

#[test]
fn a_definite_position_is_honoured_without_moving_the_cursor() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 20.0);
  let second = fixed(&mut tree, 10.0, 10.0);
  let full = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(5.0)),
      grid_column: Line::new(line(1), line(-1)),
      ..TestStyle::default()
    },
    10.0,
    5.0,
  );
  let last = fixed(&mut tree, 10.0, 5.0);
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0), px(50.0)], &[]),
    vec![first, second, full, last],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(150.0, 30.0));
  assert_point(tree.layout(full).location, Point::new(0.0, 20.0));
  assert_size(tree.layout(full).size, Size::new(150.0, 5.0));
  assert_point(tree.layout(last).location, Point::new(100.0, 25.0));
}

#[test]
fn a_negative_definite_line_materialises_tracks_before_the_explicit_grid() {
  let mut tree = TestTree::default();
  let before = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(30.0)),
      grid_column: Line::new(line(-5), line(-4)),
      ..TestStyle::default()
    },
    10.0,
    30.0,
  );
  let flowing = fixed(&mut tree, 10.0, 10.0);
  let root = tree.push_grid_lanes(
    TestStyle {
      auto_columns: implicit_tracks(vec![px(20.0)]),
      ..lanes_style(&[px(50.0), px(50.0), px(50.0)], &[])
    },
    vec![before, flowing],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(170.0, 30.0));
  assert_point(tree.layout(before).location, Point::new(0.0, 0.0));
  assert_size(tree.layout(before).size, Size::new(20.0, 30.0));
  assert_point(tree.layout(flowing).location, Point::new(20.0, 0.0));
}

#[test]
fn gutters_separate_tracks_and_items_without_a_trailing_one() {
  let mut tree = TestTree::default();
  let children = (0..3)
    .map(|_| fixed(&mut tree, 10.0, 20.0))
    .collect::<Vec<_>>();
  let root = tree.push_grid_lanes(
    TestStyle {
      gap: Size::new(gap_px(10.0), gap_px(6.0)),
      fit_tolerance: tolerance_normal(),
      ..lanes_style(&[px(50.0), px(50.0)], &[])
    },
    children.clone(),
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(110.0, 46.0));
  assert_eq!(
    locations(&tree, &children),
    vec![
      Point::new(0.0, 0.0),
      Point::new(60.0, 0.0),
      Point::new(0.0, 26.0),
    ]
  );
}

#[test]
fn order_modified_document_order_drives_placement_and_paint_order() {
  let mut tree = TestTree::default();
  let later = styled(
    &mut tree,
    TestStyle {
      order: 1,
      ..leaf_style(10.0, 30.0)
    },
    10.0,
    30.0,
  );
  let earlier = styled(
    &mut tree,
    TestStyle {
      order: 0,
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![later, earlier],
  );

  auto_layout(&tree, root);

  assert_point(tree.layout(earlier).location, Point::new(0.0, 0.0));
  assert_point(tree.layout(later).location, Point::new(50.0, 0.0));
  assert_eq!(tree.layout(earlier).order, 0);
  assert_eq!(tree.layout(later).order, 1);
}

#[test]
fn hidden_and_out_of_flow_children_take_no_lane() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 20.0);
  let hidden = styled(
    &mut tree,
    TestStyle {
      display: Display::None,
      ..leaf_style(10.0, 90.0)
    },
    10.0,
    90.0,
  );
  let positioned = styled(
    &mut tree,
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges::uniform(inset_px(0.0)),
      size: Size::new(size_auto(), size_auto()),
      ..TestStyle::default()
    },
    10.0,
    90.0,
  );
  let second = fixed(&mut tree, 10.0, 10.0);
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, hidden, positioned, second],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(100.0, 20.0));
  assert_point(tree.layout(first).location, Point::new(0.0, 0.0));
  assert_point(tree.layout(second).location, Point::new(50.0, 0.0));
  assert_size(tree.layout(hidden).size, Size::ZERO);
  assert_size(tree.layout(positioned).size, Size::new(100.0, 20.0));
}

#[test]
fn absolute_children_resolve_against_grid_lines_and_the_stacking_range() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let in_range = styled(
    &mut tree,
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges::uniform(inset_px(0.0)),
      size: Size::new(size_auto(), size_auto()),
      grid_column: Line::new(line(2), line(3)),
      grid_row: Line::new(line(1), line(2)),
      ..TestStyle::default()
    },
    10.0,
    10.0,
  );
  let padding_box = styled(
    &mut tree,
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges::uniform(inset_px(0.0)),
      size: Size::new(size_auto(), size_auto()),
      ..TestStyle::default()
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, second, in_range, padding_box],
  );

  sized_layout(&tree, root, None, Some(50.0));

  assert_point(tree.layout(in_range).location, Point::new(50.0, 0.0));
  assert_size(tree.layout(in_range).size, Size::new(50.0, 30.0));
  assert_point(tree.layout(padding_box).location, Point::ZERO);
  assert_size(tree.layout(padding_box).size, Size::new(100.0, 50.0));
}

#[test]
fn row_lanes_count_negative_absolute_lines_from_each_axis_own_end() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 30.0, 20.0);
  let second = fixed(&mut tree, 20.0, 20.0);
  let positioned = styled(
    &mut tree,
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges::uniform(inset_px(0.0)),
      size: Size::new(size_auto(), size_auto()),
      grid_row: Line::new(line(-2), line(-1)),
      grid_column: Line::new(line(-2), line(-1)),
      ..TestStyle::default()
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[], &[px(40.0), px(40.0)]),
    vec![first, second, positioned],
  );

  auto_layout(&tree, root);

  assert_point(tree.layout(positioned).location, Point::new(0.0, 40.0));
  assert_size(tree.layout(positioned).size, Size::new(30.0, 40.0));
}

#[test]
fn an_auto_placed_item_grows_every_flexible_lane() {
  let mut tree = TestTree::default();
  let wide = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(20.0)),
      ..TestStyle::default()
    },
    Size::new(150.0, 20.0),
    Size::new(150.0, 20.0),
  );
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(3), line(4)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[fr(1.0), fr(1.0), fr(1.0)], &[]),
    vec![wide, marker],
  );

  let output = sized_layout(&tree, root, Some(300.0), None);

  assert_size(tree.layout(wide).size, Size::new(150.0, 20.0));
  assert_close(tree.layout(marker).location.x, 300.0);
  assert_close(output.content_size.width, 310.0);
}

fn zero_minimum_flexible_lanes() -> Vec<TestTrack> {
  vec![support::track_minmax(support::breadth_px(0.0), support::breadth_fr(1.0)); 2]
}

fn wide_item(tree: &mut TestTree) -> TestId {
  tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(20.0)),
      ..TestStyle::default()
    },
    Size::new(150.0, 20.0),
    Size::new(150.0, 20.0),
  )
}

#[test]
fn zero_minimum_flexible_lanes_keep_equal_shares_under_a_definite_grid_axis() {
  let mut tree = TestTree::default();
  let wide = wide_item(&mut tree);
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(2), line(3)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&zero_minimum_flexible_lanes(), &[]),
    vec![wide, marker],
  );

  sized_layout(&tree, root, Some(200.0), None);

  assert_close(tree.layout(marker).location.x, 100.0);
  assert_size(tree.layout(wide).size, Size::new(100.0, 20.0));
  assert_eq!(tree.child_layout_calls.get(), 3);
}

#[test]
fn zero_minimum_flexible_lanes_still_grow_under_an_indefinite_grid_axis() {
  let mut tree = TestTree::default();
  let wide = wide_item(&mut tree);
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(2), line(3)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&zero_minimum_flexible_lanes(), &[]),
    vec![wide, marker],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(300.0, 20.0));
  assert_close(tree.layout(marker).location.x, 150.0);
}

#[test]
fn a_scroll_container_item_contributes_no_automatic_minimum() {
  let mut tree = TestTree::default();
  let wide = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(20.0)),
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    Size::new(150.0, 20.0),
    Size::new(150.0, 20.0),
  );
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(3), line(4)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[fr(1.0), fr(1.0), fr(1.0)], &[]),
    vec![wide, marker],
  );

  sized_layout(&tree, root, Some(300.0), None);

  assert_close(tree.layout(marker).location.x, 200.0);
}

fn area_leaf(input: crate::layout_engine::compute::LeafMeasureInput) -> LeafMetrics {
  let bounded = |known: Option<f32>, available: AvailableSpace| {
    known.or(match available {
      AvailableSpace::Definite(limit) => Some(limit),
      AvailableSpace::MinContent | AvailableSpace::MaxContent => None,
    })
  };
  let width = bounded(input.known_dimensions.width, input.available_space.width);
  let height = bounded(input.known_dimensions.height, input.available_space.height);
  let size = match (width, height) {
    (Some(width), Some(height)) => Size::new(width, height),
    (Some(width), None) => Size::new(width, 3000.0 / width),
    (None, Some(height)) => Size::new(3000.0 / height, height),
    (None, None) => Size::new(100.0, 30.0),
  };
  LeafMetrics::new(size)
}

#[test]
fn stacking_axis_intrinsic_keywords_measure_across_the_lane() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(10.0)),
      min_size: Size::new(size_auto(), support::size_min_content()),
      ..TestStyle::default()
    },
    area_leaf,
  );
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0)], &[]), vec![item]);

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(50.0, 60.0));
  assert_size(tree.layout(item).size, Size::new(50.0, 60.0));

  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(
    TestStyle {
      size: Size::new(size_px(10.0), size_auto()),
      min_size: Size::new(support::size_min_content(), size_auto()),
      ..TestStyle::default()
    },
    area_leaf,
  );
  let root = tree.push_grid_lanes(lanes_style(&[], &[px(50.0)]), vec![item]);

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(60.0, 50.0));
  assert_size(tree.layout(item).size, Size::new(60.0, 50.0));
}

#[test]
fn intrinsic_tracks_take_the_contribution_of_every_reachable_item() {
  let mut tree = TestTree::default();
  let item = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(10.0)),
      ..TestStyle::default()
    },
    Size::new(30.0, 10.0),
    Size::new(60.0, 10.0),
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[min_content(), max_content(), px(50.0)], &[]),
    vec![item],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(140.0, 10.0));
  assert_size(tree.layout(item).size, Size::new(30.0, 10.0));
}

#[test]
fn percentage_tracks_resolve_against_the_container_size_they_produce() {
  let mut tree = TestTree::default();
  let flowing = fixed(&mut tree, 10.0, 20.0);
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(2), line(3)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      min_size: Size::new(size_px(200.0), size_auto()),
      ..lanes_style(&[track_pct(0.25), track_pct(0.25)], &[])
    },
    vec![flowing, marker],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(200.0, 20.0));
  assert_point(tree.layout(marker).location, Point::new(50.0, 0.0));
}

#[test]
fn auto_fill_repeats_across_the_definite_grid_axis() {
  let mut tree = TestTree::default();
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(4), line(5)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      template_columns: template_values(
        vec![track_repeat(TestRepeatCount::AutoFill, vec![px(50.0)])],
        0,
      ),
      ..lanes_style(&[], &[])
    },
    vec![marker],
  );

  sized_layout(&tree, root, Some(200.0), None);

  assert_close(tree.layout(marker).location.x, 150.0);
}

#[test]
fn auto_fit_keeps_one_track_per_auto_placed_span_and_collapses_the_rest() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 20.0);
  let second = fixed(&mut tree, 10.0, 10.0);
  let marker = styled(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(4), line(5)),
      ..leaf_style(10.0, 5.0)
    },
    10.0,
    5.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      template_columns: template_values(
        vec![track_repeat(TestRepeatCount::AutoFit, vec![px(50.0)])],
        0,
      ),
      ..lanes_style(&[], &[])
    },
    vec![first, second, marker],
  );

  sized_layout(&tree, root, Some(200.0), None);

  assert_eq!(
    locations(&tree, &[first, second, marker]),
    vec![
      Point::new(0.0, 0.0),
      Point::new(50.0, 0.0),
      Point::new(100.0, 0.0),
    ]
  );
}

#[test]
fn container_min_and_max_clamp_both_axes() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let root = tree.push_grid_lanes(
    TestStyle {
      max_size: Size::new(max_px(80.0), support::max_none()),
      min_size: Size::new(size_auto(), size_px(50.0)),
      ..lanes_style(&[px(50.0), px(50.0)], &[])
    },
    vec![first, second],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(80.0, 50.0));
}

#[test]
fn size_containment_replaces_both_axes_and_still_lays_children_out() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let root = tree.push_grid_lanes(
    TestStyle {
      containment: Contain::SIZE,
      contain_intrinsic_width: support::contain_intrinsic_px(70.0),
      contain_intrinsic_height: support::contain_intrinsic_px(25.0),
      ..lanes_style(&[px(50.0), px(50.0)], &[])
    },
    vec![first, second],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(70.0, 25.0));
  assert_size(output.content_size, Size::new(70.0, 30.0));
  assert_point(tree.layout(second).location, Point::new(50.0, 0.0));
}

#[test]
fn a_measure_goal_reports_the_same_box_without_writing_children() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0), px(50.0)], &[]), vec![first, second]);

  let mut sentinel = Layout::with_order(0);
  sentinel.location = Point::new(123.0, 456.0);
  sentinel.size = Size::new(7.0, 8.0);
  tree.set_layout_for_testing(first, snapshot_layout(&sentinel));
  tree.set_layout_for_testing(second, snapshot_layout(&sentinel));

  let output = support::measure_layout(&tree, root, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(100.0, 30.0));
  assert_eq!(tree.layout_writes.get(), 0);
  assert_eq!(tree.layout(first), sentinel);
  assert_eq!(tree.layout(second), sentinel);
}

#[test]
fn an_overflowing_stacking_range_is_reported_as_scrollable_content() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0)], &[]), vec![first, second]);

  let output = sized_layout(&tree, root, None, Some(20.0));

  assert_size(output.size, Size::new(50.0, 20.0));
  assert_size(output.content_size, Size::new(50.0, 50.0));
  assert_point(tree.layout(second).location, Point::new(0.0, 30.0));
}

#[test]
fn content_distribution_positions_the_tracks_and_the_stacking_range() {
  let cases = [
    (
      AlignFlags::CENTER,
      AlignFlags::CENTER,
      Point::new(50.0, 35.0),
      Point::new(100.0, 35.0),
    ),
    (
      AlignFlags::SPACE_BETWEEN,
      AlignFlags::END,
      Point::new(0.0, 70.0),
      Point::new(150.0, 70.0),
    ),
    (
      AlignFlags::START,
      AlignFlags::SPACE_BETWEEN,
      Point::new(0.0, 0.0),
      Point::new(50.0, 0.0),
    ),
  ];
  for (justify, align, expected_first, expected_second) in cases {
    let mut tree = TestTree::default();
    let first = fixed(&mut tree, 10.0, 30.0);
    let second = fixed(&mut tree, 10.0, 20.0);
    let root = tree.push_grid_lanes(
      TestStyle {
        justify_content: content(justify),
        align_content: content(align),
        ..lanes_style(&[px(50.0), px(50.0)], &[])
      },
      vec![first, second],
    );

    sized_layout(&tree, root, Some(200.0), Some(100.0));

    assert_point(tree.layout(first).location, expected_first);
    assert_point(tree.layout(second).location, expected_second);
  }
}

#[test]
fn self_alignment_places_the_item_inside_its_track() {
  let mut tree = TestTree::default();
  let aligned = [
    AlignFlags::START,
    AlignFlags::CENTER,
    AlignFlags::END,
    AlignFlags::STRETCH,
  ]
  .iter()
  .map(|&flags| {
    let stretches = flags == AlignFlags::STRETCH;
    styled(
      &mut tree,
      TestStyle {
        size: Size::new(
          if stretches {
            size_auto()
          } else {
            size_px(20.0)
          },
          size_px(10.0),
        ),
        justify_self: self_align(flags),
        ..TestStyle::default()
      },
      20.0,
      10.0,
    )
  })
  .collect::<Vec<_>>();
  let root = tree.push_grid_lanes(lanes_style(&[px(100.0)], &[]), aligned.clone());

  auto_layout(&tree, root);

  assert_eq!(
    aligned
      .iter()
      .map(|&id| tree.layout(id).location.x)
      .collect::<Vec<_>>(),
    vec![0.0, 40.0, 80.0, 0.0]
  );
  assert_close(tree.layout(aligned[3]).size.width, 100.0);
}

#[test]
fn auto_margins_absorb_the_grid_axis_free_space() {
  let mut tree = TestTree::default();
  let end = styled(
    &mut tree,
    TestStyle {
      margin: Edges {
        left: margin_auto(),
        ..Edges::uniform(margin_px(0.0))
      },
      ..leaf_style(20.0, 10.0)
    },
    20.0,
    10.0,
  );
  let centre = styled(
    &mut tree,
    TestStyle {
      margin: Edges {
        left: margin_auto(),
        right: margin_auto(),
        ..Edges::uniform(margin_px(0.0))
      },
      ..leaf_style(20.0, 10.0)
    },
    20.0,
    10.0,
  );
  let root = tree.push_grid_lanes(lanes_style(&[px(100.0)], &[]), vec![end, centre]);

  auto_layout(&tree, root);

  assert_point(tree.layout(end).location, Point::new(80.0, 0.0));
  assert_point(tree.layout(centre).location, Point::new(40.0, 10.0));
}

#[test]
fn a_percentage_stacking_gutter_resolves_in_two_passes_and_commits_once() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 20.0);
  let second = fixed(&mut tree, 10.0, 20.0);
  let root = tree.push_grid_lanes(
    TestStyle {
      gap: Size::new(support::gap_normal(), support::gap_pct(0.5)),
      ..lanes_style(&[px(50.0)], &[])
    },
    vec![first, second],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(50.0, 60.0));
  assert_point(tree.layout(second).location, Point::new(0.0, 40.0));
  assert_eq!(tree.layout_writes.get(), 2);
}

#[test]
fn margin_boxes_tile_the_lane_and_negative_margins_floor_at_zero() {
  let mut tree = TestTree::default();
  let spaced = styled(
    &mut tree,
    TestStyle {
      margin: Edges::uniform(margin_px(5.0)),
      ..leaf_style(20.0, 20.0)
    },
    20.0,
    20.0,
  );
  let after = fixed(&mut tree, 20.0, 20.0);
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0)], &[]), vec![spaced, after]);

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(50.0, 50.0));
  assert_point(tree.layout(spaced).location, Point::new(5.0, 5.0));
  assert_point(tree.layout(after).location, Point::new(0.0, 30.0));

  let mut tree = TestTree::default();
  let pulled = styled(
    &mut tree,
    TestStyle {
      margin: Edges {
        top: margin_px(-15.0),
        bottom: margin_px(-15.0),
        ..Edges::uniform(margin_px(0.0))
      },
      ..leaf_style(20.0, 20.0)
    },
    20.0,
    20.0,
  );
  let after = fixed(&mut tree, 20.0, 20.0);
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0)], &[]), vec![pulled, after]);

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(50.0, 20.0));
  assert_point(tree.layout(pulled).location, Point::new(0.0, -15.0));
  assert_point(tree.layout(after).location, Point::new(0.0, 0.0));
}

#[test]
fn row_lanes_stack_along_the_inline_axis_from_the_inline_start_edge() {
  for (direction, expected) in [
    (
      direction::T::Ltr,
      vec![Point::new(0.0, 0.0), Point::new(0.0, 40.0)],
    ),
    (
      direction::T::Rtl,
      vec![Point::new(0.0, 0.0), Point::new(10.0, 40.0)],
    ),
  ] {
    let mut tree = TestTree::default();
    let first = fixed(&mut tree, 30.0, 20.0);
    let second = fixed(&mut tree, 20.0, 20.0);
    let root = tree.push_grid_lanes(
      TestStyle {
        direction,
        ..lanes_style(&[], &[px(40.0), px(40.0)])
      },
      vec![first, second],
    );

    let output = auto_layout(&tree, root);

    assert_size(output.size, Size::new(30.0, 80.0));
    assert_eq!(locations(&tree, &[first, second]), expected);
  }
}

#[test]
fn rtl_mirrors_the_grid_axis_tracks() {
  let mut tree = TestTree::default();
  let first = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(20.0)),
      ..TestStyle::default()
    },
    10.0,
    20.0,
  );
  let second = styled(
    &mut tree,
    TestStyle {
      size: Size::new(size_auto(), size_px(10.0)),
      ..TestStyle::default()
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      direction: direction::T::Rtl,
      ..lanes_style(&[px(50.0), px(50.0)], &[])
    },
    vec![first, second],
  );

  sized_layout(&tree, root, Some(100.0), None);

  assert_point(tree.layout(first).location, Point::new(50.0, 0.0));
  assert_point(tree.layout(second).location, Point::new(0.0, 0.0));
}

#[test]
fn a_measured_container_asks_its_items_for_the_first_baseline_it_is_asked_for() {
  let run = |reads_first_baseline| {
    let mut tree = TestTree::default();
    let inner = tree.push_leaf(
      TestStyle {
        size: Size::new(size_px(20.0), size_px(20.0)),
        ..TestStyle::default()
      },
      Size::new(20.0, 20.0),
      Some(7.0),
    );
    let column = tree.push_linear(TestStyle::default(), vec![inner]);
    let root = tree.push_grid_lanes(lanes_style(&[px(50.0)], &[]), vec![column]);
    let output = tree.compute_layout(
      root,
      LayoutInput::measure(
        Size::NONE,
        Size::NONE,
        Size::MAX_CONTENT,
        RequestedAxis::Both,
      )
      .reading_first_baseline(reads_first_baseline),
    );
    (output, tree.measure_inputs(inner).len())
  };

  let (read, read_probes) = run(true);
  assert_eq!(read.first_baseline, Some(7.0));
  assert_eq!(read_probes, 1);
  let (unread, unread_probes) = run(false);
  assert_eq!(unread.size, read.size);
  assert_eq!(unread_probes, 0);
}

#[test]
fn the_first_baseline_comes_from_the_items_that_open_each_track() {
  let mut tree = TestTree::default();
  let first = tree.push_leaf(leaf_style(10.0, 30.0), Size::new(10.0, 30.0), Some(5.0));
  let second = tree.push_leaf(leaf_style(10.0, 20.0), Size::new(10.0, 20.0), Some(8.0));
  let third = tree.push_leaf(leaf_style(10.0, 10.0), Size::new(10.0, 10.0), Some(2.0));
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, second, third],
  );

  assert_eq!(auto_layout(&tree, root).first_baseline, Some(5.0));

  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 30.0);
  let second = tree.push_leaf(leaf_style(10.0, 20.0), Size::new(10.0, 20.0), Some(8.0));
  let root = tree.push_grid_lanes(lanes_style(&[px(50.0), px(50.0)], &[]), vec![first, second]);

  assert_eq!(auto_layout(&tree, root).first_baseline, Some(8.0));

  let mut tree = TestTree::default();
  let first = tree.push_leaf(leaf_style(30.0, 20.0), Size::new(30.0, 20.0), Some(15.0));
  let second = tree.push_leaf(leaf_style(20.0, 20.0), Size::new(20.0, 20.0), Some(8.0));
  let root = tree.push_grid_lanes(lanes_style(&[], &[px(40.0), px(40.0)]), vec![first, second]);

  assert_eq!(auto_layout(&tree, root).first_baseline, Some(15.0));
}

#[test]
fn row_lanes_size_intrinsic_tracks_and_materialise_implicit_ones() {
  let mut tree = TestTree::default();
  let flowing = tree.push_intrinsic_leaf(
    TestStyle::default(),
    Size::new(10.0, 12.0),
    Size::new(10.0, 12.0),
  );
  let placed = styled(
    &mut tree,
    TestStyle {
      grid_row: Line::new(line(3), line(4)),
      ..leaf_style(10.0, 10.0)
    },
    10.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      auto_rows: implicit_tracks(vec![px(20.0)]),
      ..lanes_style(&[], &[min_content(), px(30.0)])
    },
    vec![flowing, placed],
  );

  let output = auto_layout(&tree, root);

  assert_size(output.size, Size::new(10.0, 62.0));
  assert_size(tree.layout(flowing).size, Size::new(10.0, 12.0));
  assert_point(tree.layout(placed).location, Point::new(0.0, 42.0));
}

#[test]
fn a_measure_goal_still_applies_order_modified_document_order() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 10.0);
  let second = fixed(&mut tree, 10.0, 30.0);
  let hoisted = styled(
    &mut tree,
    TestStyle {
      order: -1,
      ..leaf_style(10.0, 5.0)
    },
    10.0,
    5.0,
  );
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, second, hoisted],
  );

  assert_size(
    support::measure_layout(&tree, root, Size::NONE, Size::MAX_CONTENT).size,
    Size::new(100.0, 35.0),
  );
  assert_size(auto_layout(&tree, root).size, Size::new(100.0, 35.0));
}

#[test]
fn baseline_self_alignment_falls_back_to_start_in_the_grid_axis() {
  let mut tree = TestTree::default();
  let item = styled(
    &mut tree,
    TestStyle {
      direction: direction::T::Ltr,
      align_self: self_align(AlignFlags::BASELINE),
      justify_self: self_align(AlignFlags::BASELINE),
      ..leaf_style(20.0, 10.0)
    },
    20.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      direction: direction::T::Rtl,
      ..lanes_style(&[px(100.0)], &[])
    },
    vec![item],
  );

  sized_layout(&tree, root, Some(100.0), None);

  assert_point(tree.layout(item).location, Point::new(80.0, 0.0));
}

#[test]
fn layout_containment_suppresses_the_container_baseline() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(leaf_style(10.0, 30.0), Size::new(10.0, 30.0), Some(5.0));
  let root = tree.push_grid_lanes(
    TestStyle {
      containment: Contain::LAYOUT,
      ..lanes_style(&[px(50.0)], &[])
    },
    vec![item],
  );

  let output = auto_layout(&tree, root);

  assert_eq!(output.first_baseline, None);
  assert_size(output.content_size, Size::new(50.0, 30.0));
}

#[test]
fn committed_items_claim_grid_axis_independence_only_over_fixed_tracks() {
  let cases = [
    (vec![px(50.0)], Vec::new(), false, Size::new(true, false)),
    (vec![px(50.0)], Vec::new(), true, Size::new(true, false)),
    (
      vec![px(50.0), fr(1.0)],
      Vec::new(),
      false,
      Size::new(false, false),
    ),
    (
      vec![px(50.0), fr(1.0)],
      Vec::new(),
      true,
      Size::new(true, false),
    ),
    (vec![fr(1.0)], Vec::new(), true, Size::new(false, false)),
    (Vec::new(), vec![px(50.0)], false, Size::new(false, true)),
  ];
  for (index, (columns, rows, placed, expected)) in cases.into_iter().enumerate() {
    let mut tree = TestTree::default();
    tree.enable_cache();
    let mut style = leaf_style(20.0, 20.0);
    if placed {
      style.grid_column = Line::new(line(1), line(2));
      style.grid_row = Line::new(line(1), line(2));
    }
    let child = styled(&mut tree, style, 20.0, 20.0);
    let root = tree.push_grid_lanes(lanes_style(&columns, &rows), vec![child]);

    tree.compute_layout(
      root,
      LayoutInput::commit(
        Size::new(Some(50.0), Some(50.0)),
        Size::new(Some(50.0), Some(50.0)),
        Size::new(
          AvailableSpace::Definite(50.0),
          AvailableSpace::Definite(50.0),
        ),
        Size::new(true, true),
      ),
    );

    assert_eq!(
      tree.committed_input(child).unwrap().goal,
      LayoutGoal::Commit {
        content_independent: expected
      },
      "case {index}",
    );
  }
}

fn wide_bitmap(input: LeafMeasureInput) -> LeafMetrics {
  let known = input.known_dimensions;
  LeafMetrics::new(match (known.width, known.height) {
    (Some(width), Some(height)) => Size::new(width, height),
    (Some(width), None) => Size::new(width, width / 2.0),
    (None, Some(height)) => Size::new(height * 2.0, height),
    (None, None) => Size::new(40.0, 20.0),
  })
}

fn tall_bitmap(input: LeafMeasureInput) -> LeafMetrics {
  let known = input.known_dimensions;
  LeafMetrics::new(match (known.width, known.height) {
    (Some(width), Some(height)) => Size::new(width, height),
    (Some(width), None) => Size::new(width, width * 2.0),
    (None, Some(height)) => Size::new(height / 2.0, height),
    (None, None) => Size::new(20.0, 40.0),
  })
}

fn wide_ratio_item(tree: &mut TestTree, style: TestStyle) -> TestId {
  tree.push_measured_leaf(
    TestStyle {
      natural_size: Size::new(Some(40.0), Some(20.0)),
      ..style
    },
    wide_bitmap,
  )
}

fn tall_ratio_item(tree: &mut TestTree, style: TestStyle) -> TestId {
  tree.push_measured_leaf(
    TestStyle {
      natural_size: Size::new(Some(20.0), Some(40.0)),
      ..style
    },
    tall_bitmap,
  )
}

fn stretched() -> TestStyle {
  TestStyle {
    justify_self: self_align(AlignFlags::STRETCH),
    ..TestStyle::default()
  }
}

#[test]
fn stretched_ratio_items_take_their_stacking_size_from_their_lane() {
  let mut tree = TestTree::default();
  let items = (0..4)
    .map(|_| wide_ratio_item(&mut tree, stretched()))
    .collect::<Vec<_>>();
  let root = tree.push_grid_lanes(
    lanes_style(&[px(100.0), px(100.0), px(100.0)], &[]),
    items.clone(),
  );

  let output = sized_layout(&tree, root, Some(300.0), None);

  assert_size(output.size, Size::new(300.0, 100.0));
  for &item in &items {
    assert_size(tree.layout(item).size, Size::new(100.0, 50.0));
  }
  assert_eq!(
    locations(&tree, &items),
    vec![
      Point::new(0.0, 0.0),
      Point::new(100.0, 0.0),
      Point::new(200.0, 0.0),
      Point::new(0.0, 50.0),
    ]
  );
}

#[test]
fn normal_leaves_a_replaced_lanes_item_at_its_natural_size() {
  let mut tree = TestTree::default();
  let items = (0..4)
    .map(|_| wide_ratio_item(&mut tree, TestStyle::default()))
    .collect::<Vec<_>>();
  let root = tree.push_grid_lanes(
    lanes_style(&[px(100.0), px(100.0), px(100.0)], &[]),
    items.clone(),
  );

  let output = sized_layout(&tree, root, Some(300.0), None);

  assert_size(output.size, Size::new(300.0, 40.0));
  for &item in &items {
    assert_size(tree.layout(item).size, Size::new(40.0, 20.0));
  }
  assert_point(tree.layout(items[3]).location, Point::new(0.0, 20.0));
}

#[test]
fn grid_axis_self_alignment_decides_whether_a_ratio_item_fills_its_lane() {
  let cases = [
    (AlignFlags::STRETCH, Size::new(100.0, 50.0), 0.0),
    (AlignFlags::NORMAL, Size::new(40.0, 20.0), 0.0),
    (AlignFlags::START, Size::new(40.0, 20.0), 0.0),
    (AlignFlags::CENTER, Size::new(40.0, 20.0), 30.0),
    (AlignFlags::END, Size::new(40.0, 20.0), 60.0),
  ];
  for (alignment, expected, offset) in cases {
    let mut tree = TestTree::default();
    let item = wide_ratio_item(
      &mut tree,
      TestStyle {
        justify_self: self_align(alignment),
        ..TestStyle::default()
      },
    );
    let root = tree.push_grid_lanes(lanes_style(&[px(100.0)], &[]), vec![item]);

    sized_layout(&tree, root, Some(100.0), None);

    assert_size(tree.layout(item).size, expected);
    assert_point(tree.layout(item).location, Point::new(offset, 0.0));
  }
}

#[test]
fn justify_items_stretch_fills_every_lane() {
  let mut tree = TestTree::default();
  let wide = wide_ratio_item(&mut tree, TestStyle::default());
  let tall = tall_ratio_item(&mut tree, TestStyle::default());
  let root = tree.push_grid_lanes(
    TestStyle {
      justify_items: justify_items(AlignFlags::STRETCH),
      ..lanes_style(&[px(100.0), px(100.0)], &[])
    },
    vec![wide, tall],
  );

  let output = sized_layout(&tree, root, Some(200.0), None);

  assert_size(tree.layout(wide).size, Size::new(100.0, 50.0));
  assert_size(tree.layout(tall).size, Size::new(100.0, 200.0));
  assert_size(output.size, Size::new(200.0, 200.0));
}

#[test]
fn row_lanes_transfer_the_lane_height_into_the_stacking_width() {
  let mut tree = TestTree::default();
  let align_stretch = TestStyle {
    align_self: self_align(AlignFlags::STRETCH),
    ..TestStyle::default()
  };
  let wide = wide_ratio_item(&mut tree, align_stretch.clone());
  let tall = tall_ratio_item(&mut tree, align_stretch);
  let root = tree.push_grid_lanes(lanes_style(&[], &[px(100.0)]), vec![wide, tall]);

  let output = sized_layout(&tree, root, None, Some(100.0));

  assert_size(tree.layout(wide).size, Size::new(200.0, 100.0));
  assert_size(tree.layout(tall).size, Size::new(50.0, 100.0));
  assert_size(output.size, Size::new(250.0, 100.0));
  assert_point(tree.layout(tall).location, Point::new(200.0, 0.0));
}

#[test]
fn auto_and_flexible_lanes_size_from_ratio_items() {
  let mut auto_tree = TestTree::default();
  let auto_item = wide_ratio_item(&mut auto_tree, stretched());
  let auto_root = auto_tree.push_grid_lanes(
    lanes_style(&[support::track_auto(), support::track_auto()], &[]),
    vec![auto_item],
  );
  let auto_output = auto_layout(&auto_tree, auto_root);
  assert_size(auto_tree.layout(auto_item).size, Size::new(40.0, 20.0));
  assert_size(auto_output.size, Size::new(80.0, 20.0));

  let mut flex_tree = TestTree::default();
  let flex_item = wide_ratio_item(&mut flex_tree, stretched());
  let flex_root = flex_tree.push_grid_lanes(lanes_style(&[fr(1.0), fr(1.0)], &[]), vec![flex_item]);
  let flex_output = sized_layout(&flex_tree, flex_root, Some(300.0), None);
  assert_size(flex_tree.layout(flex_item).size, Size::new(150.0, 75.0));
  assert_size(flex_output.size, Size::new(300.0, 75.0));
}

#[test]
fn a_max_content_minimum_sizes_a_flexible_lane_of_a_definite_container() {
  for (minimum, expected) in [
    (support::breadth_max_content(), 300.0),
    (support::breadth_auto(), 50.0),
  ] {
    let mut tree = TestTree::default();
    let item = tree.push_intrinsic_leaf(stretched(), Size::new(20.0, 10.0), Size::new(300.0, 10.0));
    let lane = support::track_minmax(minimum, support::breadth_fr(0.5));
    let root = tree.push_grid_lanes(lanes_style(&[lane], &[]), vec![item]);
    sized_layout(&tree, root, Some(100.0), None);
    assert_close(tree.layout(item).size.width, expected);
  }
}

#[test]
fn a_spanning_ratio_item_stretches_across_its_lanes_and_their_gutter() {
  let mut tree = TestTree::default();
  let spanning = wide_ratio_item(
    &mut tree,
    TestStyle {
      grid_column: Line::new(line(1), span(2)),
      ..stretched()
    },
  );
  let following = wide_ratio_item(&mut tree, stretched());
  let root = tree.push_grid_lanes(
    TestStyle {
      gap: Size::new(gap_px(20.0), gap_px(20.0)),
      ..lanes_style(&[px(100.0), px(100.0)], &[])
    },
    vec![spanning, following],
  );

  let output = sized_layout(&tree, root, Some(220.0), None);

  assert_size(tree.layout(spanning).size, Size::new(220.0, 110.0));
  assert_size(tree.layout(following).size, Size::new(100.0, 50.0));
  assert_point(tree.layout(following).location, Point::new(0.0, 130.0));
  assert_size(output.size, Size::new(220.0, 180.0));
}

#[test]
fn item_min_and_max_sizes_clamp_a_lanes_transfer() {
  let cases = [
    (
      Size::new(size_auto(), size_auto()),
      Size::new(max_px(60.0), support::max_none()),
      Size::new(60.0, 30.0),
    ),
    (
      Size::new(size_px(160.0), size_auto()),
      Size::new(support::max_none(), support::max_none()),
      Size::new(160.0, 80.0),
    ),
    (
      Size::new(size_auto(), size_auto()),
      Size::new(support::max_none(), max_px(20.0)),
      Size::new(100.0, 20.0),
    ),
  ];
  for (min_size, max_size, expected) in cases {
    let mut tree = TestTree::default();
    let item = wide_ratio_item(
      &mut tree,
      TestStyle {
        min_size,
        max_size,
        ..stretched()
      },
    );
    let root = tree.push_grid_lanes(lanes_style(&[px(100.0)], &[]), vec![item]);

    sized_layout(&tree, root, Some(100.0), None);
    assert_size(tree.layout(item).size, expected);
  }
}

#[test]
fn a_ratio_item_stacks_with_fixed_and_content_sized_neighbours() {
  let mut tree = TestTree::default();
  let image = wide_ratio_item(&mut tree, stretched());
  let box_item = fixed(&mut tree, 80.0, 30.0);
  let content_item = styled(&mut tree, TestStyle::default(), 30.0, 16.0);
  let root = tree.push_grid_lanes(
    TestStyle {
      gap: Size::new(gap_px(0.0), gap_px(10.0)),
      ..lanes_style(&[px(100.0)], &[])
    },
    vec![image, box_item, content_item],
  );

  let output = sized_layout(&tree, root, Some(100.0), None);

  assert_size(tree.layout(image).size, Size::new(100.0, 50.0));
  assert_size(tree.layout(box_item).size, Size::new(80.0, 30.0));
  assert_size(tree.layout(content_item).size, Size::new(100.0, 16.0));
  assert_point(tree.layout(box_item).location, Point::new(0.0, 60.0));
  assert_point(tree.layout(content_item).location, Point::new(0.0, 100.0));
  assert_size(output.size, Size::new(100.0, 116.0));
}

#[test]
fn fit_tolerance_moves_ratio_items_without_resizing_them() {
  let wide_lane = Size::new(100.0, 50.0);
  let narrow_lane = Size::new(50.0, 25.0);
  let cases = [
    (
      tolerance_px(0.0),
      vec![
        (Point::new(0.0, 0.0), wide_lane),
        (Point::new(100.0, 0.0), narrow_lane),
        (Point::new(100.0, 25.0), narrow_lane),
        (Point::new(0.0, 50.0), wide_lane),
      ],
    ),
    (
      tolerance_infinite(),
      vec![
        (Point::new(0.0, 0.0), wide_lane),
        (Point::new(100.0, 0.0), narrow_lane),
        (Point::new(0.0, 50.0), wide_lane),
        (Point::new(100.0, 25.0), narrow_lane),
      ],
    ),
  ];
  for (tolerance, expected) in cases {
    let mut tree = TestTree::default();
    let items = (0..4)
      .map(|_| wide_ratio_item(&mut tree, stretched()))
      .collect::<Vec<_>>();
    let root = tree.push_grid_lanes(
      TestStyle {
        fit_tolerance: tolerance,
        ..lanes_style(&[px(100.0), px(50.0)], &[])
      },
      items.clone(),
    );

    sized_layout(&tree, root, Some(150.0), None);

    for (&item, (location, size)) in items.iter().zip(expected) {
      assert_point(tree.layout(item).location, location);
      assert_size(tree.layout(item).size, size);
    }
  }
}

#[test]
fn a_scrolling_grid_lanes_container_counts_its_items_margin_areas() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 20.0, 30.0);
  let last = styled(
    &mut tree,
    TestStyle {
      margin: Edges {
        bottom: margin_px(20.0),
        ..Edges::uniform(margin_px(0.0))
      },
      ..leaf_style(20.0, 30.0)
    },
    20.0,
    30.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..lanes_style(&[px(20.0)], &[])
    },
    vec![first, last],
  );

  let output = sized_layout(&tree, root, Some(20.0), Some(40.0));

  assert_point(tree.layout(last).location, Point::new(0.0, 30.0));
  assert_size(output.content_size, Size::new(20.0, 80.0));
}

fn placed_fit_content_lanes(
  style: TestStyle,
  content: impl FnOnce(&mut TestTree) -> Vec<TestId>,
) -> (TestTree, Vec<TestId>, Layout) {
  let mut tree = TestTree::default();
  let children = content(&mut tree);
  let target = tree.push_grid_lanes(
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges::uniform(inset_px(0.0)),
      size: Size::new(
        stylo::values::computed::Size::FitContent,
        stylo::values::computed::Size::FitContent,
      ),
      margin: Edges::uniform(margin_auto()),
      ..style
    },
    children.clone(),
  );
  let layout = tree.with_layout_state(true, |tree, state| {
    crate::layout_engine::compute::compute_absolute_layout(
      tree,
      state,
      tree.node(target),
      Size::new(800.0, 600.0),
      false,
      Point::ZERO,
    )
  });
  (tree, children, layout)
}

fn two_fixed(tree: &mut TestTree) -> Vec<TestId> {
  vec![fixed(tree, 100.0, 50.0), fixed(tree, 100.0, 50.0)]
}

#[test]
fn fit_content_lanes_take_their_columns_max_content_width() {
  for columns in [
    vec![fr(1.0), fr(1.0)],
    vec![support::track_auto(), support::track_auto()],
    vec![px(100.0), px(100.0)],
  ] {
    let (tree, items, layout) = placed_fit_content_lanes(lanes_style(&columns, &[]), two_fixed);
    assert_size(layout.size, Size::new(200.0, 50.0));
    assert_point(layout.location, Point::new(300.0, 275.0));
    assert_eq!(
      locations(&tree, &items),
      vec![Point::ZERO, Point::new(100.0, 0.0)]
    );
  }
}

#[test]
fn fit_content_lanes_across_rows_take_their_max_content_height() {
  let (tree, items, layout) =
    placed_fit_content_lanes(lanes_style(&[], &[fr(1.0), fr(1.0)]), two_fixed);
  assert_size(layout.size, Size::new(100.0, 100.0));
  assert_point(layout.location, Point::new(350.0, 250.0));
  assert_eq!(
    locations(&tree, &items),
    vec![Point::ZERO, Point::new(0.0, 50.0)]
  );
}

#[test]
fn flex_start_lanes_item_of_a_column_flex_container_fits_its_content() {
  let mut tree = TestTree::default();
  let items = two_fixed(&mut tree);
  let lanes = tree.push_grid_lanes(
    TestStyle {
      align_self: self_align(AlignFlags::FLEX_START),
      ..lanes_style(&[fr(1.0), fr(1.0)], &[])
    },
    items,
  );
  let root = tree.push_flex(
    TestStyle {
      flex_direction: stylo::computed_values::flex_direction::T::Column,
      ..TestStyle::default()
    },
    vec![lanes],
  );
  sized_layout(&tree, root, Some(800.0), Some(600.0));
  assert_size(tree.layout(lanes).size, Size::new(200.0, 50.0));
}

#[test]
fn fit_content_lanes_size_the_grid_axis_once_more_only_on_overflow() {
  let runs = |tree: &TestTree, item: TestId| {
    tree
      .measure_inputs(item)
      .iter()
      .filter(|input| input.available_space.width == AvailableSpace::MaxContent)
      .count()
  };
  let leaf = |tree: &mut TestTree, max: f32| {
    tree.push_intrinsic_leaf(
      TestStyle::default(),
      Size::new(40.0, 10.0),
      Size::new(max, 10.0),
    )
  };
  let style = || lanes_style(&[support::track_auto()], &[]);

  let mut tree = TestTree::default();
  let item = leaf(&mut tree, 100.0);
  let root = tree.push_grid_lanes(style(), vec![item]);
  sized_layout(&tree, root, Some(800.0), Some(600.0));
  assert_eq!(runs(&tree, item), 1);

  for (max_content, width, expected) in [(100.0, 100.0, 2), (1000.0, 800.0, 3)] {
    let (tree, items, layout) =
      placed_fit_content_lanes(style(), |tree| vec![leaf(tree, max_content)]);
    assert_close(layout.size.width, width);
    assert_eq!(runs(&tree, items[0]), expected, "{max_content}");
  }
}

#[test]
fn fit_content_lanes_with_a_contained_inline_axis_take_their_substituted_width() {
  let style = TestStyle {
    containment: Contain::INLINE_SIZE,
    contain_intrinsic_width: support::contain_intrinsic_px(300.0),
    ..lanes_style(&[fr(1.0), fr(1.0)], &[])
  };
  let (tree, items, layout) = placed_fit_content_lanes(style, two_fixed);
  assert_size(layout.size, Size::new(300.0, 50.0));
  assert_eq!(
    locations(&tree, &items),
    vec![Point::ZERO, Point::new(150.0, 0.0)]
  );
}

#[test]
fn the_last_baseline_comes_from_the_items_placed_last_in_each_track() {
  let leaf = |tree: &mut TestTree, height: f32, last: Option<f32>| {
    tree.push_baseline_leaf(
      leaf_style(10.0, height),
      Size::new(10.0, height),
      Some(2.0),
      last,
    )
  };
  let mut tree = TestTree::default();
  let first = leaf(&mut tree, 30.0, Some(25.0));
  let second = leaf(&mut tree, 20.0, Some(15.0));
  let third = leaf(&mut tree, 10.0, Some(6.0));
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, second, third],
  );

  let output = auto_layout(&tree, root);
  assert_point(tree.layout(third).location, Point::new(50.0, 20.0));
  assert_eq!(output.first_baseline, Some(2.0));
  assert_eq!(output.last_baseline, Some(26.0));

  let mut tree = TestTree::default();
  let first = leaf(&mut tree, 30.0, Some(25.0));
  let second = leaf(&mut tree, 20.0, Some(15.0));
  let third = leaf(&mut tree, 10.0, None);
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, second, third],
  );

  assert_eq!(auto_layout(&tree, root).last_baseline, Some(25.0));

  let mut tree = TestTree::default();
  let first = tree.push_baseline_leaf(
    leaf_style(30.0, 20.0),
    Size::new(30.0, 20.0),
    Some(5.0),
    Some(15.0),
  );
  let second = tree.push_baseline_leaf(
    leaf_style(20.0, 20.0),
    Size::new(20.0, 20.0),
    Some(4.0),
    Some(8.0),
  );
  let root = tree.push_grid_lanes(lanes_style(&[], &[px(40.0), px(40.0)]), vec![first, second]);

  let output = auto_layout(&tree, root);
  assert_eq!(output.first_baseline, Some(5.0));
  assert_eq!(output.last_baseline, Some(48.0));
}

#[test]
fn last_baseline_self_alignment_falls_back_to_end_in_the_grid_axis() {
  let mut tree = TestTree::default();
  let item = styled(
    &mut tree,
    TestStyle {
      direction: direction::T::Ltr,
      align_self: self_align(AlignFlags::LAST_BASELINE),
      justify_self: self_align(AlignFlags::LAST_BASELINE),
      ..leaf_style(20.0, 10.0)
    },
    20.0,
    10.0,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      direction: direction::T::Rtl,
      ..lanes_style(&[px(100.0)], &[])
    },
    vec![item],
  );

  sized_layout(&tree, root, Some(100.0), None);

  assert_point(tree.layout(item).location, Point::new(0.0, 0.0));
}

#[test]
fn layout_containment_suppresses_the_container_last_baseline() {
  let mut tree = TestTree::default();
  let item = tree.push_baseline_leaf(
    leaf_style(10.0, 30.0),
    Size::new(10.0, 30.0),
    Some(5.0),
    Some(25.0),
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      containment: Contain::LAYOUT,
      ..lanes_style(&[px(50.0)], &[])
    },
    vec![item],
  );

  assert_eq!(auto_layout(&tree, root).last_baseline, None);
}

#[test]
fn a_requested_last_baseline_asks_the_items_that_may_close_a_track() {
  let mut tree = TestTree::default();
  let line = |tree: &mut TestTree, height: f32, baseline: f32| {
    tree.push_baseline_leaf(
      leaf_style(40.0, height),
      Size::new(40.0, height),
      Some(baseline),
      Some(baseline),
    )
  };
  let upper = line(&mut tree, 10.0, 8.0);
  let lower = line(&mut tree, 12.0, 9.0);
  let flex = tree.push_flex(
    TestStyle {
      display: Display::Flex,
      size: Size::new(size_px(40.0), size_auto()),
      flex_wrap: stylo::computed_values::flex_wrap::T::WRAP,
      align_items: support::items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    vec![upper, lower],
  );
  let lanes = tree.push_grid_lanes(
    TestStyle {
      size: Size::new(size_px(40.0), size_auto()),
      ..lanes_style(&[px(40.0)], &[])
    },
    vec![flex],
  );
  let beside = tree.push_baseline_leaf(
    leaf_style(20.0, 20.0),
    Size::new(20.0, 20.0),
    Some(15.0),
    Some(15.0),
  );
  let root = tree.push_flex(
    TestStyle {
      display: Display::Flex,
      align_items: support::items(AlignFlags::LAST_BASELINE),
      ..TestStyle::default()
    },
    vec![lanes, beside],
  );

  let output = sized_layout(&tree, root, Some(100.0), None);

  assert_size(tree.layout(lanes).size, Size::new(40.0, 22.0));
  assert_close(tree.layout(beside).location.y, 4.0);
  assert_eq!(output.last_baseline, Some(19.0));
}

fn aggregation_fixture(rows: bool) -> (TestTree, TestId) {
  let tracks = vec![
    support::track_auto(),
    max_content(),
    support::track_fit_content(support::breadth_px(45.0)),
    fr(1.0),
    support::track_minmax(support::breadth_px(0.0), support::breadth_fr(2.0)),
    min_content(),
    support::track_minmax(support::breadth_auto(), support::breadth_px(30.0)),
    support::track_minmax(support::breadth_auto(), support::breadth_min_content()),
  ];
  let along = |width: f32, height: f32| {
    if rows {
      Size::new(height, width)
    } else {
      Size::new(width, height)
    }
  };
  let grid_axis = |style: &mut TestStyle, lines: Line<stylo::values::computed::GridLine>| {
    if rows {
      style.grid_row = lines;
    } else {
      style.grid_column = lines;
    }
  };
  let mut tree = TestTree::default();
  let mut children = Vec::new();
  for (index, (min, max)) in [
    (20.0, 70.0),
    (35.0, 50.0),
    (5.0, 90.0),
    (60.0, 60.0),
    (12.0, 48.0),
  ]
  .into_iter()
  .enumerate()
  {
    let mut style = TestStyle::default();
    match index {
      1 => style.min_size = along(40.0, 0.0).map(size_px),
      2 => style.max_size = along(25.0, 1000.0).map(max_px),
      3 => style.overflow = Point::new(Overflow::Hidden, Overflow::Hidden),
      4 => style.size = along(55.0, 10.0).map(size_px),
      _ => {}
    }
    children.push(tree.push_intrinsic_leaf(style, along(min, 10.0), along(max, 10.0)));
  }
  for (start, min, max) in [
    (2, 15.0, 80.0),
    (4, 30.0, 40.0),
    (8, 10.0, 55.0),
    (4, 50.0, 65.0),
  ] {
    let mut style = TestStyle::default();
    grid_axis(&mut style, Line::new(line(start), line(start + 1)));
    children.push(tree.push_intrinsic_leaf(style, along(min, 10.0), along(max, 10.0)));
  }
  let mut spanning = TestStyle::default();
  grid_axis(
    &mut spanning,
    Line::new(span(2), support::grid_auto_placement()),
  );
  children.push(tree.push_intrinsic_leaf(spanning, along(40.0, 10.0), along(120.0, 10.0)));
  let mut placed_span = TestStyle::default();
  grid_axis(&mut placed_span, Line::new(line(5), line(7)));
  children.push(tree.push_intrinsic_leaf(placed_span, along(30.0, 10.0), along(90.0, 10.0)));
  let style = if rows {
    lanes_style(&[], &tracks)
  } else {
    lanes_style(&tracks, &[])
  };
  let root = tree.push_grid_lanes(style, children);
  (tree, root)
}

#[test]
fn aggregated_span_one_sizing_matches_per_position_sizing() {
  for rows in [false, true] {
    for space in [
      AvailableSpace::MaxContent,
      AvailableSpace::MinContent,
      AvailableSpace::Definite(200.0),
      AvailableSpace::Definite(900.0),
    ] {
      let (tree, root) = aggregation_fixture(rows);
      let available = if rows {
        Size::new(AvailableSpace::MaxContent, space)
      } else {
        Size::new(space, AvailableSpace::MaxContent)
      };
      let output = support::perform_layout(&tree, root, Size::NONE, available);
      assert!(output.size.width > 0.0 && output.size.height > 0.0);
    }
    let (tree, root) = aggregation_fixture(rows);
    let output = if rows {
      sized_layout(&tree, root, None, Some(500.0))
    } else {
      sized_layout(&tree, root, Some(500.0), None)
    };
    assert!(output.size.width > 0.0 && output.size.height > 0.0);
  }
}

#[test]
fn a_definite_preferred_size_is_the_automatic_minimum_of_an_auto_track() {
  let mut tree = TestTree::default();
  let mut children = Vec::new();
  for row in [Some(1), Some(2), Some(3), None] {
    let mut style = leaf_style(100.0, 100.0);
    if let Some(row) = row {
      style.grid_row = Line::new(line(row), support::grid_auto_placement());
    }
    children.push(tree.push_leaf(style, Size::ZERO, None));
  }
  let auto = support::track_auto;
  let root = tree.push_grid_lanes(
    TestStyle {
      size: Size::new(size_px(300.0), size_px(100.0)),
      ..lanes_style(&[], &[auto(), auto(), auto()])
    },
    children.clone(),
  );

  assert_size(auto_layout(&tree, root).size, Size::new(300.0, 100.0));
  assert_eq!(
    locations(&tree, &children),
    vec![
      Point::new(0.0, 0.0),
      Point::new(0.0, 100.0),
      Point::new(0.0, 200.0),
      Point::new(100.0, 0.0),
    ]
  );
}

#[test]
fn a_ratio_sized_block_axis_grows_to_its_content() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(leaf_style(100.0, 100.0), Size::ZERO, None);
  let root = tree.push_grid_lanes(
    TestStyle {
      size: Size::new(size_px(100.0), size_auto()),
      max_size: Size::new(max_px(50.0), support::max_none()),
      aspect_ratio: support::ratio(2.0),
      align_content: content(AlignFlags::CENTER),
      ..lanes_style(&[], &[support::track_auto()])
    },
    vec![item],
  );

  assert_size(auto_layout(&tree, root).size, Size::new(50.0, 100.0));
  assert_point(tree.layout(item).location, Point::new(0.0, 0.0));
}

#[test]
fn auto_fill_counts_against_the_max_size_when_the_parent_imposes_the_size() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(
    TestStyle {
      size: Size::new(size_px(300.0), support::size_pct(1.0)),
      grid_row: Line::new(line(-2), support::grid_auto_placement()),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );
  let root = tree.push_grid_lanes(
    TestStyle {
      max_size: Size::new(support::max_pct(0.5), support::max_pct(0.8)),
      template_rows: template_values(
        vec![track_repeat(TestRepeatCount::AutoFill, vec![px(50.0)])],
        0,
      ),
      ..lanes_style(&[], &[])
    },
    vec![item],
  );
  let wrapper = tree.push_linear(
    TestStyle {
      display: Display::Linear,
      size: Size::new(size_px(600.0), size_px(250.0)),
      ..TestStyle::default()
    },
    vec![root],
  );
  support::perform_layout(
    &tree,
    wrapper,
    Size::NONE,
    Size::new(
      AvailableSpace::Definite(800.0),
      AvailableSpace::Definite(600.0),
    ),
  );

  assert_size(tree.layout(root).size, Size::new(300.0, 200.0));
  assert_point(tree.layout(item).location, Point::new(0.0, 150.0));
  assert_size(tree.layout(item).size, Size::new(300.0, 50.0));
}

fn two_word_paragraph(input: LeafMeasureInput) -> LeafMetrics {
  let width = input
    .known_dimensions
    .width
    .unwrap_or(match input.available_space.width {
      AvailableSpace::MinContent => 54.0,
      AvailableSpace::MaxContent => 108.0,
      AvailableSpace::Definite(width) => width.clamp(54.0, 108.0),
    });
  let lines = if width < 108.0 { 2.0 } else { 1.0 };
  LeafMetrics::new(Size::new(
    width,
    input.known_dimensions.height.unwrap_or(15.0 * lines),
  ))
}

#[test]
fn a_stacking_axis_keyword_is_resolved_before_the_grid_axis_is_sized() {
  let mut tree = TestTree::default();
  let children = (1..=3)
    .map(|row| {
      tree.push_measured_leaf(
        TestStyle {
          size: Size::new(support::size_min_content(), size_auto()),
          grid_row: Line::new(line(row), support::grid_auto_placement()),
          ..TestStyle::default()
        },
        two_word_paragraph,
      )
    })
    .collect::<Vec<_>>();
  let auto = support::track_auto;
  let root = tree.push_grid_lanes(
    lanes_style(&[], &[auto(), auto(), auto()]),
    children.clone(),
  );

  assert_size(auto_layout(&tree, root).size, Size::new(54.0, 90.0));
  for (&child, top) in children.iter().zip([0.0, 30.0, 60.0]) {
    assert_point(tree.layout(child).location, Point::new(0.0, top));
    assert_size(tree.layout(child).size, Size::new(54.0, 30.0));
  }
}

#[test]
fn stacking_axis_percentages_resolve_against_the_content_box() {
  let mut tree = TestTree::default();
  let percent = tree.push_leaf(
    TestStyle {
      size: Size::new(support::size_pct(1.0), size_auto()),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );
  let half = tree.push_leaf(
    TestStyle {
      size: Size::new(support::size_pct(0.5), size_auto()),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );
  let content_sized = tree.push_leaf(TestStyle::default(), Size::new(10.0, 10.0), None);
  let root = tree.push_grid_lanes(
    TestStyle {
      size: Size::new(size_px(100.0), size_auto()),
      ..lanes_style(&[], &[px(20.0), px(20.0), px(20.0)])
    },
    vec![percent, half, content_sized],
  );

  assert_size(auto_layout(&tree, root).size, Size::new(100.0, 60.0));
  assert_size(tree.layout(percent).size, Size::new(100.0, 20.0));
  assert_size(tree.layout(half).size, Size::new(50.0, 20.0));
  assert_size(tree.layout(content_sized).size, Size::new(10.0, 20.0));
}

#[test]
fn display_none_child_stays_hidden_at_its_document_order_after_commit() {
  let mut tree = TestTree::default();
  let first = fixed(&mut tree, 10.0, 20.0);
  let hidden = styled(
    &mut tree,
    TestStyle {
      display: Display::None,
      ..leaf_style(10.0, 90.0)
    },
    10.0,
    90.0,
  );
  let second = fixed(&mut tree, 10.0, 10.0);
  let root = tree.push_grid_lanes(
    lanes_style(&[px(50.0), px(50.0)], &[]),
    vec![first, hidden, second],
  );

  auto_layout(&tree, root);

  let hidden_mark = tree.with_layout_state(true, |tree, state| {
    LayoutTree::layout(tree, state, tree.node(hidden)).is_hidden()
  });
  assert!(hidden_mark);
  assert_eq!(tree.layout(hidden), Layout::with_order(1));
}

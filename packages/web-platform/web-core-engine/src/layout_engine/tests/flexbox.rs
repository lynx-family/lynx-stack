// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Spec-focused flexbox integration tests over a plain `Vec`-backed host.

use stylo::computed_values::{box_sizing, direction, flex_direction, flex_wrap};
use stylo::values::computed::{
  Display, FlexBasis, Inset, Margin, MaxSize, Overflow, PositionProperty,
};
use stylo::values::specified::align::AlignFlags;

use super::support;
use super::support::*;
use crate::layout_engine::compute::{
  LeafMeasureInput, LeafMetrics, NaturalSize, compute_absolute_layout, compute_leaf_layout,
};
use crate::layout_engine::geometry::{Edges, Point, Size};
use crate::layout_engine::style::{Contain, StyleSize};
use crate::layout_engine::tree::{
  AvailableSpace, Layout, LayoutGoal, LayoutInput, RequestedAxis, SizingMode,
};

#[test]
fn flex_grow_distributes_free_space_proportionally() {
  let mut tree = TestTree::default();
  let mut first_style = fixed_leaf_style(50.0, 20.0);
  first_style.flex_grow = nn(1.0);
  let first = tree.push_leaf(first_style, Size::new(50.0, 20.0), None);
  let mut second_style = fixed_leaf_style(50.0, 20.0);
  second_style.flex_grow = nn(2.0);
  let second = tree.push_leaf(second_style, Size::new(50.0, 20.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[first, second]);

  definite_layout(&tree, root, 300.0, 20.0);

  assert_close(tree.layout(first).size.width, 350.0 / 3.0);
  assert_close(tree.layout(second).size.width, 550.0 / 3.0);
  assert_close(tree.layout(second).location.x, 350.0 / 3.0);
}

#[test]
fn flex_grow_sum_below_one_leaves_part_of_the_free_space() {
  let mut tree = TestTree::default();
  let mut first_style = fixed_leaf_style(50.0, 20.0);
  first_style.flex_grow = nn(0.2);
  let first = tree.push_leaf(first_style, Size::new(50.0, 20.0), None);
  let mut second_style = fixed_leaf_style(50.0, 20.0);
  second_style.flex_grow = nn(0.2);
  let second = tree.push_leaf(second_style, Size::new(50.0, 20.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[first, second]);

  definite_layout(&tree, root, 300.0, 20.0);

  assert_close(tree.layout(first).size.width, 90.0);
  assert_close(tree.layout(second).size.width, 90.0);
  assert_close(tree.layout(second).location.x, 90.0);
}

#[test]
fn a_largest_finite_flex_factor_takes_its_share_without_overflowing() {
  let grow = |factors: &[f32]| {
    let mut tree = TestTree::default();
    let items: Vec<_> = factors
      .iter()
      .map(|&factor| {
        let mut style = fixed_leaf_style(0.0, 20.0);
        style.flex_grow = nn(factor);
        tree.push_leaf(style, Size::new(0.0, 20.0), None)
      })
      .collect();
    let root = flex_container(&mut tree, TestStyle::default(), &items);
    definite_layout(&tree, root, 100.0, 20.0);
    items
      .iter()
      .map(|&item| tree.layout(item).size.width)
      .collect::<Vec<_>>()
  };
  let widths = grow(&[f32::MAX, 1.0]);
  assert_close(widths[0], 100.0);
  assert_close(widths[1], 0.0);
  let widths = grow(&[f32::MAX, f32::MAX]);
  assert_close(widths[0], 50.0);
  assert_close(widths[1], 50.0);

  let mut tree = TestTree::default();
  let items: Vec<_> = (0..2)
    .map(|_| {
      let mut style = fixed_leaf_style(100.0, 20.0);
      style.min_size.width = size_px(0.0);
      style.flex_shrink = nn(f32::MAX);
      tree.push_leaf(style, Size::new(100.0, 20.0), None)
    })
    .collect();
  let root = flex_container(&mut tree, TestStyle::default(), &items);
  definite_layout(&tree, root, 100.0, 20.0);
  assert_close(tree.layout(items[0]).size.width, 50.0);
  assert_close(tree.layout(items[1]).size.width, 50.0);
}

#[test]
fn flex_shrink_uses_scaled_flex_shrink_factors() {
  let mut tree = TestTree::default();
  let mut first_style = fixed_leaf_style(100.0, 20.0);
  first_style.min_size.width = size_px(0.0);
  let first = tree.push_leaf(first_style, Size::new(100.0, 20.0), None);
  let mut second_style = fixed_leaf_style(200.0, 20.0);
  second_style.min_size.width = size_px(0.0);
  let second = tree.push_leaf(second_style, Size::new(200.0, 20.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[first, second]);

  definite_layout(&tree, root, 180.0, 20.0);

  assert_close(tree.layout(first).size.width, 60.0);
  assert_close(tree.layout(second).size.width, 120.0);
  assert_close(tree.layout(second).location.x, 60.0);
}

#[test]
fn min_and_max_constraints_refreeze_flexible_items() {
  let mut grow_tree = TestTree::default();
  let mut capped_style = fixed_leaf_style(100.0, 20.0);
  capped_style.flex_grow = nn(1.0);
  capped_style.max_size.width = max_px(120.0);
  let capped = grow_tree.push_leaf(capped_style, Size::new(100.0, 20.0), None);
  let mut growing_style = fixed_leaf_style(100.0, 20.0);
  growing_style.flex_grow = nn(1.0);
  let growing = grow_tree.push_leaf(growing_style, Size::new(100.0, 20.0), None);
  let grow_root = flex_container(&mut grow_tree, TestStyle::default(), &[capped, growing]);

  definite_layout(&grow_tree, grow_root, 300.0, 20.0);
  assert_close(grow_tree.layout(capped).size.width, 120.0);
  assert_close(grow_tree.layout(growing).size.width, 180.0);

  let mut shrink_tree = TestTree::default();
  let mut floored_style = fixed_leaf_style(100.0, 20.0);
  floored_style.min_size.width = size_px(90.0);
  let floored = shrink_tree.push_leaf(floored_style, Size::new(100.0, 20.0), None);
  let mut shrinking_style = fixed_leaf_style(100.0, 20.0);
  shrinking_style.min_size.width = size_px(0.0);
  let shrinking = shrink_tree.push_leaf(shrinking_style, Size::new(100.0, 20.0), None);
  let shrink_root = flex_container(
    &mut shrink_tree,
    TestStyle::default(),
    &[floored, shrinking],
  );

  definite_layout(&shrink_tree, shrink_root, 160.0, 20.0);
  assert_close(shrink_tree.layout(floored).size.width, 90.0);
  assert_close(shrink_tree.layout(shrinking).size.width, 70.0);
}

#[test]
fn wrapping_accounts_for_column_and_row_gaps() {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 100.0, 20.0);
  let second = fixed_leaf(&mut tree, 100.0, 20.0);
  let third = fixed_leaf(&mut tree, 100.0, 20.0);
  let container_style = TestStyle {
    flex_wrap: flex_wrap::T::WRAP,
    gap: Size::new(gap_px(10.0), gap_px(5.0)),
    ..TestStyle::default()
  };
  let root = flex_container(&mut tree, container_style, &[first, second, third]);

  let output = perform_layout(
    &tree,
    root,
    Size::new(Some(210.0), None),
    Size::new(AvailableSpace::Definite(210.0), AvailableSpace::MaxContent),
  );

  assert_size(output.size, Size::new(210.0, 45.0));
  assert_point(tree.layout(first).location, Point::new(0.0, 0.0));
  assert_point(tree.layout(second).location, Point::new(110.0, 0.0));
  assert_point(tree.layout(third).location, Point::new(0.0, 25.0));
}

mod line_collection {
  use super::*;

  #[test]
  fn a_zero_sized_item_after_an_exact_fit_remains_on_the_current_line() {
    let mut tree = TestTree::default();
    let exact_fit = fixed_leaf(&mut tree, 50.0, 10.0);
    let zero_sized = fixed_leaf(&mut tree, 0.0, 6.0);
    let next_line = fixed_leaf(&mut tree, 10.0, 10.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        align_items: items(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      &[exact_fit, zero_sized, next_line],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(50.0), None),
      Size::new(AvailableSpace::Definite(50.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(50.0, 20.0));
    assert_point(tree.layout(exact_fit).location, Point::new(0.0, 0.0));
    assert_size(tree.layout(zero_sized).size, Size::new(0.0, 6.0));
    assert_point(tree.layout(zero_sized).location, Point::new(50.0, 0.0));
    assert_point(tree.layout(next_line).location, Point::new(0.0, 10.0));
  }

  #[test]
  fn an_oversized_first_item_forms_its_own_line() {
    let mut tree = TestTree::default();
    let oversized = tree.push_leaf(
      TestStyle {
        flex_shrink: nn(0.0),
        ..fixed_leaf_style(50.0, 10.0)
      },
      Size::new(50.0, 10.0),
      None,
    );
    let next = fixed_leaf(&mut tree, 10.0, 10.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        align_items: items(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      &[oversized, next],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(30.0), None),
      Size::new(AvailableSpace::Definite(30.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(30.0, 20.0));
    assert_size(tree.layout(oversized).size, Size::new(50.0, 10.0));
    assert_point(tree.layout(oversized).location, Point::new(0.0, 0.0));
    assert_point(tree.layout(next).location, Point::new(0.0, 10.0));
  }

  #[test]
  fn flexible_lengths_are_resolved_independently_for_each_line() {
    let mut tree = TestTree::default();
    let mut growing = |basis| {
      tree.push_leaf(
        TestStyle {
          flex_grow: nn(1.0),
          ..fixed_leaf_style(basis, 10.0)
        },
        Size::new(basis, 10.0),
        None,
      )
    };
    let first = growing(40.0);
    let second = growing(40.0);
    let third = growing(40.0);
    let fourth = growing(20.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        align_items: items(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      &[first, second, third, fourth],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(100.0, 20.0));
    assert_size(tree.layout(first).size, Size::new(50.0, 10.0));
    assert_size(tree.layout(second).size, Size::new(50.0, 10.0));
    assert_size(tree.layout(third).size, Size::new(60.0, 10.0));
    assert_size(tree.layout(fourth).size, Size::new(40.0, 10.0));
    assert_point(tree.layout(third).location, Point::new(0.0, 10.0));
    assert_point(tree.layout(fourth).location, Point::new(60.0, 10.0));
  }
}

fn direction_fixture(
  flex_direction: flex_direction::T,
  direction: direction::T,
) -> (TestTree, TestId, TestId, TestId) {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 20.0, 20.0);
  let second = fixed_leaf(&mut tree, 30.0, 30.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction,
      direction,
      align_items: items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[first, second],
  );
  (tree, root, first, second)
}

#[test]
fn row_column_reverse_and_rtl_resolve_physical_main_axes() {
  let cases = [
    (
      flex_direction::T::Row,
      direction::T::Ltr,
      Point::new(0.0, 0.0),
      Point::new(20.0, 0.0),
    ),
    (
      flex_direction::T::RowReverse,
      direction::T::Ltr,
      Point::new(80.0, 0.0),
      Point::new(50.0, 0.0),
    ),
    (
      flex_direction::T::Row,
      direction::T::Rtl,
      Point::new(80.0, 0.0),
      Point::new(50.0, 0.0),
    ),
    (
      flex_direction::T::RowReverse,
      direction::T::Rtl,
      Point::new(0.0, 0.0),
      Point::new(20.0, 0.0),
    ),
    (
      flex_direction::T::Column,
      direction::T::Ltr,
      Point::new(0.0, 0.0),
      Point::new(0.0, 20.0),
    ),
    (
      flex_direction::T::ColumnReverse,
      direction::T::Ltr,
      Point::new(0.0, 80.0),
      Point::new(0.0, 50.0),
    ),
  ];

  for (flex_direction, direction, expected_first, expected_second) in cases {
    let (tree, root, first, second) = direction_fixture(flex_direction, direction);
    definite_layout(&tree, root, 100.0, 100.0);
    assert_point(tree.layout(first).location, expected_first);
    assert_point(tree.layout(second).location, expected_second);
  }
}

#[test]
fn order_is_stable_and_layout_order_is_the_sorted_index() {
  let mut tree = TestTree::default();
  let mut style_a = fixed_leaf_style(10.0, 10.0);
  style_a.order = 1;
  let a = tree.push_leaf(style_a, Size::new(10.0, 10.0), None);
  let mut style_b = fixed_leaf_style(10.0, 10.0);
  style_b.order = 0;
  let b = tree.push_leaf(style_b, Size::new(10.0, 10.0), None);
  let mut style_c = fixed_leaf_style(10.0, 10.0);
  style_c.order = 0;
  let c = tree.push_leaf(style_c, Size::new(10.0, 10.0), None);
  let mut style_d = fixed_leaf_style(10.0, 10.0);
  style_d.order = 1;
  let d = tree.push_leaf(style_d, Size::new(10.0, 10.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[a, b, c, d]);

  definite_layout(&tree, root, 100.0, 20.0);

  for (node, expected_x, expected_order) in [(b, 0.0, 0), (c, 10.0, 1), (a, 20.0, 2), (d, 30.0, 3)]
  {
    assert_close(tree.layout(node).location.x, expected_x);
    assert_eq!(tree.layout(node).order, expected_order);
  }
}

#[test]
fn space_between_places_two_items_at_opposite_main_edges() {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 20.0, 10.0);
  let second = fixed_leaf(&mut tree, 20.0, 10.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::SPACE_BETWEEN),
      ..TestStyle::default()
    },
    &[first, second],
  );

  definite_layout(&tree, root, 100.0, 20.0);
  assert_close(tree.layout(first).location.x, 0.0);
  assert_close(tree.layout(second).location.x, 80.0);
}

#[test]
fn a_single_space_between_item_falls_back_to_main_start() {
  let mut tree = TestTree::default();
  let child = fixed_leaf(&mut tree, 20.0, 10.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::SPACE_BETWEEN),
      ..TestStyle::default()
    },
    &[child],
  );

  definite_layout(&tree, root, 100.0, 20.0);
  assert_point(tree.layout(child).location, Point::new(0.0, 0.0));
}

#[test]
fn a_main_start_auto_margin_consumes_space_before_justify_content() {
  let mut tree = TestTree::default();
  let mut auto_margin_style = fixed_leaf_style(20.0, 10.0);
  auto_margin_style.margin.left = margin_auto();
  let auto_margin = tree.push_leaf(auto_margin_style, Size::new(20.0, 10.0), None);
  let trailing = fixed_leaf(&mut tree, 20.0, 10.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::CENTER),
      ..TestStyle::default()
    },
    &[auto_margin, trailing],
  );

  definite_layout(&tree, root, 100.0, 20.0);
  assert_close(tree.layout(auto_margin).margin.left, 60.0);
  assert_close(tree.layout(auto_margin).location.x, 60.0);
  assert_close(tree.layout(trailing).location.x, 80.0);
}

mod alignment {
  use super::*;

  #[test]
  fn align_items_center_and_align_self_end_position_items_on_the_cross_axis() {
    let mut align_tree = TestTree::default();
    let centered = fixed_leaf(&mut align_tree, 20.0, 20.0);
    let mut end_style = fixed_leaf_style(20.0, 20.0);
    end_style.align_self = self_align(AlignFlags::FLEX_END);
    let ended = align_tree.push_leaf(end_style, Size::new(20.0, 20.0), None);
    let root = flex_container(
      &mut align_tree,
      TestStyle {
        align_items: items(AlignFlags::CENTER),
        ..TestStyle::default()
      },
      &[centered, ended],
    );

    definite_layout(&align_tree, root, 100.0, 60.0);
    assert_close(align_tree.layout(centered).location.y, 20.0);
    assert_close(align_tree.layout(ended).location.y, 40.0);
  }

  #[test]
  fn an_auto_cross_size_stretches_to_the_flex_line() {
    let mut stretch_tree = TestTree::default();
    let stretched = stretch_tree.push_leaf(TestStyle::default(), Size::new(20.0, 10.0), None);
    let root = flex_container(&mut stretch_tree, TestStyle::default(), &[stretched]);
    definite_layout(&stretch_tree, root, 100.0, 60.0);
    assert_close(stretch_tree.layout(stretched).size.height, 60.0);
  }

  #[test]
  fn a_cross_start_auto_margin_absorbs_free_space_before_alignment() {
    let mut margin_tree = TestTree::default();
    let mut auto_margin_style = fixed_leaf_style(20.0, 20.0);
    auto_margin_style.margin.top = margin_auto();
    let auto_margin = margin_tree.push_leaf(auto_margin_style, Size::new(20.0, 20.0), None);
    let root = flex_container(
      &mut margin_tree,
      TestStyle {
        align_items: items(AlignFlags::CENTER),
        ..TestStyle::default()
      },
      &[auto_margin],
    );

    definite_layout(&margin_tree, root, 100.0, 60.0);
    assert_close(margin_tree.layout(auto_margin).margin.top, 40.0);
    assert_close(margin_tree.layout(auto_margin).location.y, 40.0);
  }

  #[test]
  fn align_content_positions_multiple_lines_in_the_cross_axis() {
    let mut tree = TestTree::default();
    let first = fixed_leaf(&mut tree, 60.0, 10.0);
    let second = fixed_leaf(&mut tree, 60.0, 10.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        gap: Size::new(gap_px(0.0), gap_px(10.0)),
        align_content: content(AlignFlags::CENTER),
        align_items: items(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      &[first, second],
    );

    definite_layout(&tree, root, 100.0, 60.0);

    assert_close(tree.layout(first).location.y, 15.0);
    assert_close(tree.layout(second).location.y, 35.0);
  }

  #[test]
  fn baseline_alignment_uses_child_first_baselines() {
    let mut tree = TestTree::default();
    let first = tree.push_leaf(
      fixed_leaf_style(20.0, 20.0),
      Size::new(20.0, 20.0),
      Some(15.0),
    );
    let second = tree.push_leaf(
      fixed_leaf_style(20.0, 30.0),
      Size::new(20.0, 30.0),
      Some(10.0),
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        align_items: items(AlignFlags::BASELINE),
        ..TestStyle::default()
      },
      &[first, second],
    );

    let output = definite_layout(&tree, root, 100.0, 40.0);

    assert_close(tree.layout(first).location.y + 15.0, 15.0);
    assert_close(tree.layout(second).location.y + 10.0, 15.0);
    assert_eq!(output.first_baseline, Some(15.0));
  }

  fn linear_column_with_baseline(tree: &mut TestTree) -> (TestId, TestId) {
    let inner = tree.push_leaf(
      fixed_leaf_style(20.0, 20.0),
      Size::new(20.0, 20.0),
      Some(7.0),
    );
    (tree.push_linear(TestStyle::default(), vec![inner]), inner)
  }

  #[test]
  fn a_first_baseline_group_reads_a_linear_item_s_own_baseline() {
    let mut tree = TestTree::default();
    let first = tree.push_leaf(
      fixed_leaf_style(20.0, 20.0),
      Size::new(20.0, 20.0),
      Some(15.0),
    );
    let (column, _) = linear_column_with_baseline(&mut tree);
    let root = flex_container(
      &mut tree,
      TestStyle {
        align_items: items(AlignFlags::BASELINE),
        ..TestStyle::default()
      },
      &[first, column],
    );

    let output = definite_layout(&tree, root, 100.0, 40.0);

    assert_close(tree.layout(first).location.y, 0.0);
    assert_close(tree.layout(column).location.y, 8.0);
    assert_eq!(output.first_baseline, Some(15.0));
  }

  #[test]
  fn a_measured_container_asks_its_first_item_for_the_baseline_it_is_asked_for() {
    let run = |reads_first_baseline| {
      let mut tree = TestTree::default();
      let (column, inner) = linear_column_with_baseline(&mut tree);
      let root = flex_container(&mut tree, TestStyle::default(), &[column]);
      let output = tree.compute_layout(
        root,
        LayoutInput::measure(
          Size::new(Some(100.0), None),
          Size::new(Some(100.0), None),
          Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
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
}

#[test]
fn hidden_and_out_of_flow_children_do_not_participate_in_flexing() {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 20.0, 10.0);

  let hidden = tree.push_leaf(
    TestStyle {
      display: Display::None,
      ..fixed_leaf_style(1_000.0, 10.0)
    },
    Size::new(1_000.0, 10.0),
    None,
  );
  let absolute = tree.push_leaf(
    TestStyle {
      position: PositionProperty::Absolute,
      ..fixed_leaf_style(1_000.0, 10.0)
    },
    Size::new(1_000.0, 10.0),
    None,
  );
  let hoisted = tree.push_leaf(
    TestStyle {
      position: PositionProperty::Fixed,
      ..fixed_leaf_style(1_000.0, 10.0)
    },
    Size::new(1_000.0, 10.0),
    None,
  );
  let second = fixed_leaf(&mut tree, 20.0, 10.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::SPACE_BETWEEN),
      ..TestStyle::default()
    },
    &[first, hidden, absolute, hoisted, second],
  );

  definite_layout(&tree, root, 100.0, 20.0);

  assert_close(tree.layout(first).location.x, 0.0);
  assert_close(tree.layout(second).location.x, 80.0);
  assert!(tree.static_position(hoisted).is_some());
}

#[test]
fn display_contents_children_flex_as_items_of_the_box_ancestor() {
  let mut tree = TestTree::default();
  let grow = || TestStyle {
    flex_grow: nn(1.0),
    ..fixed_leaf_style(50.0, 20.0)
  };
  let first = tree.push_leaf(grow(), Size::new(50.0, 20.0), None);
  let lifted = tree.push_leaf(grow(), Size::new(50.0, 20.0), None);
  let nested = tree.push_leaf(grow(), Size::new(50.0, 20.0), None);
  let inner_wrapper = tree.push_contents(vec![nested]);
  let wrapper = tree.push_contents(vec![lifted, inner_wrapper]);
  let root = flex_container(&mut tree, TestStyle::default(), &[first, wrapper]);

  definite_layout(&tree, root, 300.0, 20.0);

  for (item, x) in [(first, 0.0), (lifted, 100.0), (nested, 200.0)] {
    assert_close(tree.layout(item).size.width, 100.0);
    assert_close(tree.layout(item).location.x, x);
  }
  for box_less in [wrapper, inner_wrapper] {
    assert_eq!(tree.layout(box_less), Layout::default());
  }
}

#[test]
fn display_contents_items_keep_their_own_order_and_hidden_handling() {
  let mut tree = TestTree::default();
  let last = tree.push_leaf(
    TestStyle {
      order: 1,
      ..fixed_leaf_style(20.0, 10.0)
    },
    Size::new(20.0, 10.0),
    None,
  );
  let hidden = tree.push_leaf(
    TestStyle {
      display: Display::None,
      ..fixed_leaf_style(1_000.0, 10.0)
    },
    Size::new(1_000.0, 10.0),
    None,
  );
  let wrapper = tree.push_contents(vec![last, hidden]);
  let first = fixed_leaf(&mut tree, 20.0, 10.0);
  let root = flex_container(&mut tree, TestStyle::default(), &[wrapper, first]);

  definite_layout(&tree, root, 100.0, 10.0);

  assert_close(tree.layout(first).location.x, 0.0);
  assert_close(tree.layout(last).location.x, 20.0);
  assert_eq!(tree.layout(hidden), Layout::with_order(1));
}

#[test]
fn measure_goal_does_not_write_durable_layouts() {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 40.0, 10.0);
  let second = fixed_leaf(&mut tree, 40.0, 20.0);
  let root = flex_container(&mut tree, TestStyle::default(), &[first, second]);
  let mut sentinel = Layout::with_order(0);
  sentinel.location = Point::new(123.0, 456.0);
  sentinel.size = Size::new(7.0, 8.0);
  tree.set_layout_for_testing(first, snapshot_layout(&sentinel));
  tree.set_layout_for_testing(second, snapshot_layout(&sentinel));
  tree.set_layout_for_testing(root, snapshot_layout(&sentinel));

  let output = tree.compute_layout(
    root,
    LayoutInput::measure(
      Size::new(Some(100.0), None),
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
      RequestedAxis::Both,
    ),
  );

  assert_size(output.size, Size::new(100.0, 20.0));
  assert_eq!(tree.layout_writes.get(), 0);
  assert_eq!(tree.layout(first), sentinel);
  assert_eq!(tree.layout(second), sentinel);
  assert_eq!(tree.layout(root), sentinel);
}

#[test]
fn leaf_measure_goal_preserves_the_single_axis_fast_path() {
  let mut tree = TestTree::default();
  let leaf = fixed_leaf(&mut tree, 40.0, 20.0);
  let known = Size::new(Some(40.0), Some(20.0));
  let parent = Size::new(Some(100.0), Some(100.0));
  let available = Size::new(
    AvailableSpace::Definite(100.0),
    AvailableSpace::Definite(100.0),
  );

  let measured = tree.compute_layout(
    leaf,
    LayoutInput::measure(known, parent, available, RequestedAxis::Horizontal),
  );
  assert_size(measured.size, Size::new(40.0, 20.0));
  assert_eq!(tree.leaf_measure_calls.get(), 0);

  let _ = tree.compute_layout(
    leaf,
    LayoutInput::measure(known, parent, available, RequestedAxis::Both),
  );
  assert_eq!(tree.leaf_measure_calls.get(), 1);

  let _ = tree.compute_layout(
    leaf,
    LayoutInput::commit(known, parent, available, Size::new(false, false)),
  );
  assert_eq!(tree.leaf_measure_calls.get(), 2);
}

#[test]
fn relative_insets_shift_visual_positions_without_affecting_flow() {
  let mut tree = TestTree::default();
  let mut first_style = fixed_leaf_style(20.0, 10.0);
  first_style.inset.left = inset_px(10.0);
  first_style.inset.top = inset_px(5.0);
  let first = tree.push_leaf(first_style, Size::new(20.0, 10.0), None);

  let mut second_style = fixed_leaf_style(20.0, 10.0);
  second_style.inset.right = inset_px(7.0);
  second_style.inset.bottom = inset_px(3.0);
  let second = tree.push_leaf(second_style, Size::new(20.0, 10.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      align_items: items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[first, second],
  );

  definite_layout(&tree, root, 100.0, 20.0);

  assert_point(tree.layout(first).location, Point::new(10.0, 5.0));
  assert_point(tree.layout(second).location, Point::new(13.0, -3.0));
}

#[test]
fn percentages_box_sizing_padding_and_gap_use_the_container_bases() {
  let mut tree = TestTree::default();
  let item_style = TestStyle {
    size: Size::new(size_px(20.0), size_px(10.0)),
    flex_basis: basis_px(20.0),
    padding: Edges {
      left: npx(10.0),
      right: npx(10.0),
      top: npx(0.0),
      bottom: npx(0.0),
    },
    ..TestStyle::default()
  };
  let first = tree.push_leaf(item_style.clone(), Size::new(20.0, 10.0), None);
  let second = tree.push_leaf(item_style, Size::new(20.0, 10.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      padding: Edges::uniform(npct(0.1)),
      border: Edges::uniform(border_px(5.0)),
      gap: Size::new(gap_pct(0.1), gap_px(0.0)),
      align_items: items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[first, second],
  );

  definite_layout(&tree, root, 200.0, 80.0);

  assert_point(tree.layout(first).location, Point::new(25.0, 25.0));
  assert_size(tree.layout(first).size, Size::new(40.0, 10.0));
  assert_point(tree.layout(second).location, Point::new(80.0, 25.0));
}

#[test]
fn automatic_minimum_size_depends_on_scroll_container_overflow() {
  let mut visible_tree = TestTree::default();
  let visible = visible_tree.push_leaf(fixed_leaf_style(100.0, 10.0), Size::new(100.0, 10.0), None);
  let root = flex_container(&mut visible_tree, TestStyle::default(), &[visible]);
  definite_layout(&visible_tree, root, 50.0, 10.0);
  assert_close(visible_tree.layout(visible).size.width, 100.0);

  let mut scroll_tree = TestTree::default();
  let mut scroll_style = fixed_leaf_style(100.0, 10.0);
  scroll_style.overflow = Point::new(Overflow::Hidden, Overflow::Hidden);
  let scroll = scroll_tree.push_leaf(scroll_style, Size::new(100.0, 10.0), None);
  let root = flex_container(&mut scroll_tree, TestStyle::default(), &[scroll]);
  definite_layout(&scroll_tree, root, 50.0, 10.0);
  assert_close(scroll_tree.layout(scroll).size.width, 50.0);
}

#[test]
fn column_wrapping_uses_rtl_and_wrap_reverse_for_cross_start() {
  for (wrap, expected) in [
    (
      flex_wrap::T::WRAP,
      [Point::new(50.0, 0.0), Point::new(40.0, 0.0)],
    ),
    (
      flex_wrap::T::WRAP_REVERSE,
      [Point::new(0.0, 0.0), Point::new(10.0, 0.0)],
    ),
  ] {
    let mut tree = TestTree::default();
    let mut child_style = fixed_leaf_style(10.0, 30.0);
    child_style.flex_basis = basis_px(30.0);
    let first = tree.push_leaf(child_style.clone(), Size::new(10.0, 30.0), None);
    let second = tree.push_leaf(child_style, Size::new(10.0, 30.0), None);
    let root = flex_container(
      &mut tree,
      TestStyle {
        direction: direction::T::Rtl,
        flex_direction: flex_direction::T::Column,
        flex_wrap: wrap,
        align_content: content(AlignFlags::FLEX_START),
        align_items: items(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      &[first, second],
    );

    definite_layout(&tree, root, 60.0, 50.0);
    assert_point(tree.layout(first).location, expected[0]);
    assert_point(tree.layout(second).location, expected[1]);
  }
}

#[test]
fn max_content_container_size_uses_flex_item_contributions() {
  fn intrinsic_fixture(grow: f32) -> (TestTree, TestId, TestId) {
    let mut tree = TestTree::default();
    let item = tree.push_leaf(
      TestStyle {
        flex_basis: basis_px(100.0),
        flex_grow: nn(grow),
        overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
        ..TestStyle::default()
      },
      Size::new(200.0, 10.0),
      None,
    );
    let root = flex_container(&mut tree, TestStyle::default(), &[item]);
    (tree, root, item)
  }

  let (inflexible_tree, root, item) = intrinsic_fixture(0.0);
  let output = perform_layout(&inflexible_tree, root, Size::NONE, Size::MAX_CONTENT);
  assert_close(output.size.width, 100.0);
  assert_close(inflexible_tree.layout(item).size.width, 100.0);

  let (flexible_tree, root, item) = intrinsic_fixture(1.0);
  let output = perform_layout(&flexible_tree, root, Size::NONE, Size::MAX_CONTENT);
  assert_close(output.size.width, 200.0);
  assert_close(flexible_tree.layout(item).size.width, 200.0);
}

#[test]
fn indefinite_percentage_flex_basis_falls_back_to_content_not_width() {
  for (flex_shrink, width) in [(1.0, 50.0), (0.0, 80.0)] {
    let mut tree = TestTree::default();
    let item = tree.push_leaf(
      TestStyle {
        size: Size::new(size_px(50.0), size_px(10.0)),
        flex_basis: basis_pct(0.5),
        flex_shrink: nn(flex_shrink),
        overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
        ..TestStyle::default()
      },
      Size::new(80.0, 10.0),
      None,
    );
    let root = flex_container(&mut tree, TestStyle::default(), &[item]);

    let output = perform_layout(&tree, root, Size::NONE, Size::MAX_CONTENT);
    assert_close(output.size.width, 50.0);
    assert_close(tree.layout(item).size.width, width);
  }
}

#[test]
fn border_box_zero_basis_keeps_a_negative_inner_base_during_flexing() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(
    TestStyle {
      box_sizing: box_sizing::T::BorderBox,
      flex_basis: basis_px(0.0),
      flex_grow: nn(0.5),
      min_size: Size::new(size_px(0.0), size_px(0.0)),
      padding: Edges {
        left: npx(20.0),
        right: npx(20.0),
        top: npx(0.0),
        bottom: npx(0.0),
      },
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  definite_layout(&tree, root, 100.0, 10.0);
  assert_close(tree.layout(item).size.width, 50.0);
}

#[test]
fn hoisted_static_position_is_the_aligned_margin_box_origin() {
  let mut tree = TestTree::default();
  let mut child_style = fixed_leaf_style(20.0, 10.0);
  child_style.position = PositionProperty::Fixed;
  child_style.margin.left = margin_px(5.0);
  child_style.margin.top = margin_px(3.0);
  let child = tree.push_leaf(child_style, Size::new(20.0, 10.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::CENTER),
      align_items: items(AlignFlags::CENTER),
      ..TestStyle::default()
    },
    &[child],
  );

  definite_layout(&tree, root, 100.0, 50.0);
  assert_eq!(tree.static_position(child), Some(Point::new(37.5, 18.5)));
}

#[test]
fn aspect_ratio_does_not_disable_cross_axis_stretch() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(
    TestStyle {
      size: Size::new(size_px(50.0), size_auto()),
      flex_basis: basis_px(50.0),
      aspect_ratio: ratio(1.0),
      ..TestStyle::default()
    },
    Size::new(50.0, 50.0),
    None,
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  definite_layout(&tree, root, 100.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(50.0, 100.0));
}

fn bitmap_leaf(input: LeafMeasureInput) -> LeafMetrics {
  let known = input.known_dimensions;
  LeafMetrics::new(match (known.width, known.height) {
    (Some(width), Some(height)) => Size::new(width, height),
    (Some(width), None) => Size::new(width, width / 2.0),
    (None, Some(height)) => Size::new(height * 2.0, height),
    (None, None) => Size::new(40.0, 20.0),
  })
}

fn tall_bitmap_leaf(input: LeafMeasureInput) -> LeafMetrics {
  let known = input.known_dimensions;
  LeafMetrics::new(match (known.width, known.height) {
    (Some(width), Some(height)) => Size::new(width, height),
    (Some(width), None) => Size::new(width, width * 2.0),
    (None, Some(height)) => Size::new(height / 2.0, height),
    (None, None) => Size::new(20.0, 40.0),
  })
}

fn replaced(style: TestStyle) -> TestStyle {
  TestStyle {
    natural_size: Size::new(Some(40.0), Some(20.0)),
    ..style
  }
}

#[test]
fn a_stretched_cross_size_reaches_the_flex_base_measurement() {
  for (flex_direction, expected) in [
    (flex_direction::T::Row, Size::new(200.0, 100.0)),
    (flex_direction::T::Column, Size::new(100.0, 50.0)),
  ] {
    let mut tree = TestTree::default();
    let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction,
        ..TestStyle::default()
      },
      &[item],
    );

    definite_layout(&tree, root, 100.0, 100.0);
    assert_size(tree.layout(item).size, expected);
  }
}

#[test]
fn a_stretched_cross_size_is_clamped_before_the_measurement_reads_it() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(
    TestStyle {
      max_size: Size::new(max_px(60.0), max_none()),
      ..TestStyle::default()
    },
    bitmap_leaf,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(60.0, 30.0));
}

#[test]
fn an_unstretched_item_measures_at_its_own_size() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      align_items: items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(40.0, 20.0));
}

#[test]
fn a_wrapping_container_does_not_pre_impose_the_stretched_cross_size() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      flex_wrap: flex_wrap::T::WRAP,
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(100.0, 20.0));
}

#[test]
fn normal_cross_alignment_stretches_replaced_flex_items() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(replaced(TestStyle::default()), bitmap_leaf);
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  definite_layout(&tree, root, 300.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(200.0, 100.0));
}

#[test]
fn a_stretched_cross_size_transfers_through_a_tall_ratio_too() {
  for (flex_direction, expected) in [
    (flex_direction::T::Row, Size::new(50.0, 100.0)),
    (flex_direction::T::Column, Size::new(100.0, 200.0)),
  ] {
    let mut tree = TestTree::default();
    let item = tree.push_measured_leaf(TestStyle::default(), tall_bitmap_leaf);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction,
        ..TestStyle::default()
      },
      &[item],
    );

    definite_layout(&tree, root, 100.0, 100.0);
    assert_size(tree.layout(item).size, expected);
  }
}

#[test]
fn an_item_the_container_will_not_stretch_measures_at_its_own_size() {
  let cases = [
    (AlignFlags::CENTER, margin_px(0.0)),
    (AlignFlags::FLEX_END, margin_px(0.0)),
    (AlignFlags::STRETCH, margin_auto()),
  ];
  for (align, cross_margin) in cases {
    let mut tree = TestTree::default();
    let item = tree.push_measured_leaf(
      TestStyle {
        align_self: self_align(align),
        margin: Edges {
          left: cross_margin,
          ..Edges::uniform(margin_px(0.0))
        },
        ..TestStyle::default()
      },
      bitmap_leaf,
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[item],
    );

    definite_layout(&tree, root, 100.0, 100.0);
    assert_size(tree.layout(item).size, Size::new(40.0, 20.0));
  }
}

#[test]
fn an_indefinite_container_cross_size_leaves_the_item_at_its_own_size() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  let output = perform_layout(
    &tree,
    root,
    Size::new(Some(300.0), None),
    Size::new(AvailableSpace::Definite(300.0), AvailableSpace::MaxContent),
  );
  assert_size(tree.layout(item).size, Size::new(40.0, 20.0));
  assert_close(output.size.height, 20.0);
}

#[test]
fn an_authored_cross_size_outranks_the_containers_stretch() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(
    TestStyle {
      size: Size::new(size_px(30.0), size_auto()),
      ..TestStyle::default()
    },
    bitmap_leaf,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(30.0, 15.0));
}

#[test]
fn a_cross_axis_minimum_raises_the_size_the_measurement_reads() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(
    TestStyle {
      min_size: Size::new(size_px(160.0), size_auto()),
      ..TestStyle::default()
    },
    bitmap_leaf,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 300.0);
  assert_size(tree.layout(item).size, Size::new(160.0, 80.0));
}

#[test]
fn an_authored_main_size_or_flex_basis_outranks_the_transfer() {
  for style in [
    TestStyle {
      flex_basis: basis_px(70.0),
      ..TestStyle::default()
    },
    TestStyle {
      size: Size::new(size_auto(), size_px(70.0)),
      ..TestStyle::default()
    },
  ] {
    let mut tree = TestTree::default();
    let item = tree.push_measured_leaf(style, bitmap_leaf);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[item],
    );

    definite_layout(&tree, root, 100.0, 300.0);
    assert_size(tree.layout(item).size, Size::new(100.0, 70.0));
  }
}

#[test]
fn shrinking_cannot_pull_a_transferred_base_size_below_its_automatic_minimum() {
  for (max_height, expected) in [(max_none(), 50.0), (max_px(40.0), 40.0)] {
    let mut tree = TestTree::default();
    let item = tree.push_measured_leaf(
      TestStyle {
        max_size: Size::new(max_none(), max_height),
        ..TestStyle::default()
      },
      bitmap_leaf,
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[item],
    );

    definite_layout(&tree, root, 100.0, 40.0);
    assert_size(tree.layout(item).size, Size::new(100.0, expected));
  }
}

#[test]
fn two_ratio_items_on_one_line_transfer_independently() {
  let mut tree = TestTree::default();
  let wide = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let tall = tree.push_measured_leaf(TestStyle::default(), tall_bitmap_leaf);
  let root = flex_container(&mut tree, TestStyle::default(), &[wide, tall]);

  definite_layout(&tree, root, 300.0, 100.0);
  assert_size(tree.layout(wide).size, Size::new(200.0, 100.0));
  assert_size(tree.layout(tall).size, Size::new(50.0, 100.0));
  assert_close(tree.layout(tall).location.x, 200.0);
}

#[test]
fn a_ratio_item_shares_a_line_with_a_content_sized_item() {
  let mut tree = TestTree::default();
  let image = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let text = tree.push_leaf(TestStyle::default(), Size::new(30.0, 16.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[image, text]);

  definite_layout(&tree, root, 300.0, 100.0);
  assert_size(tree.layout(image).size, Size::new(200.0, 100.0));
  assert_size(tree.layout(text).size, Size::new(30.0, 100.0));
}

#[test]
fn the_transferred_cross_size_reaches_a_nested_containers_item() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let inner = flex_container(&mut tree, TestStyle::default(), &[item]);
  let root = flex_container(&mut tree, TestStyle::default(), &[inner]);

  definite_layout(&tree, root, 300.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(200.0, 100.0));
  assert_size(tree.layout(inner).size, Size::new(200.0, 100.0));
}

#[test]
fn a_wrapping_row_container_stretches_after_measuring_rather_than_before() {
  let mut tree = TestTree::default();
  let item = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_wrap: flex_wrap::T::WRAP,
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 300.0, 100.0);
  assert_size(tree.layout(item).size, Size::new(40.0, 100.0));
}

#[test]
fn nowrap_auto_cross_size_clamped_by_min_stretches_its_line() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(TestStyle::default(), Size::new(20.0, 20.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      min_size: Size::new(size_auto(), size_px(100.0)),
      ..TestStyle::default()
    },
    &[item],
  );

  let output = perform_layout(
    &tree,
    root,
    Size::new(Some(100.0), None),
    Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
  );
  assert_size(output.size, Size::new(100.0, 100.0));
  assert_size(tree.layout(item).size, Size::new(20.0, 100.0));
}

#[test]
fn automatic_minimum_uses_aspect_ratio_transferred_size() {
  let mut tree = TestTree::default();
  let item = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_auto(), size_px(80.0)),
      aspect_ratio: ratio(2.0),
      ..TestStyle::default()
    },
    Size::new(10.0, 80.0),
    Size::new(10.0, 80.0),
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  definite_layout(&tree, root, 100.0, 80.0);
  assert_close(tree.layout(item).size.width, 160.0);
}

#[test]
fn intrinsic_main_size_keywords_use_content_contributions() {
  let mut tree = TestTree::default();
  let item = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_min_content(), size_px(10.0)),
      flex_basis: basis_auto(),
      min_size: Size::new(size_min_content(), size_auto()),
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    Size::new(50.0, 10.0),
    Size::new(200.0, 10.0),
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[item]);

  definite_layout(&tree, root, 300.0, 10.0);
  assert_close(tree.layout(item).size.width, 50.0);
}

#[test]
fn multiline_column_min_content_cross_size_uses_largest_column() {
  let mut tree = TestTree::default();
  let mut child_style = fixed_leaf_style(30.0, 30.0);
  child_style.flex_basis = basis_px(30.0);
  let first = tree.push_leaf(child_style.clone(), Size::new(30.0, 30.0), None);
  let second = tree.push_leaf(child_style, Size::new(30.0, 30.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      flex_wrap: flex_wrap::T::WRAP,
      ..TestStyle::default()
    },
    &[first, second],
  );

  let output = perform_layout(
    &tree,
    root,
    Size::new(None, Some(50.0)),
    Size::new(AvailableSpace::MinContent, AvailableSpace::Definite(50.0)),
  );
  assert_size(output.size, Size::new(30.0, 50.0));
}

#[test]
fn start_and_flex_start_remain_distinct_under_reversal() {
  for (alignment, expected) in [
    (AlignFlags::START, Point::new(0.0, 0.0)),
    (AlignFlags::FLEX_START, Point::new(80.0, 40.0)),
  ] {
    let mut tree = TestTree::default();
    let item = fixed_leaf(&mut tree, 20.0, 10.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::RowReverse,
        flex_wrap: flex_wrap::T::WRAP_REVERSE,
        justify_content: content(alignment),
        align_items: items(alignment),
        ..TestStyle::default()
      },
      &[item],
    );
    definite_layout(&tree, root, 100.0, 50.0);
    assert_point(tree.layout(item).location, expected);
  }
}

#[test]
fn negative_margin_affects_line_breaking_without_being_clamped() {
  let mut tree = TestTree::default();
  let first = fixed_leaf(&mut tree, 80.0, 10.0);
  let mut second_style = fixed_leaf_style(40.0, 10.0);
  second_style.margin.left = margin_px(-20.0);
  let second = tree.push_leaf(second_style, Size::new(40.0, 10.0), None);
  let third = fixed_leaf(&mut tree, 1.0, 10.0);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_wrap: flex_wrap::T::WRAP,
      align_items: items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[first, second, third],
  );

  definite_layout(&tree, root, 100.0, 20.0);
  assert_point(tree.layout(first).location, Point::new(0.0, 0.0));
  assert_point(tree.layout(second).location, Point::new(60.0, 0.0));
  assert_point(tree.layout(third).location, Point::new(0.0, 10.0));
}

#[test]
fn absolute_children_use_order_zero_for_paint_order() {
  let mut tree = TestTree::default();
  let mut inflow_style = fixed_leaf_style(20.0, 10.0);
  inflow_style.order = 5;
  let inflow = tree.push_leaf(inflow_style, Size::new(20.0, 10.0), None);
  let mut absolute_style = fixed_leaf_style(20.0, 10.0);
  absolute_style.position = PositionProperty::Absolute;
  let absolute = tree.push_leaf(absolute_style, Size::new(20.0, 10.0), None);
  let root = flex_container(&mut tree, TestStyle::default(), &[inflow, absolute]);

  definite_layout(&tree, root, 100.0, 20.0);
  assert_eq!(tree.layout(absolute).order, 0);
  assert_eq!(tree.layout(inflow).order, 1);
}

#[test]
fn an_absolute_child_is_not_measured_for_a_static_position() {
  fn content(_: LeafMeasureInput) -> LeafMetrics {
    LeafMetrics::new(Size::new(30.0, 10.0))
  }
  let run = |inset: Edges<Inset>| {
    let mut tree = TestTree::default();
    let child = tree.push_measured_leaf(
      TestStyle {
        position: PositionProperty::Absolute,
        inset,
        ..TestStyle::default()
      },
      content,
    );
    let root = flex_container(&mut tree, TestStyle::default(), &[child]);
    definite_layout(&tree, root, 100.0, 20.0);
    let measurements = tree
      .measure_inputs(child)
      .iter()
      .filter(|input| !input.goal.commits())
      .count();
    (tree.layout(child).location, measurements)
  };

  let inset = Edges {
    left: inset_px(5.0),
    right: inset_px(5.0),
    top: inset_px(2.0),
    bottom: inset_auto(),
  };
  let (location, measurements) = run(inset);
  assert_point(location, Point::new(5.0, 2.0));
  assert_eq!(measurements, 0);

  let (location, measurements) = run(Edges::uniform(inset_auto()));
  assert_point(location, Point::ZERO);
  assert_eq!(measurements, 0);
}

#[test]
fn natural_sized_leaf_has_no_content_baseline() {
  let style = fixed_leaf_style(100.0, 20.0);
  let output = compute_leaf_layout(
    LayoutInput::commit(
      Size::NONE,
      Size::NONE,
      Size::MAX_CONTENT,
      Size::new(false, false),
    ),
    &style,
    NaturalSize::from_size(Size::new(100.0, 20.0)),
  );
  assert_size(output.size, Size::new(100.0, 20.0));
  assert_size(output.content_size, Size::new(100.0, 20.0));
  assert_eq!(output.first_baseline, None);
}

#[test]
fn leaf_max_width_constrains_measurement_and_preserves_overflow_extent() {
  let style = TestStyle {
    max_size: Size::new(max_px(100.0), max_none()),
    padding: Edges::uniform(npx(10.0)),
    ..TestStyle::default()
  };
  let output = compute_leaf_layout(
    LayoutInput::commit(
      Size::NONE,
      Size::new(Some(500.0), Some(500.0)),
      Size::new(
        AvailableSpace::Definite(500.0),
        AvailableSpace::Definite(500.0),
      ),
      Size::new(false, false),
    ),
    &style,
    NaturalSize::from_size(Size::new(200.0, 30.0)),
  );
  assert_size(output.size, Size::new(120.0, 35.0));
  assert_size(output.content_size, Size::new(220.0, 50.0));
  assert_eq!(output.first_baseline, None);
}

#[test]
fn absolute_aspect_ratio_uses_vertical_inset_stretch_when_horizontal_is_auto() {
  let mut tree = TestTree::default();
  let child = tree.push_leaf(
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges {
        left: inset_auto(),
        right: inset_auto(),
        top: inset_px(10.0),
        bottom: inset_px(10.0),
      },
      aspect_ratio: ratio(2.0),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );

  let layout = tree.with_layout_state(true, |tree, state| {
    compute_absolute_layout(
      tree,
      state,
      tree.node(child),
      Size::new(100.0, 100.0),
      false,
      Point::ZERO,
    )
  });
  assert_size(layout.size, Size::new(160.0, 80.0));
  assert_point(layout.location, Point::new(0.0, 10.0));
}

fn rigid_item(tree: &mut TestTree, width: f32, height: f32) -> TestId {
  tree.push_leaf(
    TestStyle {
      flex_shrink: nn(0.0),
      ..fixed_leaf_style(width, height)
    },
    Size::new(width, height),
    None,
  )
}

fn paragraph_leaf(input: LeafMeasureInput) -> LeafMetrics {
  let width = input
    .known_dimensions
    .width
    .unwrap_or(match input.available_space.width {
      AvailableSpace::MinContent => 500.0,
      AvailableSpace::MaxContent => 1000.0,
      AvailableSpace::Definite(limit) => limit.clamp(500.0, 1000.0),
    });
  let height = input
    .known_dimensions
    .height
    .unwrap_or(if width >= 1000.0 { 100.0 } else { 200.0 });
  LeafMetrics::new(Size::new(width, height))
}

fn paragraph(tree: &mut TestTree) -> TestId {
  tree.push_measured_leaf(TestStyle::default(), paragraph_leaf)
}

fn inset_zero(style: TestStyle) -> TestStyle {
  TestStyle {
    position: PositionProperty::Absolute,
    inset: Edges::uniform(inset_px(0.0)),
    ..style
  }
}

fn inset_zero_box(style: TestStyle, content: impl FnOnce(&mut TestTree) -> TestId) -> Layout {
  let mut tree = TestTree::default();
  let child = content(&mut tree);
  let target = tree.push_flex(inset_zero(style), vec![child]);
  place_in_800_by_600(&tree, target)
}

fn inset_zero_paragraph(style: TestStyle) -> Layout {
  let mut tree = TestTree::default();
  let target = tree.push_measured_leaf(inset_zero(style), paragraph_leaf);
  place_in_800_by_600(&tree, target)
}

fn place_in_800_by_600(tree: &TestTree, target: TestId) -> Layout {
  tree.with_layout_state(true, |tree, state| {
    compute_absolute_layout(
      tree,
      state,
      tree.node(target),
      Size::new(800.0, 600.0),
      false,
      Point::ZERO,
    )
  })
}

fn sized_auto_margin(width: StyleSize, height: StyleSize) -> TestStyle {
  TestStyle {
    size: Size::new(width, height),
    margin: Edges::uniform(Margin::Auto),
    ..TestStyle::default()
  }
}

#[test]
fn absolute_fit_content_between_insets_shrinks_to_fit_and_centres() {
  let small = |tree: &mut TestTree| rigid_item(tree, 100.0, 100.0);
  let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let layout = inset_zero_box(fit, small);
  assert_size(layout.size, Size::new(100.0, 100.0));
  assert_point(layout.location, Point::new(350.0, 250.0));
  assert_eq!(
    layout.margin,
    Edges {
      left: 350.0,
      right: 350.0,
      top: 250.0,
      bottom: 250.0,
    }
  );

  let auto_width = sized_auto_margin(size_auto(), StyleSize::FitContent);
  let layout = inset_zero_box(auto_width, small);
  assert_size(layout.size, Size::new(800.0, 100.0));
  assert_point(layout.location, Point::new(0.0, 250.0));

  let auto_both = sized_auto_margin(size_auto(), size_auto());
  let layout = inset_zero_box(auto_both, small);
  assert_size(layout.size, Size::new(800.0, 600.0));
  assert_point(layout.location, Point::ZERO);
}

#[test]
fn absolute_fit_content_between_insets_clamps_to_the_stretch_fit_size() {
  let fit = || sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let wrapped = inset_zero_paragraph(fit());
  assert_size(wrapped.size, Size::new(800.0, 200.0));
  assert_point(wrapped.location, Point::new(0.0, 200.0));

  let too_wide = inset_zero_box(fit(), |tree| rigid_item(tree, 1000.0, 100.0));
  assert_size(too_wide.size, Size::new(1000.0, 100.0));
  assert_point(too_wide.location, Point::new(0.0, 250.0));

  let edged = TestStyle {
    margin: Edges {
      left: margin_px(50.0),
      right: Margin::Auto,
      top: margin_px(20.0),
      bottom: Margin::Auto,
    },
    padding: Edges::uniform(npx(10.0)),
    border: Edges::uniform(border_px(5.0)),
    ..fit()
  };
  let edged = inset_zero_paragraph(edged);
  assert_size(edged.size, Size::new(750.0, 230.0));
  assert_point(edged.location, Point::new(50.0, 20.0));
}

#[test]
fn absolute_intrinsic_keywords_between_insets_ignore_the_stretch_fit_size() {
  let min = inset_zero_box(
    sized_auto_margin(size_min_content(), StyleSize::FitContent),
    paragraph,
  );
  assert_size(min.size, Size::new(500.0, 200.0));
  assert_point(min.location, Point::new(150.0, 200.0));

  let max = inset_zero_box(
    sized_auto_margin(size_max_content(), StyleSize::FitContent),
    paragraph,
  );
  assert_size(max.size, Size::new(1000.0, 100.0));
  assert_point(max.location, Point::new(0.0, 250.0));
}

fn inset_zero_flex(
  style: TestStyle,
  content: impl FnOnce(&mut TestTree) -> Vec<TestId>,
) -> (TestTree, Vec<TestId>, Layout) {
  let mut tree = TestTree::default();
  let children = content(&mut tree);
  let target = tree.push_flex(inset_zero(style), children.clone());
  let layout = place_in_800_by_600(&tree, target);
  (tree, children, layout)
}

fn wrapping(style: TestStyle) -> TestStyle {
  TestStyle {
    flex_wrap: flex_wrap::T::WRAP,
    ..style
  }
}

fn two_rigid_items(width: f32) -> impl FnOnce(&mut TestTree) -> Vec<TestId> {
  move |tree| {
    vec![
      rigid_item(tree, width, 100.0),
      rigid_item(tree, width, 100.0),
    ]
  }
}

#[test]
fn absolute_fit_content_between_insets_limits_a_flex_container_to_the_stretch_fit_size() {
  let fit = || sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);

  let (tree, items, layout) = inset_zero_flex(fit(), |tree| vec![paragraph(tree)]);
  assert_size(layout.size, Size::new(800.0, 200.0));
  assert_point(layout.location, Point::new(0.0, 200.0));
  assert_size(tree.layout(items[0]).size, Size::new(800.0, 200.0));

  let (tree, items, layout) = inset_zero_flex(wrapping(fit()), two_rigid_items(500.0));
  assert_size(layout.size, Size::new(800.0, 200.0));
  assert_point(layout.location, Point::new(0.0, 200.0));
  assert_point(tree.layout(items[0]).location, Point::ZERO);
  assert_point(tree.layout(items[1]).location, Point::new(0.0, 100.0));
}

#[test]
fn absolute_fit_content_between_insets_keeps_a_narrower_flex_container_at_its_content() {
  let fit = || sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let (tree, items, layout) = inset_zero_flex(wrapping(fit()), two_rigid_items(300.0));
  assert_size(layout.size, Size::new(600.0, 100.0));
  assert_point(layout.location, Point::new(100.0, 250.0));
  assert_point(tree.layout(items[1]).location, Point::new(300.0, 0.0));

  let auto_width = sized_auto_margin(size_auto(), StyleSize::FitContent);
  let (_, _, layout) = inset_zero_flex(wrapping(auto_width), two_rigid_items(300.0));
  assert_size(layout.size, Size::new(800.0, 100.0));
  assert_point(layout.location, Point::new(0.0, 250.0));
}

fn content_item(tree: &mut TestTree, style: TestStyle, content: f32) -> TestId {
  tree.push_leaf(style, Size::new(content, 10.0), None)
}

fn flex_item_style(grow: f32, shrink: f32, basis: FlexBasis) -> TestStyle {
  TestStyle {
    flex_grow: nn(grow),
    flex_shrink: nn(shrink),
    flex_basis: basis,
    ..TestStyle::default()
  }
}

fn fit_content_around(style: TestStyle, content: f32) -> (f32, f32) {
  let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let (tree, items, layout) = inset_zero_flex(fit, |tree| vec![content_item(tree, style, content)]);
  (layout.size.width, tree.layout(items[0]).size.width)
}

#[test]
fn absolute_fit_content_between_insets_caps_contributions_at_a_definite_flex_basis() {
  let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let (tree, items, layout) = inset_zero_flex(fit, |tree| {
    (0..3)
      .map(|_| content_item(tree, flex_item_style(0.0, 1.0, basis_px(400.0)), 50.0))
      .collect()
  });
  assert_size(layout.size, Size::new(150.0, 10.0));
  assert_point(layout.location, Point::new(325.0, 295.0));
  for (item, left) in items.iter().zip([0.0, 50.0, 100.0]) {
    assert_size(tree.layout(*item).size, Size::new(50.0, 10.0));
    assert_point(tree.layout(*item).location, Point::new(left, 0.0));
  }

  let no_min = |style: TestStyle| TestStyle {
    min_size: Size::new(size_px(0.0), size_auto()),
    ..style
  };
  for (name, style, content, expected) in [
    (
      "flex: 1 1 400px, growable: neither cap nor floor",
      flex_item_style(1.0, 1.0, basis_px(400.0)),
      50.0,
      (50.0, 50.0),
    ),
    (
      "flex: 1 0 200px, not shrinkable: floored",
      flex_item_style(1.0, 0.0, basis_px(200.0)),
      50.0,
      (200.0, 200.0),
    ),
    (
      "flex: 0 1 50px; min-width: 0, not growable: capped",
      no_min(flex_item_style(0.0, 1.0, basis_px(50.0))),
      300.0,
      (50.0, 50.0),
    ),
    (
      "flex: 0 1 50px, capped, then held by the automatic minimum",
      flex_item_style(0.0, 1.0, basis_px(50.0)),
      300.0,
      (300.0, 300.0),
    ),
  ] {
    assert_eq!(fit_content_around(style, content), expected, "{name}");
  }
}

#[test]
fn absolute_fit_content_between_insets_takes_a_definite_preferred_size_as_the_contribution() {
  let sized = |style: TestStyle| TestStyle {
    size: Size::new(size_px(100.0), size_auto()),
    ..style
  };
  for (name, style, content, expected) in [
    (
      "flex: 1 1 auto",
      flex_item_style(1.0, 1.0, basis_auto()),
      300.0,
      (100.0, 100.0),
    ),
    (
      "flex: 1 1 200px",
      flex_item_style(1.0, 1.0, basis_px(200.0)),
      50.0,
      (100.0, 100.0),
    ),
    (
      "flex: 0 0 200px",
      flex_item_style(0.0, 0.0, basis_px(200.0)),
      50.0,
      (200.0, 200.0),
    ),
    (
      "flex: 1 0 200px",
      flex_item_style(1.0, 0.0, basis_px(200.0)),
      50.0,
      (200.0, 200.0),
    ),
  ] {
    assert_eq!(
      fit_content_around(sized(style), content),
      expected,
      "{name}"
    );
  }
}

#[test]
fn absolute_fit_content_between_insets_sizes_a_content_flex_basis_from_the_content() {
  let sized = |shrink: f32| TestStyle {
    size: Size::new(size_px(100.0), size_auto()),
    ..flex_item_style(0.0, shrink, basis_content())
  };
  for (name, style, content, expected) in [
    ("content 300", sized(1.0), 300.0, (100.0, 100.0)),
    ("content 50", sized(1.0), 50.0, (100.0, 50.0)),
    (
      "content 300, flex-shrink: 0",
      sized(0.0),
      300.0,
      (100.0, 300.0),
    ),
  ] {
    assert_eq!(fit_content_around(style, content), expected, "{name}");
  }
}

fn column_wrap(style: TestStyle) -> TestStyle {
  TestStyle {
    flex_direction: flex_direction::T::Column,
    flex_wrap: flex_wrap::T::WRAP,
    ..style
  }
}

fn two_tall_items(tree: &mut TestTree) -> Vec<TestId> {
  (0..2)
    .map(|_| {
      tree.push_leaf(
        TestStyle {
          size: Size::new(size_px(100.0), size_px(400.0)),
          ..TestStyle::default()
        },
        Size::new(100.0, 400.0),
        None,
      )
    })
    .collect()
}

#[test]
fn absolute_fit_content_between_insets_sizes_a_column_flex_container_at_its_max_content_height() {
  let one_column = |tree: &TestTree, items: &[TestId]| {
    assert_point(tree.layout(items[0]).location, Point::ZERO);
    assert_point(tree.layout(items[1]).location, Point::new(0.0, 400.0));
  };
  let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let (tree, items, layout) = inset_zero_flex(column_wrap(fit), two_tall_items);
  assert_size(layout.size, Size::new(100.0, 800.0));
  assert_point(layout.location, Point::new(350.0, -100.0));
  one_column(&tree, &items);

  let mut tree = TestTree::default();
  let items = two_tall_items(&mut tree);
  let column = flex_container(&mut tree, column_wrap(TestStyle::default()), &items);
  let row = flex_container(
    &mut tree,
    TestStyle {
      align_items: self::items(AlignFlags::FLEX_START),
      ..TestStyle::default()
    },
    &[column],
  );
  definite_layout(&tree, row, 800.0, 600.0);
  assert_size(tree.layout(column).size, Size::new(100.0, 800.0));
  one_column(&tree, &items);

  for (min_height, height, second) in [
    (size_auto(), 800.0, Point::new(0.0, 400.0)),
    (size_px(0.0), 600.0, Point::new(400.0, 0.0)),
  ] {
    let mut tree = TestTree::default();
    let items = two_tall_items(&mut tree);
    let column = flex_container(
      &mut tree,
      column_wrap(TestStyle {
        min_size: Size::new(size_auto(), min_height),
        ..TestStyle::default()
      }),
      &items,
    );
    let outer = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[column],
    );
    definite_layout(&tree, outer, 800.0, 600.0);
    assert_size(tree.layout(column).size, Size::new(800.0, height));
    assert_point(tree.layout(items[1]).location, second);
  }
}

#[test]
fn fit_content_flex_container_probes_only_the_sizes_it_reads() {
  let probes = |tree: &TestTree, id: TestId, available: AvailableSpace| {
    tree
      .measure_inputs(id)
      .iter()
      .filter(|input| input.available_space.width == available)
      .count()
  };
  for (content_width, container_width, min_content_probes) in [(200.0, 500.0, 0), (600.0, 800.0, 1)]
  {
    let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
    let (tree, items, layout) = inset_zero_flex(fit, |tree| {
      let content = tree.push_intrinsic_leaf(
        TestStyle {
          min_size: Size::new(size_px(0.0), size_auto()),
          ..TestStyle::default()
        },
        Size::new(100.0, 100.0),
        Size::new(content_width, 100.0),
      );
      vec![rigid_item(tree, 300.0, 100.0), content]
    });
    assert_close(layout.size.width, container_width);
    let runs = probes(&tree, items[0], AvailableSpace::MinContent);
    assert_eq!(runs, 2);
    assert_eq!(probes(&tree, items[0], AvailableSpace::MaxContent), 0);
    assert_eq!(probes(&tree, items[1], AvailableSpace::MaxContent), runs);
    assert_eq!(
      probes(&tree, items[1], AvailableSpace::MinContent),
      min_content_probes,
      "content {content_width}"
    );
  }

  let fit = sized_auto_margin(StyleSize::FitContent, StyleSize::FitContent);
  let (tree, items, layout) = inset_zero_flex(fit, |tree| {
    let sized = |min_width: StyleSize| TestStyle {
      size: Size::new(size_px(100.0), size_auto()),
      min_size: Size::new(min_width, size_auto()),
      ..flex_item_style(1.0, 1.0, basis_auto())
    };
    vec![
      rigid_item(tree, 300.0, 100.0),
      content_item(tree, sized(size_px(0.0)), 300.0),
      content_item(tree, sized(size_auto()), 300.0),
      content_item(tree, flex_item_style(0.0, 1.0, basis_px(400.0)), 50.0),
    ]
  });
  assert_close(layout.size.width, 550.0);
  for (item, width) in items.iter().zip([300.0, 30.0, 100.0, 120.0]) {
    assert_close(tree.layout(*item).size.width, width);
  }
  let runs = probes(&tree, items[0], AvailableSpace::MinContent);
  assert_eq!(runs, 2);
  for (item, min_content, max_content) in [(1, 0, 0), (2, runs, 0), (3, runs, 1)] {
    assert_eq!(
      [
        probes(&tree, items[item], AvailableSpace::MinContent),
        probes(&tree, items[item], AvailableSpace::MaxContent)
      ],
      [min_content, max_content],
      "item {item}"
    );
  }
}

#[test]
fn absolute_intrinsic_keywords_between_insets_size_a_multi_line_flex_container() {
  let (_, _, min) = inset_zero_flex(
    wrapping(sized_auto_margin(size_min_content(), StyleSize::FitContent)),
    two_rigid_items(500.0),
  );
  assert_size(min.size, Size::new(500.0, 200.0));
  assert_point(min.location, Point::new(150.0, 200.0));

  let (_, _, max) = inset_zero_flex(
    wrapping(sized_auto_margin(size_max_content(), StyleSize::FitContent)),
    two_rigid_items(500.0),
  );
  assert_size(max.size, Size::new(1000.0, 100.0));
  assert_point(max.location, Point::new(0.0, 250.0));
}

#[test]
fn in_flow_flex_container_fit_content_follows_its_parents_stretch() {
  for (align_self, container_width) in [
    (AlignFlags::STRETCH, 300.0),
    (AlignFlags::FLEX_START, 500.0),
  ] {
    let mut tree = TestTree::default();
    let item = paragraph(&mut tree);
    let row = flex_container(
      &mut tree,
      TestStyle {
        align_self: self_align(align_self),
        ..TestStyle::default()
      },
      &[item],
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[row],
    );
    definite_layout(&tree, root, 300.0, 400.0);
    assert_size(tree.layout(row).size, Size::new(container_width, 200.0));
    assert_size(tree.layout(item).size, Size::new(500.0, 200.0));
  }
}

#[test]
fn cyclic_percentage_item_margin_resolves_after_intrinsic_container_sizing() {
  let mut tree = TestTree::default();
  let mut child_style = fixed_leaf_style(100.0, 10.0);
  child_style.flex_basis = basis_px(10.0);
  child_style.margin.left = margin_pct(0.1);
  let child = tree.push_leaf(child_style, Size::new(100.0, 10.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      ..TestStyle::default()
    },
    &[child],
  );

  let output = perform_layout(
    &tree,
    root,
    Size::new(None, Some(20.0)),
    Size::new(AvailableSpace::MaxContent, AvailableSpace::Definite(20.0)),
  );
  assert_size(output.size, Size::new(100.0, 20.0));
  assert_close(tree.layout(child).margin.left, 10.0);
  assert_point(tree.layout(child).location, Point::new(10.0, 0.0));
  assert_close(output.content_size.width, 110.0);
}

#[test]
fn overflowing_auto_margins_follow_main_and_cross_axis_rules() {
  let mut tree = TestTree::default();
  let item = tree.push_leaf(
    TestStyle {
      size: Size::new(size_px(120.0), size_px(80.0)),
      flex_basis: basis_px(120.0),
      flex_shrink: nn(0.0),
      margin: Edges::uniform(margin_auto()),
      ..TestStyle::default()
    },
    Size::new(120.0, 80.0),
    None,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::CENTER),
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 100.0, 50.0);
  let layout = tree.layout(item);
  assert_point(layout.location, Point::new(-10.0, 0.0));
  assert_close(layout.margin.left, 0.0);
  assert_close(layout.margin.right, 0.0);
  assert_close(layout.margin.top, 0.0);
  assert_close(layout.margin.bottom, -30.0);
}

#[test]
fn intrinsic_item_keywords_resolve_preferred_min_max_and_fit_content_basis() {
  let mut tree = TestTree::default();
  let constrained = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_max_content(), size_px(10.0)),
      min_size: Size::new(size_fit_content_px(30.0), size_auto()),
      max_size: Size::new(max_min_content(), max_none()),
      ..TestStyle::default()
    },
    Size::new(20.0, 10.0),
    Size::new(80.0, 10.0),
  );
  let fit_basis = tree.push_intrinsic_leaf(
    TestStyle {
      min_size: Size::new(size_px(0.0), size_auto()),
      flex_basis: basis_fit_content_px(50.0),
      ..TestStyle::default()
    },
    Size::new(20.0, 10.0),
    Size::new(80.0, 10.0),
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[constrained, fit_basis]);

  definite_layout(&tree, root, 200.0, 20.0);

  assert_close(tree.layout(constrained).size.width, 30.0);
  assert_close(tree.layout(fit_basis).size.width, 50.0);
}

#[test]
fn container_preferred_axes_clamp_with_minimum_precedence_and_content_mode_ignores_them() {
  let mut tree = TestTree::default();
  let root = flex_container(
    &mut tree,
    TestStyle {
      size: Size::new(size_px(300.0), size_px(100.0)),
      min_size: Size::new(size_px(400.0), size_px(120.0)),
      max_size: Size::new(max_px(200.0), max_px(80.0)),
      ..TestStyle::default()
    },
    &[],
  );

  let inherent = perform_layout(
    &tree,
    root,
    Size::NONE,
    Size::new(AvailableSpace::MaxContent, AvailableSpace::MaxContent),
  );
  assert_size(inherent.size, Size::new(400.0, 120.0));

  let mut content_input = LayoutInput::commit(
    Size::NONE,
    Size::NONE,
    Size::MAX_CONTENT,
    Size::new(false, false),
  );
  content_input.sizing_mode = SizingMode::IgnoreSizeStyles;
  let content = tree.compute_layout(root, content_input);
  assert_size(content.size, Size::ZERO);
}

#[test]
fn content_basis_and_intrinsic_width_keywords_set_main_sizes() {
  use stylo::values::computed::Size as StyleSize;

  let width_of = |style: TestStyle| -> f32 {
    let mut tree = TestTree::default();
    let item = tree.push_intrinsic_leaf(style, Size::new(30.0, 10.0), Size::new(90.0, 10.0));
    let root = flex_container(&mut tree, TestStyle::default(), &[item]);
    definite_layout(&tree, root, 300.0, 50.0);
    tree.layout(item).size.width
  };

  assert_close(
    width_of(TestStyle {
      flex_basis: basis_content(),
      ..TestStyle::default()
    }),
    90.0,
  );
  assert_close(
    width_of(TestStyle {
      size: Size::new(size_min_content(), size_auto()),
      ..TestStyle::default()
    }),
    30.0,
  );
  assert_close(
    width_of(TestStyle {
      size: Size::new(size_max_content(), size_auto()),
      ..TestStyle::default()
    }),
    90.0,
  );
  for keyword in [
    StyleSize::FitContent,
    StyleSize::Stretch,
    StyleSize::WebkitFillAvailable,
  ] {
    assert_close(
      width_of(TestStyle {
        size: Size::new(keyword, size_auto()),
        ..TestStyle::default()
      }),
      90.0,
    );
  }
}

#[test]
fn indefinite_bases_fall_back_to_the_probe_extreme() {
  let mut tree = TestTree::default();
  let calc_item = tree.push_intrinsic_leaf(
    TestStyle {
      size: Size::new(size_calc(20.0, 0.1), size_auto()),
      ..TestStyle::default()
    },
    Size::new(30.0, 10.0),
    Size::new(90.0, 10.0),
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[calc_item]);
  let output = measure_layout(
    &tree,
    root,
    Size::NONE,
    Size::new(AvailableSpace::MaxContent, AvailableSpace::MaxContent),
  );
  assert_close(output.size.width, 90.0);

  let mut tree = TestTree::default();
  let auto_item = tree.push_intrinsic_leaf(
    TestStyle::default(),
    Size::new(30.0, 10.0),
    Size::new(90.0, 10.0),
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[auto_item]);
  let output = measure_layout(
    &tree,
    root,
    Size::NONE,
    Size::new(AvailableSpace::MinContent, AvailableSpace::MinContent),
  );
  assert_close(output.size.width, 30.0);
}

#[test]
fn max_width_intrinsic_keywords_clamp_growth() {
  let clamped_width = |max_size: MaxSize| -> f32 {
    let mut tree = TestTree::default();
    let item = tree.push_intrinsic_leaf(
      TestStyle {
        flex_grow: nn(1.0),
        max_size: Size::new(max_size, max_none()),
        ..TestStyle::default()
      },
      Size::new(30.0, 10.0),
      Size::new(90.0, 10.0),
    );
    let root = flex_container(&mut tree, TestStyle::default(), &[item]);
    definite_layout(&tree, root, 300.0, 50.0);
    tree.layout(item).size.width
  };

  assert_close(clamped_width(max_max_content()), 90.0);
  assert_close(clamped_width(max_min_content()), 30.0);
  assert_close(clamped_width(max_fit_content_px(50.0)), 50.0);
}

#[test]
fn main_end_auto_margin_absorbs_free_space() {
  let mut tree = TestTree::default();
  let mut style = fixed_leaf_style(50.0, 20.0);
  style.margin.right = margin_auto();
  let item = tree.push_leaf(style, Size::new(50.0, 20.0), None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      justify_content: content(AlignFlags::CENTER),
      ..TestStyle::default()
    },
    &[item],
  );

  definite_layout(&tree, root, 200.0, 20.0);

  assert_close(tree.layout(item).location.x, 0.0);
  assert_close(tree.layout(item).margin.right, 150.0);
}

#[test]
fn zero_basis_items_freeze_under_gap_overflow() {
  let mut tree = TestTree::default();
  let first = tree.push_leaf(fixed_leaf_style(0.0, 10.0), Size::ZERO, None);
  let second = tree.push_leaf(fixed_leaf_style(0.0, 10.0), Size::ZERO, None);
  let root = flex_container(
    &mut tree,
    TestStyle {
      gap: Size::new(gap_px(50.0), gap_normal()),
      ..TestStyle::default()
    },
    &[first, second],
  );

  definite_layout(&tree, root, 30.0, 20.0);

  assert_close(tree.layout(first).size.width, 0.0);
  assert_close(tree.layout(second).size.width, 0.0);
  assert_close(tree.layout(first).location.x, 0.0);
  assert_close(tree.layout(second).location.x, 50.0);
}

#[test]
fn intrinsic_keyword_flex_bases_use_contributions() {
  let width_of = |basis: FlexBasis| -> f32 {
    let mut tree = TestTree::default();
    let item = tree.push_intrinsic_leaf(
      TestStyle {
        flex_basis: basis,
        ..TestStyle::default()
      },
      Size::new(30.0, 10.0),
      Size::new(90.0, 10.0),
    );
    let root = flex_container(&mut tree, TestStyle::default(), &[item]);
    definite_layout(&tree, root, 300.0, 50.0);
    tree.layout(item).size.width
  };

  assert_close(width_of(FlexBasis::Size(size_min_content())), 30.0);
  assert_close(width_of(FlexBasis::Size(size_max_content())), 90.0);
}

fn scrolling_flex_row(
  overflow: Overflow,
  first_margin: Edges<Margin>,
  last_margin: Edges<Margin>,
) -> (TestTree, TestId, [TestId; 3]) {
  let mut tree = TestTree::default();
  let mut item = |margin: Edges<Margin>| {
    let style = TestStyle {
      flex_shrink: nn(0.0),
      margin,
      ..fixed_leaf_style(60.0, 20.0)
    };
    tree.push_leaf(style, Size::new(60.0, 20.0), None)
  };
  let items = [
    item(first_margin),
    item(Edges::uniform(margin_px(0.0))),
    item(last_margin),
  ];
  let root = flex_container(
    &mut tree,
    TestStyle {
      overflow: Point::new(overflow, overflow),
      ..TestStyle::default()
    },
    &items,
  );
  (tree, root, items)
}

fn right_margin(value: f32) -> Edges<Margin> {
  Edges {
    right: margin_px(value),
    ..Edges::uniform(margin_px(0.0))
  }
}

#[test]
fn a_scroll_container_counts_the_last_flex_item_end_margin() {
  let (tree, root, _) = scrolling_flex_row(
    Overflow::Hidden,
    Edges::uniform(margin_px(0.0)),
    right_margin(20.0),
  );
  let output = definite_layout(&tree, root, 100.0, 20.0);
  assert_size(output.content_size, Size::new(200.0, 20.0));

  let mut tree = TestTree::default();
  let mut item = |bottom: f32| {
    let style = TestStyle {
      flex_shrink: nn(0.0),
      margin: Edges {
        bottom: margin_px(bottom),
        ..Edges::uniform(margin_px(0.0))
      },
      flex_basis: basis_px(60.0),
      ..fixed_leaf_style(20.0, 60.0)
    };
    tree.push_leaf(style, Size::new(20.0, 60.0), None)
  };
  let items = [item(0.0), item(0.0), item(20.0)];
  let root = flex_container(
    &mut tree,
    TestStyle {
      flex_direction: flex_direction::T::Column,
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    &items,
  );
  let output = definite_layout(&tree, root, 20.0, 100.0);
  assert_size(output.content_size, Size::new(20.0, 200.0));
}

#[test]
fn a_first_item_start_margin_reaches_scrollable_overflow_through_its_location() {
  let left = Edges {
    left: margin_px(30.0),
    ..Edges::uniform(margin_px(0.0))
  };
  let (tree, root, items) = scrolling_flex_row(
    Overflow::Hidden,
    left.clone(),
    Edges::uniform(margin_px(0.0)),
  );
  let output = definite_layout(&tree, root, 100.0, 20.0);
  assert_close(tree.layout(items[0]).location.x, 30.0);
  assert_size(output.content_size, Size::new(210.0, 20.0));

  let (tree, root, _) = scrolling_flex_row(Overflow::Hidden, left, right_margin(20.0));
  let output = definite_layout(&tree, root, 100.0, 20.0);
  assert_size(output.content_size, Size::new(230.0, 20.0));
}

#[test]
fn a_negative_end_margin_does_not_shrink_scrollable_overflow() {
  let (tree, root, _) = scrolling_flex_row(
    Overflow::Hidden,
    Edges::uniform(margin_px(0.0)),
    right_margin(-10.0),
  );
  let output = definite_layout(&tree, root, 100.0, 20.0);
  assert_size(output.content_size, Size::new(180.0, 20.0));
}

#[test]
fn an_item_margin_area_and_its_visible_overflow_are_a_union() {
  let content_with = |margin: f32| {
    let mut tree = TestTree::default();
    let wide = tree.push_leaf(
      TestStyle {
        flex_shrink: nn(0.0),
        ..fixed_leaf_style(100.0, 20.0)
      },
      Size::new(100.0, 20.0),
      None,
    );
    let item = flex_container(
      &mut tree,
      TestStyle {
        flex_shrink: nn(0.0),
        margin: right_margin(margin),
        ..fixed_leaf_style(60.0, 20.0)
      },
      &[wide],
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
        ..TestStyle::default()
      },
      &[item],
    );
    definite_layout(&tree, root, 50.0, 20.0).content_size.width
  };
  assert_close(content_with(20.0), 100.0);
  assert_close(content_with(50.0), 110.0);
}

#[test]
fn an_absolutely_positioned_child_counts_its_border_box_only() {
  let mut tree = TestTree::default();
  let absolute = tree.push_leaf(
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges {
        left: inset_px(150.0),
        top: inset_px(0.0),
        ..Edges::uniform(inset_auto())
      },
      margin: Edges {
        right: margin_px(30.0),
        bottom: margin_px(30.0),
        ..Edges::uniform(margin_px(0.0))
      },
      ..fixed_leaf_style(20.0, 20.0)
    },
    Size::new(20.0, 20.0),
    None,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    &[absolute],
  );
  let output = definite_layout(&tree, root, 100.0, 100.0);
  assert_size(output.content_size, Size::new(170.0, 100.0));
}

#[test]
fn a_non_scrolling_container_keeps_its_item_margins_to_itself() {
  let (mut tree, inner, _) = scrolling_flex_row(
    Overflow::Visible,
    Edges::uniform(margin_px(0.0)),
    right_margin(20.0),
  );
  let inner_style = TestStyle {
    flex_shrink: nn(0.0),
    margin: right_margin(10.0),
    ..fixed_leaf_style(100.0, 20.0)
  };
  tree.source_node_mut(inner).style = inner_style;
  let root = flex_container(
    &mut tree,
    TestStyle {
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    &[inner],
  );
  let output = definite_layout(&tree, root, 100.0, 20.0);
  assert_size(tree.layout(inner).content_size, Size::new(180.0, 20.0));
  assert_size(output.content_size, Size::new(180.0, 20.0));
}

#[test]
fn content_size_floors_at_the_padding_box_not_the_border_box() {
  let container_style = || TestStyle {
    padding: Edges::uniform(npx(5.0)),
    border: Edges::uniform(border_px(10.0)),
    overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
    ..TestStyle::default()
  };
  let item_style = |width: f32| TestStyle {
    flex_shrink: nn(0.0),
    ..fixed_leaf_style(width, 60.0)
  };

  let mut empty = TestTree::default();
  let root = flex_container(&mut empty, container_style(), &[]);
  let output = definite_layout(&empty, root, 100.0, 100.0);
  assert_size(output.size, Size::new(100.0, 100.0));
  assert_size(output.content_size, Size::new(90.0, 90.0));

  let mut fitted = TestTree::default();
  let item = fitted.push_leaf(item_style(75.0), Size::new(75.0, 60.0), None);
  let root = flex_container(&mut fitted, container_style(), &[item]);
  let output = definite_layout(&fitted, root, 100.0, 100.0);
  assert_point(fitted.layout(item).location, Point::new(15.0, 15.0));
  assert_size(output.content_size, Size::new(90.0, 90.0));

  let mut overflowing = TestTree::default();
  let item = overflowing.push_leaf(item_style(78.0), Size::new(78.0, 60.0), None);
  let root = flex_container(&mut overflowing, container_style(), &[item]);
  let output = definite_layout(&overflowing, root, 100.0, 100.0);
  assert_size(output.content_size, Size::new(93.0, 90.0));
}

#[test]
fn leaf_content_size_ends_at_its_padding_edge() {
  let style = TestStyle {
    max_size: Size::new(max_px(70.0), max_none()),
    padding: Edges::uniform(npx(5.0)),
    border: Edges::uniform(border_px(10.0)),
    ..TestStyle::default()
  };
  let output = compute_leaf_layout(
    LayoutInput::commit(
      Size::NONE,
      Size::new(Some(500.0), Some(500.0)),
      Size::new(
        AvailableSpace::Definite(500.0),
        AvailableSpace::Definite(500.0),
      ),
      Size::new(false, false),
    ),
    &style,
    NaturalSize::from_size(Size::new(120.0, 20.0)),
  );
  assert_size(output.size, Size::new(100.0, 70.0 / 6.0 + 30.0));
  assert_size(output.content_size, Size::new(140.0, 40.0));
}

mod last_baseline {
  use super::*;

  fn baseline_leaf(
    tree: &mut TestTree,
    style: TestStyle,
    size: Size<f32>,
    first: Option<f32>,
    last: Option<f32>,
  ) -> TestId {
    let style = TestStyle {
      size: Size::new(size_px(size.width), size_px(size.height)),
      flex_basis: basis_px(size.width),
      ..style
    };
    tree.push_baseline_leaf(style, size, first, last)
  }

  fn row(align: AlignFlags) -> TestStyle {
    TestStyle {
      align_items: items(align),
      ..TestStyle::default()
    }
  }

  #[test]
  fn a_single_line_aligns_its_items_last_baselines_against_the_line_end() {
    let mut tree = TestTree::default();
    let tall = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 40.0),
      Some(10.0),
      Some(34.0),
    );
    let short = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 20.0),
      Some(15.0),
      Some(15.0),
    );
    let root = flex_container(&mut tree, row(AlignFlags::LAST_BASELINE), &[tall, short]);

    let output = definite_layout(&tree, root, 100.0, 60.0);

    assert_close(tree.layout(tall).location.y, 20.0);
    assert_close(tree.layout(short).location.y, 39.0);
    assert_close(tree.layout(tall).location.y + 34.0, 54.0);
    assert_close(tree.layout(short).location.y + 15.0, 54.0);
    assert_eq!(output.first_baseline, Some(54.0));
    assert_eq!(output.last_baseline, Some(54.0));
  }

  #[test]
  fn each_line_aligns_its_own_group_and_the_last_line_gives_the_last_baseline() {
    let mut tree = TestTree::default();
    let leaf = |tree: &mut TestTree, height: f32, last: f32| {
      baseline_leaf(
        tree,
        TestStyle::default(),
        Size::new(20.0, height),
        Some(4.0),
        Some(last),
      )
    };
    let a = leaf(&mut tree, 30.0, 25.0);
    let b = leaf(&mut tree, 10.0, 8.0);
    let c = leaf(&mut tree, 20.0, 12.0);
    let d = leaf(&mut tree, 40.0, 30.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        ..row(AlignFlags::LAST_BASELINE)
      },
      &[a, b, c, d],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(50.0), None),
      Size::new(AvailableSpace::Definite(50.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(50.0, 70.0));
    assert_close(tree.layout(a).location.y + 25.0, 25.0);
    assert_close(tree.layout(b).location.y + 8.0, 25.0);
    assert_close(tree.layout(c).location.y + 12.0, 60.0);
    assert_close(tree.layout(d).location.y + 30.0, 60.0);
    assert_eq!(output.first_baseline, Some(25.0));
    assert_eq!(output.last_baseline, Some(60.0));

    let constraint = Size::new(AvailableSpace::Definite(50.0), AvailableSpace::MaxContent);
    let measured = tree.compute_layout(
      root,
      LayoutInput::measure(
        Size::new(Some(50.0), None),
        constraint.definite_values(),
        constraint,
        RequestedAxis::Both,
      )
      .reading_first_baseline(true)
      .reading_last_baseline(true),
    );
    assert_eq!(measured.first_baseline, Some(25.0));
    assert_eq!(measured.last_baseline, Some(60.0));
  }

  #[test]
  fn first_and_last_baseline_groups_share_a_line_without_sharing_a_baseline() {
    let mut tree = TestTree::default();
    let first = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 30.0),
      Some(10.0),
      Some(25.0),
    );
    let last = baseline_leaf(
      &mut tree,
      TestStyle {
        align_self: self_align(AlignFlags::LAST_BASELINE),
        ..TestStyle::default()
      },
      Size::new(20.0, 20.0),
      Some(5.0),
      Some(16.0),
    );
    let tall = baseline_leaf(
      &mut tree,
      TestStyle {
        align_self: self_align(AlignFlags::FLEX_START),
        ..TestStyle::default()
      },
      Size::new(20.0, 50.0),
      None,
      None,
    );
    let root = flex_container(&mut tree, row(AlignFlags::BASELINE), &[first, last, tall]);

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(100.0, 50.0));
    assert_close(tree.layout(first).location.y, 0.0);
    assert_close(tree.layout(last).location.y, 30.0);
    assert_close(tree.layout(tall).location.y, 0.0);
    assert_eq!(output.first_baseline, Some(10.0));
    assert_eq!(output.last_baseline, Some(46.0));
  }

  #[test]
  fn the_line_cross_size_takes_the_taller_of_the_two_groups() {
    let mut tree = TestTree::default();
    let first = baseline_leaf(
      &mut tree,
      TestStyle {
        margin: Edges {
          top: margin_px(4.0),
          ..Edges::uniform(margin_px(0.0))
        },
        ..TestStyle::default()
      },
      Size::new(20.0, 10.0),
      Some(8.0),
      Some(8.0),
    );
    let high = baseline_leaf(
      &mut tree,
      TestStyle {
        align_self: self_align(AlignFlags::LAST_BASELINE),
        ..TestStyle::default()
      },
      Size::new(20.0, 30.0),
      Some(5.0),
      Some(28.0),
    );
    let low = baseline_leaf(
      &mut tree,
      TestStyle {
        align_self: self_align(AlignFlags::LAST_BASELINE),
        margin: Edges {
          bottom: margin_px(6.0),
          ..Edges::uniform(margin_px(0.0))
        },
        ..TestStyle::default()
      },
      Size::new(20.0, 10.0),
      Some(2.0),
      Some(4.0),
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP,
        ..row(AlignFlags::BASELINE)
      },
      &[first, high, low],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(100.0, 40.0));
    assert_close(tree.layout(high).location.y, 0.0);
    assert_close(tree.layout(low).location.y + 4.0, 28.0);
    assert_close(tree.layout(first).location.y, 4.0);
    assert_eq!(output.last_baseline, Some(28.0));
  }

  #[test]
  fn wrap_reverse_takes_the_bottom_line_for_the_last_baseline_and_the_top_for_the_first() {
    let mut tree = TestTree::default();
    let leaf = |tree: &mut TestTree, height: f32, last: f32| {
      baseline_leaf(
        tree,
        TestStyle::default(),
        Size::new(20.0, height),
        Some(3.0),
        Some(last),
      )
    };
    let a = leaf(&mut tree, 30.0, 20.0);
    let b = leaf(&mut tree, 10.0, 8.0);
    let c = leaf(&mut tree, 20.0, 15.0);
    let root = flex_container(
      &mut tree,
      TestStyle {
        flex_wrap: flex_wrap::T::WRAP_REVERSE,
        ..row(AlignFlags::LAST_BASELINE)
      },
      &[a, b, c],
    );

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(50.0), None),
      Size::new(AvailableSpace::Definite(50.0), AvailableSpace::MaxContent),
    );

    assert_size(output.size, Size::new(50.0, 50.0));
    assert_point(tree.layout(a).location, Point::new(0.0, 20.0));
    assert_point(tree.layout(b).location, Point::new(20.0, 32.0));
    assert_point(tree.layout(c).location, Point::new(0.0, 0.0));
    assert_eq!(output.first_baseline, Some(15.0));
    assert_eq!(output.last_baseline, Some(40.0));
  }

  #[test]
  fn wrap_reverse_moves_each_group_to_the_other_edge_of_its_line() {
    for (wrap, first_y, last_y) in [
      (flex_wrap::T::WRAP, 0.0, 30.0),
      (flex_wrap::T::WRAP_REVERSE, 40.0, 0.0),
    ] {
      let mut tree = TestTree::default();
      let first = baseline_leaf(
        &mut tree,
        TestStyle {
          align_self: self_align(AlignFlags::BASELINE),
          ..TestStyle::default()
        },
        Size::new(20.0, 20.0),
        Some(15.0),
        Some(15.0),
      );
      let last = baseline_leaf(
        &mut tree,
        TestStyle {
          align_self: self_align(AlignFlags::LAST_BASELINE),
          ..TestStyle::default()
        },
        Size::new(20.0, 30.0),
        Some(5.0),
        Some(25.0),
      );
      let root = flex_container(
        &mut tree,
        TestStyle {
          flex_wrap: wrap,
          ..TestStyle::default()
        },
        &[first, last],
      );

      let output = definite_layout(&tree, root, 100.0, 60.0);

      assert_close(tree.layout(first).location.y, first_y);
      assert_close(tree.layout(last).location.y, last_y);
      assert_eq!(output.first_baseline, Some(first_y + 15.0));
      assert_eq!(output.last_baseline, Some(last_y + 25.0));
    }
  }

  #[test]
  fn a_wrapping_column_takes_its_baselines_from_the_lines_nearest_inline_start_and_end() {
    use direction::T::{Ltr, Rtl};
    let cases = [
      (Ltr, flex_wrap::T::WRAP, 50.0, 5.0, 17.0),
      (Ltr, flex_wrap::T::WRAP_REVERSE, 30.0, 7.0, 36.0),
      (Rtl, flex_wrap::T::WRAP, 30.0, 5.0, 17.0),
      (Rtl, flex_wrap::T::WRAP_REVERSE, 50.0, 7.0, 36.0),
    ];
    for (container_direction, wrap, c_x, first, last) in cases {
      let mut tree = TestTree::default();
      let leaf = |tree: &mut TestTree, first: f32, last: f32| {
        baseline_leaf(
          tree,
          TestStyle::default(),
          Size::new(20.0, 20.0),
          Some(first),
          Some(last),
        )
      };
      let a = leaf(&mut tree, 5.0, 15.0);
      let b = leaf(&mut tree, 6.0, 16.0);
      let c = leaf(&mut tree, 7.0, 17.0);
      let root = flex_container(
        &mut tree,
        TestStyle {
          flex_direction: flex_direction::T::Column,
          flex_wrap: wrap,
          direction: container_direction,
          align_items: items(AlignFlags::FLEX_START),
          ..TestStyle::default()
        },
        &[a, b, c],
      );

      let output = definite_layout(&tree, root, 100.0, 40.0);

      let label = format!("{container_direction:?} {wrap:?}");
      assert_close(tree.layout(c).location.x, c_x);
      assert_eq!(output.first_baseline, Some(first), "{label}");
      assert_eq!(output.last_baseline, Some(last), "{label}");
    }
  }

  #[test]
  fn an_item_without_a_baseline_synthesizes_one_at_its_bottom_edge() {
    let mut tree = TestTree::default();
    let tall = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 30.0),
      None,
      None,
    );
    let short = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 10.0),
      None,
      None,
    );
    let root = flex_container(&mut tree, row(AlignFlags::LAST_BASELINE), &[tall, short]);

    let output = definite_layout(&tree, root, 100.0, 50.0);

    assert_close(tree.layout(tall).location.y, 20.0);
    assert_close(tree.layout(short).location.y, 40.0);
    assert_eq!(output.first_baseline, Some(50.0));
    assert_eq!(output.last_baseline, Some(50.0));
  }

  #[test]
  fn a_group_taller_than_its_line_overflows_its_cross_start_edge() {
    let mut tree = TestTree::default();
    let tall = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 30.0),
      Some(5.0),
      Some(25.0),
    );
    let short = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 10.0),
      Some(5.0),
      Some(5.0),
    );
    let root = flex_container(&mut tree, row(AlignFlags::LAST_BASELINE), &[tall, short]);

    definite_layout(&tree, root, 100.0, 20.0);

    assert_close(tree.layout(tall).location.y, -10.0);
    assert_close(tree.layout(short).location.y, 10.0);
  }

  #[test]
  fn a_relative_offset_moves_its_item_but_not_the_group_or_the_container_baseline() {
    let mut tree = TestTree::default();
    let shifted = baseline_leaf(
      &mut tree,
      TestStyle {
        position: PositionProperty::Relative,
        inset: Edges {
          top: support::inset_px(7.0),
          ..Edges::uniform(support::inset_auto())
        },
        ..TestStyle::default()
      },
      Size::new(20.0, 30.0),
      Some(5.0),
      Some(25.0),
    );
    let other = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 20.0),
      Some(5.0),
      Some(10.0),
    );
    let root = flex_container(&mut tree, row(AlignFlags::LAST_BASELINE), &[shifted, other]);

    let output = definite_layout(&tree, root, 100.0, 40.0);

    assert_close(tree.layout(shifted).location.y, 30.0 - 25.0 + 7.0);
    assert_close(tree.layout(other).location.y, 20.0);
    assert_eq!(output.last_baseline, Some(30.0));
  }

  #[test]
  fn a_column_container_does_not_share_baselines_and_takes_end_instead() {
    let mut tree = TestTree::default();
    let mut column_leaf = |align: AlignFlags, size: Size<f32>, first, last| {
      let style = TestStyle {
        align_self: self_align(align),
        size: Size::new(size_px(size.width), size_px(size.height)),
        flex_basis: basis_px(size.height),
        ..TestStyle::default()
      };
      tree.push_baseline_leaf(style, size, first, last)
    };
    let last = column_leaf(
      AlignFlags::LAST_BASELINE,
      Size::new(20.0, 10.0),
      Some(7.0),
      Some(8.0),
    );
    let first = column_leaf(
      AlignFlags::BASELINE,
      Size::new(30.0, 20.0),
      Some(5.0),
      Some(17.0),
    );
    let style = TestStyle {
      flex_direction: flex_direction::T::Column,
      ..TestStyle::default()
    };
    let root = flex_container(&mut tree, style.clone(), &[last, first]);

    let output = perform_layout(
      &tree,
      root,
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
    );

    assert_point(tree.layout(last).location, Point::new(80.0, 0.0));
    assert_point(tree.layout(first).location, Point::new(0.0, 10.0));
    assert_eq!(output.first_baseline, Some(7.0));
    assert_eq!(output.last_baseline, Some(27.0));

    let reversed = flex_container(
      &mut tree,
      TestStyle {
        flex_direction: flex_direction::T::ColumnReverse,
        ..style
      },
      &[last, first],
    );
    let output = perform_layout(
      &tree,
      reversed,
      Size::new(Some(100.0), None),
      Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
    );
    assert_eq!(output.first_baseline, Some(5.0));
    assert_eq!(output.last_baseline, Some(28.0));
  }

  #[test]
  fn an_item_that_shares_no_baseline_takes_the_safe_self_aligned_fallback() {
    use direction::T::{Ltr, Rtl};
    const NOWRAP: flex_wrap::T = flex_wrap::T::NOWRAP;
    const WRAP_REVERSE: flex_wrap::T = flex_wrap::T::WRAP_REVERSE;
    let cases = [
      (AlignFlags::LAST_BASELINE, 20.0, Ltr, NOWRAP, 80.0),
      (AlignFlags::LAST_BASELINE, 140.0, Ltr, NOWRAP, 0.0),
      (AlignFlags::BASELINE, 140.0, Ltr, NOWRAP, 0.0),
      (AlignFlags::LAST_BASELINE, 20.0, Rtl, NOWRAP, 0.0),
      (AlignFlags::BASELINE, 20.0, Rtl, NOWRAP, 80.0),
      (AlignFlags::BASELINE, 20.0, Ltr, WRAP_REVERSE, 0.0),
      (AlignFlags::LAST_BASELINE, 20.0, Ltr, WRAP_REVERSE, 80.0),
    ];
    for (alignment, width, item_direction, wrap, expected_x) in cases {
      let mut tree = TestTree::default();
      let item = baseline_leaf(
        &mut tree,
        TestStyle {
          align_self: self_align(alignment),
          direction: item_direction,
          ..TestStyle::default()
        },
        Size::new(width, 10.0),
        Some(8.0),
        Some(8.0),
      );
      let root = flex_container(
        &mut tree,
        TestStyle {
          flex_direction: flex_direction::T::Column,
          flex_wrap: wrap,
          ..TestStyle::default()
        },
        &[item],
      );

      perform_layout(
        &tree,
        root,
        Size::new(Some(100.0), None),
        Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
      );

      assert_close(tree.layout(item).location.x, expected_x);
    }
  }

  #[test]
  fn a_static_position_takes_the_baseline_fallbacks() {
    for (alignment, expected_y) in [
      (AlignFlags::BASELINE, 0.0),
      (AlignFlags::LAST_BASELINE, 40.0),
    ] {
      let mut tree = TestTree::default();
      let absolute = baseline_leaf(
        &mut tree,
        TestStyle {
          position: PositionProperty::Absolute,
          align_self: self_align(alignment),
          ..TestStyle::default()
        },
        Size::new(20.0, 10.0),
        Some(8.0),
        Some(8.0),
      );
      let root = flex_container(
        &mut tree,
        TestStyle {
          flex_wrap: flex_wrap::T::WRAP_REVERSE,
          ..TestStyle::default()
        },
        &[absolute],
      );

      definite_layout(&tree, root, 100.0, 50.0);

      assert_close(tree.layout(absolute).location.y, expected_y);
    }
  }

  #[test]
  fn a_nested_flex_container_aligns_by_the_last_baseline_of_its_last_line() {
    for (content_height, inner_y, beside_y) in [(true, 0.0, 4.0), (false, 0.0, 4.0)] {
      let mut tree = TestTree::default();
      let upper = baseline_leaf(
        &mut tree,
        TestStyle::default(),
        Size::new(40.0, 10.0),
        Some(8.0),
        Some(8.0),
      );
      let lower = if content_height {
        tree.push_baseline_leaf(
          TestStyle {
            size: Size::new(size_px(40.0), size_auto()),
            flex_basis: basis_px(40.0),
            ..TestStyle::default()
          },
          Size::new(40.0, 12.0),
          Some(9.0),
          Some(9.0),
        )
      } else {
        baseline_leaf(
          &mut tree,
          TestStyle::default(),
          Size::new(40.0, 12.0),
          Some(9.0),
          Some(9.0),
        )
      };
      let inner = flex_container(
        &mut tree,
        TestStyle {
          size: Size::new(size_px(40.0), size_auto()),
          flex_basis: basis_px(40.0),
          flex_wrap: flex_wrap::T::WRAP,
          align_items: items(AlignFlags::FLEX_START),
          ..TestStyle::default()
        },
        &[upper, lower],
      );
      let beside = baseline_leaf(
        &mut tree,
        TestStyle::default(),
        Size::new(20.0, 20.0),
        Some(15.0),
        Some(15.0),
      );
      let root = flex_container(&mut tree, row(AlignFlags::LAST_BASELINE), &[inner, beside]);

      let output = perform_layout(
        &tree,
        root,
        Size::new(Some(100.0), None),
        Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent),
      );

      assert_size(tree.layout(inner).size, Size::new(40.0, 22.0));
      assert_close(tree.layout(inner).location.y, inner_y);
      assert_close(tree.layout(beside).location.y, beside_y);
      assert_eq!(output.last_baseline, Some(beside_y + 15.0));
    }
  }

  #[test]
  fn a_measurement_synthesizes_the_last_baseline_of_an_item_its_cross_pass_skipped() {
    let mut tree = TestTree::default();
    let first = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 10.0),
      Some(5.0),
      Some(7.0),
    );
    let last = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 30.0),
      Some(6.0),
      Some(25.0),
    );
    let root = flex_container(&mut tree, row(AlignFlags::FLEX_START), &[first, last]);
    let constraint = Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent);

    let measured = tree.compute_layout(
      root,
      LayoutInput::measure(
        Size::new(Some(100.0), None),
        constraint.definite_values(),
        constraint,
        RequestedAxis::Both,
      )
      .reading_first_baseline(true),
    );
    let probes = tree.measure_inputs(last);
    assert_eq!(probes.len(), 1, "{probes:?}");
    assert_eq!(
      probes[0].goal,
      LayoutGoal::Measure(RequestedAxis::Horizontal)
    );
    assert_eq!(measured.first_baseline, Some(5.0));
    assert_eq!(measured.last_baseline, Some(30.0));

    let committed = perform_layout(&tree, root, Size::new(Some(100.0), None), constraint);
    assert_eq!(committed.first_baseline, Some(5.0));
    assert_eq!(committed.last_baseline, Some(25.0));
  }

  #[test]
  fn a_last_baseline_request_measures_the_skipped_item_once() {
    let mut tree = TestTree::default();
    let first = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 10.0),
      Some(5.0),
      Some(7.0),
    );
    let last = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 30.0),
      Some(6.0),
      Some(25.0),
    );
    let root = flex_container(&mut tree, row(AlignFlags::FLEX_START), &[first, last]);
    let constraint = Size::new(AvailableSpace::Definite(100.0), AvailableSpace::MaxContent);

    let requested = tree.compute_layout(
      root,
      LayoutInput::measure(
        Size::new(Some(100.0), None),
        constraint.definite_values(),
        constraint,
        RequestedAxis::Both,
      )
      .reading_last_baseline(true),
    );

    let probes = tree.measure_inputs(last);
    assert_eq!(probes.len(), 2, "{probes:?}");
    assert_eq!(
      probes
        .iter()
        .filter(|probe| probe.goal == LayoutGoal::Measure(RequestedAxis::Both))
        .count(),
      1
    );
    assert_eq!(requested.first_baseline, Some(5.0));
    assert_eq!(requested.last_baseline, Some(25.0));
  }

  #[test]
  fn layout_containment_exports_neither_baseline() {
    let mut tree = TestTree::default();
    let child = baseline_leaf(
      &mut tree,
      TestStyle::default(),
      Size::new(20.0, 20.0),
      Some(5.0),
      Some(15.0),
    );
    let root = flex_container(
      &mut tree,
      TestStyle {
        containment: crate::layout_engine::style::Contain::LAYOUT,
        ..row(AlignFlags::LAST_BASELINE)
      },
      &[child],
    );

    let committed = definite_layout(&tree, root, 100.0, 40.0);
    assert_eq!(committed.first_baseline, None);
    assert_eq!(committed.last_baseline, None);
    let measured = measure_layout(&tree, root, Size::NONE, Size::MAX_CONTENT);
    assert_eq!(measured.last_baseline, None);
    assert_close(tree.layout(child).location.y, 20.0);
  }
}

mod unrequested_measurement {
  use super::*;

  pub(super) fn stretched_ratio_beside_paragraph(
    tree: &mut TestTree,
    direction: flex_direction::T,
  ) -> TestId {
    let text = paragraph(tree);
    let image = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        ..TestStyle::default()
      },
      &[text, image],
    )
  }

  pub(super) fn percentage_grandchild(tree: &mut TestTree, direction: flex_direction::T) -> TestId {
    let image = tree.push_measured_leaf(
      TestStyle {
        size: Size::new(size_pct(1.0), size_auto()),
        ..TestStyle::default()
      },
      bitmap_leaf,
    );
    let wide = fixed_leaf(tree, 120.0, 10.0);
    let view = flex_container(
      tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        ..TestStyle::default()
      },
      &[image],
    );
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        ..TestStyle::default()
      },
      &[wide, view],
    )
  }

  pub(super) fn stretched_aspect_ratio(
    tree: &mut TestTree,
    direction: flex_direction::T,
  ) -> TestId {
    let tall = fixed_leaf(tree, 30.0, 60.0);
    let square = tree.push_leaf(
      TestStyle {
        aspect_ratio: ratio(1.0),
        ..TestStyle::default()
      },
      Size::ZERO,
      None,
    );
    let wide = tree.push_leaf(
      TestStyle {
        aspect_ratio: ratio(2.0),
        ..TestStyle::default()
      },
      Size::new(10.0, 5.0),
      None,
    );
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        ..TestStyle::default()
      },
      &[tall, square, wide],
    )
  }

  pub(super) fn nested_percentages(tree: &mut TestTree, direction: flex_direction::T) -> TestId {
    let leaf = tree.push_leaf(
      TestStyle {
        size: Size::new(size_pct(0.5), size_px(20.0)),
        margin: Edges::uniform(margin_pct(0.1)),
        padding: Edges::uniform(npct(0.05)),
        ..TestStyle::default()
      },
      Size::new(40.0, 20.0),
      None,
    );
    let text = paragraph(tree);
    let inner = flex_container(
      tree,
      TestStyle {
        flex_basis: basis_pct(0.6),
        padding: Edges::uniform(npct(0.1)),
        flex_wrap: flex_wrap::T::WRAP,
        gap: Size::new(gap_pct(0.1), gap_pct(0.1)),
        ..TestStyle::default()
      },
      &[leaf, text],
    );
    let sibling = tree.push_leaf(
      TestStyle {
        flex_basis: basis_pct(0.4),
        min_size: Size::new(size_pct(0.2), size_auto()),
        ..TestStyle::default()
      },
      Size::new(30.0, 30.0),
      None,
    );
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        padding: Edges::uniform(npct(0.05)),
        ..TestStyle::default()
      },
      &[inner, sibling],
    )
  }

  pub(super) fn stretched_min_height(tree: &mut TestTree, direction: flex_direction::T) -> TestId {
    let short = tree.push_leaf(
      TestStyle {
        min_size: Size::new(size_auto(), size_px(70.0)),
        flex_grow: nn(1.0),
        ..TestStyle::default()
      },
      Size::new(40.0, 10.0),
      None,
    );
    let text = paragraph(tree);
    let column = flex_container(
      tree,
      TestStyle {
        flex_direction: flex_direction::T::Column,
        min_size: Size::new(size_auto(), size_px(40.0)),
        ..TestStyle::default()
      },
      &[text],
    );
    let image = tree.push_measured_leaf(TestStyle::default(), bitmap_leaf);
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        ..TestStyle::default()
      },
      &[short, column, image],
    )
  }

  pub(super) fn wrapping_baselines(tree: &mut TestTree, direction: flex_direction::T) -> TestId {
    let mut children = Vec::new();
    for (width, baseline) in [(80.0, Some(12.0)), (140.0, None), (60.0, Some(30.0))] {
      children.push(tree.push_leaf(
        TestStyle {
          flex_grow: nn(1.0),
          align_self: self_align(AlignFlags::BASELINE),
          ..fixed_leaf_style(width, 40.0)
        },
        Size::new(width, 40.0),
        baseline,
      ));
    }
    children.push(paragraph(tree));
    flex_container(
      tree,
      TestStyle {
        flex_direction: direction,
        flex_wrap: flex_wrap::T::WRAP,
        align_content: content(AlignFlags::SPACE_BETWEEN),
        gap: Size::new(gap_px(5.0), gap_pct(0.1)),
        ..TestStyle::default()
      },
      &children,
    )
  }
}

#[test]
fn a_measurement_reading_no_baseline_agrees_with_the_full_pipeline() {
  use unrequested_measurement::*;
  type Shape = fn(&mut TestTree, flex_direction::T) -> TestId;
  let shapes: [(&str, Shape); 6] = [
    (
      "stretched ratio beside a paragraph",
      stretched_ratio_beside_paragraph,
    ),
    ("column with a percentage grandchild", percentage_grandchild),
    ("stretched aspect-ratio", stretched_aspect_ratio),
    ("nested percentages", nested_percentages),
    ("stretched min-height row", stretched_min_height),
    ("wrapping baseline row", wrapping_baselines),
  ];
  let constraints = [
    (Size::NONE, Size::MAX_CONTENT),
    (Size::NONE, Size::MIN_CONTENT),
    (
      Size::NONE,
      Size::new(AvailableSpace::Definite(600.0), AvailableSpace::MaxContent),
    ),
    (
      Size::NONE,
      Size::new(
        AvailableSpace::Definite(300.0),
        AvailableSpace::Definite(90.0),
      ),
    ),
    (
      Size::new(None, Some(150.0)),
      Size::new(AvailableSpace::MaxContent, AvailableSpace::Definite(150.0)),
    ),
    (
      Size::new(Some(450.0), None),
      Size::new(AvailableSpace::Definite(450.0), AvailableSpace::MaxContent),
    ),
  ];
  for (label, build) in shapes {
    for direction in [flex_direction::T::Row, flex_direction::T::Column] {
      for (known, available) in constraints {
        for axis in [
          RequestedAxis::Horizontal,
          RequestedAxis::Vertical,
          RequestedAxis::Both,
        ] {
          for sizing_mode in [SizingMode::ApplySizeStyles, SizingMode::IgnoreSizeStyles] {
            let mut input =
              LayoutInput::measure(known, available.definite_values(), available, axis);
            input.sizing_mode = sizing_mode;
            let run = |input: LayoutInput| {
              let mut tree = TestTree::default();
              tree.enable_cache();
              let root = build(&mut tree, direction);
              let output = tree.compute_layout(root, input);
              definite_layout(&tree, root, 500.0, 400.0);
              let layouts = (0..tree.nodes.len())
                .map(|id| tree.layout(id))
                .collect::<Vec<_>>();
              (output, layouts)
            };
            let (plain, plain_layouts) = run(input);
            let (full, full_layouts) = run(
              input
                .reading_first_baseline(true)
                .reading_last_baseline(true),
            );
            let case = format!(
              "{label}, {direction:?}, {known:?} in {available:?}, \
                             {axis:?}, {sizing_mode:?}"
            );
            assert_eq!(plain.size, full.size, "{case}");
            assert_eq!(plain.content_size, full.content_size, "{case}");
            assert_eq!(plain_layouts, full_layouts, "{case}");
          }
        }
      }
    }
  }
}

#[test]
fn a_fit_content_limit_counts_the_box_that_box_sizing_names() {
  fn content(input: LeafMeasureInput) -> LeafMetrics {
    let width = match input.available_space.width {
      AvailableSpace::MinContent => 20.0,
      _ => 80.0,
    };
    LeafMetrics::new(Size::new(width, 10.0))
  }
  let padding = Edges {
    left: npx(10.0),
    right: npx(10.0),
    top: npx(0.0),
    bottom: npx(0.0),
  };
  let basis = TestStyle {
    flex_basis: basis_fit_content_px(50.0),
    ..TestStyle::default()
  };
  let preferred = TestStyle {
    size: Size::new(size_fit_content_px(50.0), size_auto()),
    ..TestStyle::default()
  };
  let maximum = TestStyle {
    max_size: Size::new(max_fit_content_px(50.0), max_none()),
    ..TestStyle::default()
  };
  for (name, style) in [
    ("flex-basis", basis),
    ("width", preferred),
    ("max-width", maximum),
  ] {
    for (box_sizing, expected) in [
      (box_sizing::T::ContentBox, 70.0),
      (box_sizing::T::BorderBox, 50.0),
    ] {
      let mut tree = TestTree::default();
      let item = tree.push_measured_leaf(
        TestStyle {
          padding: padding.clone(),
          box_sizing,
          ..style.clone()
        },
        content,
      );
      let root = flex_container(&mut tree, TestStyle::default(), &[item]);
      definite_layout(&tree, root, 200.0, 20.0);
      assert_eq!(
        (name, box_sizing, tree.layout(item).size.width),
        (name, box_sizing, expected)
      );
    }
  }
}

#[test]
fn an_absolute_childs_static_position_uses_its_final_size() {
  let mut tree = TestTree::default();
  let child = tree.push_leaf(
    TestStyle {
      position: PositionProperty::Absolute,
      inset: Edges {
        left: inset_px(10.0),
        right: inset_px(10.0),
        top: inset_auto(),
        bottom: inset_auto(),
      },
      aspect_ratio: ratio(2.0),
      ..TestStyle::default()
    },
    Size::ZERO,
    None,
  );
  let root = flex_container(
    &mut tree,
    TestStyle {
      align_items: items(AlignFlags::CENTER),
      ..TestStyle::default()
    },
    &[child],
  );

  definite_layout(&tree, root, 100.0, 100.0);

  assert_size(tree.layout(child).size, Size::new(80.0, 40.0));
  assert_point(tree.layout(child).location, Point::new(10.0, 30.0));
}

#[test]
#[allow(clippy::too_many_lines)]
fn overflowing_distributed_alignment_falls_back_to_the_start_edge() {
  use direction::T::{Ltr, Rtl};
  use flex_direction::T::{Column, Row, RowReverse};

  let locate = |alignment, direction, flex_direction, flex_wrap, item: Size<f32>, count, root| {
    let mut tree = TestTree::default();
    let items = (0..count)
      .map(|_| {
        let mut style = fixed_leaf_style(item.width, item.height);
        style.flex_shrink = nn(0.0);
        tree.push_leaf(style, item, None)
      })
      .collect::<Vec<_>>();
    let style = TestStyle {
      direction,
      flex_direction,
      flex_wrap,
      justify_content: content(alignment),
      align_content: content(alignment),
      ..TestStyle::default()
    };
    let container = flex_container(&mut tree, style, &items);
    let Size { width, height } = root;
    definite_layout(&tree, container, width, height);
    items
      .iter()
      .map(|&item| tree.layout(item).location)
      .map(|location| (location.x, location.y))
      .collect::<Vec<_>>()
  };
  let wide = Size::new(140.0, 20.0);
  let small = Size::new(60.0, 20.0);
  let square = Size::new(20.0, 20.0);
  let line = Size::new(100.0, 20.0);
  let cases = [
    (
      Ltr,
      Row,
      flex_wrap::T::NOWRAP,
      wide,
      1,
      line,
      vec![(0.0, 0.0)],
    ),
    (
      Rtl,
      Row,
      flex_wrap::T::NOWRAP,
      wide,
      1,
      line,
      vec![(-40.0, 0.0)],
    ),
    (
      Ltr,
      RowReverse,
      flex_wrap::T::NOWRAP,
      wide,
      1,
      line,
      vec![(0.0, 0.0)],
    ),
    (
      Rtl,
      RowReverse,
      flex_wrap::T::NOWRAP,
      wide,
      1,
      line,
      vec![(-40.0, 0.0)],
    ),
    (
      Ltr,
      Row,
      flex_wrap::T::NOWRAP,
      small,
      2,
      line,
      vec![(0.0, 0.0), (60.0, 0.0)],
    ),
    (
      Rtl,
      Row,
      flex_wrap::T::NOWRAP,
      small,
      2,
      line,
      vec![(40.0, 0.0), (-20.0, 0.0)],
    ),
    (
      Ltr,
      Row,
      flex_wrap::T::NOWRAP,
      small,
      1,
      line,
      vec![(20.0, 0.0)],
    ),
    (
      Rtl,
      Row,
      flex_wrap::T::NOWRAP,
      small,
      1,
      line,
      vec![(20.0, 0.0)],
    ),
    (
      Ltr,
      Row,
      flex_wrap::T::WRAP,
      square,
      2,
      Size::new(20.0, 30.0),
      vec![(0.0, 0.0), (0.0, 20.0)],
    ),
    (
      Rtl,
      Row,
      flex_wrap::T::WRAP,
      square,
      2,
      Size::new(20.0, 30.0),
      vec![(0.0, 0.0), (0.0, 20.0)],
    ),
    (
      Ltr,
      Row,
      flex_wrap::T::WRAP_REVERSE,
      square,
      2,
      Size::new(20.0, 30.0),
      vec![(0.0, 20.0), (0.0, 0.0)],
    ),
    (
      Ltr,
      Column,
      flex_wrap::T::WRAP,
      square,
      2,
      Size::new(30.0, 20.0),
      vec![(0.0, 0.0), (20.0, 0.0)],
    ),
    (
      Rtl,
      Column,
      flex_wrap::T::WRAP,
      square,
      2,
      Size::new(30.0, 20.0),
      vec![(10.0, 0.0), (-10.0, 0.0)],
    ),
    (
      Ltr,
      Row,
      flex_wrap::T::WRAP,
      square,
      1,
      Size::new(20.0, 40.0),
      vec![(0.0, 10.0)],
    ),
  ];
  for alignment in [AlignFlags::SPACE_AROUND, AlignFlags::SPACE_EVENLY] {
    let observed = cases
      .iter()
      .map(|&(direction, axis, wrap, item, count, root, _)| {
        locate(alignment, direction, axis, wrap, item, count, root)
      })
      .collect::<Vec<_>>();
    let expected = cases.iter().map(|case| case.6.clone()).collect::<Vec<_>>();
    assert_eq!(observed, expected, "{alignment:?}");
  }
}

const LIMITED_RATIO_LEAVES: [(Limits, Size<f32>); 13] = [
  (Limits::NONE.max(None, Some(25.0)), Size::new(50.0, 25.0)),
  (Limits::NONE.min(None, Some(100.0)), Size::new(200.0, 100.0)),
  (Limits::NONE.max(Some(50.0), None), Size::new(50.0, 25.0)),
  (Limits::NONE.min(Some(200.0), None), Size::new(200.0, 100.0)),
  (
    Limits::NONE.max(Some(80.0), Some(20.0)),
    Size::new(40.0, 20.0),
  ),
  (
    Limits::NONE.max(Some(50.0), Some(40.0)),
    Size::new(50.0, 25.0),
  ),
  (
    Limits::NONE.min(Some(150.0), Some(60.0)),
    Size::new(150.0, 75.0),
  ),
  (
    Limits::NONE.min(Some(120.0), Some(100.0)),
    Size::new(200.0, 100.0),
  ),
  (
    Limits::NONE.min(None, Some(60.0)).max(Some(50.0), None),
    Size::new(50.0, 60.0),
  ),
  (
    Limits::NONE.min(Some(80.0), None).max(None, Some(25.0)),
    Size::new(80.0, 25.0),
  ),
  (
    Limits::NONE.min(None, Some(60.0)).max(None, Some(60.0)),
    Size::new(120.0, 60.0),
  ),
  (
    Limits::NONE
      .size(None, Some(50.0))
      .min(None, Some(100.0))
      .max(Some(120.0), None),
    Size::new(120.0, 100.0),
  ),
  (
    Limits::NONE.size(Some(200.0), None).max(None, Some(25.0)),
    Size::new(200.0, 25.0),
  ),
];

fn ratio_content(input: LeafMeasureInput) -> LeafMetrics {
  let width = match input.available_space.width {
    AvailableSpace::Definite(width) => width.min(100.0),
    AvailableSpace::MinContent | AvailableSpace::MaxContent => 100.0,
  };
  LeafMetrics::new(Size::new(width, 10.0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RatioLeaf {
  Picture,
  PictureWithAutoRatio,
  Text,
  TextWithAutoRatio,
}

impl RatioLeaf {
  const ALL: [Self; 4] = [
    Self::Picture,
    Self::PictureWithAutoRatio,
    Self::Text,
    Self::TextWithAutoRatio,
  ];

  const fn is_picture(self) -> bool {
    matches!(self, Self::Picture | Self::PictureWithAutoRatio)
  }
}

fn auto_ratio(value: f32) -> stylo::values::computed::AspectRatio {
  let mut ratio = support::ratio(value);
  ratio.auto = true;
  ratio
}

fn push_ratio_leaf(
  tree: &mut TestTree,
  limits: Limits,
  position: PositionProperty,
  leaf: RatioLeaf,
) -> TestId {
  let mut style = TestStyle {
    position,
    ..limits.style()
  };
  match leaf {
    RatioLeaf::Picture => {}
    RatioLeaf::PictureWithAutoRatio => style.aspect_ratio = auto_ratio(1.0),
    RatioLeaf::Text => style.aspect_ratio = support::ratio(2.0),
    RatioLeaf::TextWithAutoRatio => style.aspect_ratio = auto_ratio(2.0),
  }
  if leaf.is_picture() {
    tree.push_picture(style, Size::new(100.0, 50.0))
  } else {
    tree.push_measured_leaf(style, ratio_content)
  }
}

#[test]
fn a_ratio_leaf_transfers_the_limits_of_either_axis() {
  for kind in RatioLeaf::ALL {
    for (limits, expected) in LIMITED_RATIO_LEAVES {
      let mut sizes = Vec::new();
      for parent in ["root", "absolute", "grid", "linear", "relative"] {
        let mut tree = TestTree::default();
        let position = if parent == "absolute" {
          PositionProperty::Absolute
        } else {
          PositionProperty::Relative
        };
        let leaf = push_ratio_leaf(&mut tree, limits, position, kind);
        let style = TestStyle {
          align_items: items(AlignFlags::START),
          justify_items: support::justify_items(AlignFlags::START),
          ..TestStyle::default()
        };
        let container = match parent {
          "root" => leaf,
          "absolute" => tree.push_flex(style, vec![leaf]),
          "grid" => tree.push_grid(style, vec![leaf]),
          "linear" => tree.push_linear(style, vec![leaf]),
          _ => tree.push_relative(style, vec![leaf]),
        };
        if parent == "root" {
          tree.compute_root_layout(
            leaf,
            Size::new(
              AvailableSpace::Definite(300.0),
              AvailableSpace::Definite(300.0),
            ),
          );
        } else {
          definite_layout(&tree, container, 300.0, 300.0);
        }
        sizes.push(tree.layout(leaf).size);
      }
      assert_eq!(sizes, vec![expected; 5], "{kind:?} {limits:?}");
    }
  }
}

#[test]
fn a_ratio_leaf_answers_one_axis_with_the_size_it_commits() {
  for kind in RatioLeaf::ALL {
    for (limits, expected) in LIMITED_RATIO_LEAVES {
      let mut tree = TestTree::default();
      let leaf = push_ratio_leaf(&mut tree, limits, PositionProperty::Relative, kind);
      let measured = |axis| {
        tree
          .compute_layout(
            leaf,
            LayoutInput::measure(Size::NONE, Size::NONE, Size::MAX_CONTENT, axis),
          )
          .size
      };
      let answered = Size::new(
        measured(RequestedAxis::Horizontal).width,
        measured(RequestedAxis::Vertical).height,
      );
      assert_eq!(answered, expected, "{kind:?} {limits:?}");
    }
  }
}

#[test]
fn an_item_is_measured_at_its_limited_cross_size() {
  let cases = [
    (
      Limits::NONE.max(Some(50.0), None),
      0.0,
      [50.0, 40.0],
      [50.0, 40.0],
    ),
    (
      Limits::NONE.size(Some(100.0), None).max(Some(50.0), None),
      0.0,
      [50.0, 40.0],
      [50.0, 40.0],
    ),
    (
      Limits::NONE.size(Some(20.0), None).min(Some(50.0), None),
      0.0,
      [50.0, 40.0],
      [50.0, 40.0],
    ),
    (
      Limits::NONE.max(Some(50.0), None),
      10.0,
      [50.0, 40.0],
      [50.0, 40.0],
    ),
    (
      Limits::NONE.min(Some(250.0), None),
      0.0,
      [250.0, 10.0],
      [300.0, 10.0],
    ),
    (
      Limits::NONE.min(Some(5.0), None).max(Some(280.0), None),
      0.0,
      [200.0, 10.0],
      [280.0, 10.0],
    ),
  ];
  for (limits, margin, at_start, stretched) in cases {
    for (alignment, [cross, main]) in [
      (AlignFlags::START, at_start),
      (AlignFlags::STRETCH, stretched),
    ] {
      let column = {
        let mut tree = TestTree::default();
        let mut style = limits.style();
        style.margin.left = margin_px(margin);
        style.margin.right = margin_px(margin);
        let item = tree.push_measured_leaf(style, wrapping_text);
        let container = TestStyle {
          flex_direction: flex_direction::T::Column,
          align_items: items(alignment),
          ..TestStyle::default()
        };
        let root = flex_container(&mut tree, container, &[item]);
        definite_layout(&tree, root, 300.0, 300.0);
        tree.layout(item).size
      };
      let row = {
        let limits = limits.turned();
        let mut tree = TestTree::default();
        let mut style = limits.style();
        style.margin.top = margin_px(margin);
        style.margin.bottom = margin_px(margin);
        let item = tree.push_measured_leaf(style, vertical_text);
        let container = TestStyle {
          align_items: items(alignment),
          ..TestStyle::default()
        };
        let root = flex_container(&mut tree, container, &[item]);
        definite_layout(&tree, root, 300.0, 300.0);
        tree.layout(item).size
      };
      assert_eq!(
        (column, row),
        (Size::new(cross, main), Size::new(main, cross)),
        "{limits:?} {alignment:?}"
      );
    }
  }
}

#[test]
fn a_picture_item_follows_its_limited_cross_size() {
  let cases = [
    (
      flex_direction::T::Column,
      Limits::NONE.max(Some(50.0), None),
      Size::new(50.0, 25.0),
    ),
    (
      flex_direction::T::Column,
      Limits::NONE.size(Some(100.0), None).max(Some(50.0), None),
      Size::new(50.0, 25.0),
    ),
    (
      flex_direction::T::Column,
      Limits::NONE.min(Some(200.0), None),
      Size::new(200.0, 100.0),
    ),
    (
      flex_direction::T::Row,
      Limits::NONE.max(None, Some(25.0)),
      Size::new(50.0, 25.0),
    ),
    (
      flex_direction::T::Row,
      Limits::NONE.size(None, Some(50.0)).max(None, Some(25.0)),
      Size::new(50.0, 25.0),
    ),
    (
      flex_direction::T::Row,
      Limits::NONE.min(None, Some(100.0)),
      Size::new(200.0, 100.0),
    ),
  ];
  for (flex_direction, limits, expected) in cases {
    let mut tree = TestTree::default();
    let picture = tree.push_picture(limits.style(), Size::new(100.0, 50.0));
    let container = TestStyle {
      flex_direction,
      align_items: items(AlignFlags::START),
      ..TestStyle::default()
    };
    let root = flex_container(&mut tree, container, &[picture]);
    definite_layout(&tree, root, 300.0, 300.0);
    assert_eq!(
      tree.layout(picture).size,
      expected,
      "{flex_direction:?} {limits:?}"
    );
  }
}

#[test]
fn a_wrapping_column_item_is_as_wide_as_its_limited_height_needs() {
  for limits in [
    Limits::NONE.max(None, Some(40.0)),
    Limits::NONE.size(None, Some(80.0)).max(None, Some(40.0)),
    Limits::NONE.size(None, Some(20.0)).min(None, Some(40.0)),
  ] {
    for alignment in [AlignFlags::START, AlignFlags::STRETCH] {
      let mut tree = TestTree::default();
      let boxes = (0..4)
        .map(|_| {
          let mut style = fixed_leaf_style(10.0, 20.0);
          style.flex_shrink = nn(0.0);
          tree.push_leaf(style, Size::new(10.0, 20.0), None)
        })
        .collect::<Vec<_>>();
      let style = TestStyle {
        flex_direction: flex_direction::T::Column,
        flex_wrap: flex_wrap::T::WRAP,
        ..limits.style()
      };
      let item = flex_container(&mut tree, style, &boxes);
      let container = TestStyle {
        align_items: items(alignment),
        ..TestStyle::default()
      };
      let root = flex_container(&mut tree, container, &[item]);
      definite_layout(&tree, root, 300.0, 300.0);
      assert_eq!(
        tree.layout(item).size,
        Size::new(20.0, 40.0),
        "{limits:?} {alignment:?}"
      );
    }
  }
}

#[test]
fn a_ratio_item_transfers_the_limits_of_its_cross_axis() {
  let cases = LIMITED_RATIO_LEAVES.into_iter().chain([(
    Limits::NONE.size(Some(100.0), None).max(Some(50.0), None),
    Size::new(50.0, 25.0),
  )]);
  for (limits, expected) in cases {
    for flex_direction in [flex_direction::T::Row, flex_direction::T::Column] {
      for kind in RatioLeaf::ALL {
        let mut tree = TestTree::default();
        let item = push_ratio_leaf(&mut tree, limits, PositionProperty::Relative, kind);
        let container = TestStyle {
          flex_direction,
          align_items: items(AlignFlags::START),
          ..TestStyle::default()
        };
        let root = flex_container(&mut tree, container, &[item]);
        definite_layout(&tree, root, 300.0, 300.0);
        assert_eq!(
          tree.layout(item).size,
          expected,
          "{kind:?} {flex_direction:?} {limits:?}"
        );
      }
    }
  }
}

#[test]
fn an_empty_ratio_item_takes_its_size_from_its_limits() {
  let cases = [
    (
      Limits::NONE.min(None, Some(60.0)).max(Some(50.0), None),
      Size::new(50.0, 60.0),
    ),
    (Limits::NONE.min(None, Some(60.0)), Size::new(120.0, 60.0)),
    (Limits::NONE.min(Some(60.0), None), Size::new(60.0, 30.0)),
  ];
  for (limits, expected) in cases {
    for flex_direction in [flex_direction::T::Row, flex_direction::T::Column] {
      for is_leaf in [true, false] {
        let mut tree = TestTree::default();
        let style = TestStyle {
          aspect_ratio: support::ratio(2.0),
          ..limits.style()
        };
        let item = if is_leaf {
          tree.push_leaf(style, Size::ZERO, None)
        } else {
          flex_container(&mut tree, style, &[])
        };
        let container = TestStyle {
          flex_direction,
          align_items: items(AlignFlags::START),
          ..TestStyle::default()
        };
        let root = flex_container(&mut tree, container, &[item]);
        let output = perform_layout(&tree, root, Size::NONE, Size::MAX_CONTENT);
        assert_eq!(
          (tree.layout(item).size, output.size),
          (expected, expected),
          "leaf={is_leaf} {flex_direction:?} {limits:?}"
        );
      }
    }
  }
}

#[test]
fn a_ratio_item_keeps_the_natural_ratio_when_its_ratio_is_auto() {
  for flex_direction in [flex_direction::T::Row, flex_direction::T::Column] {
    let mut tree = TestTree::default();
    let mut style = TestStyle {
      aspect_ratio: support::ratio(1.0),
      ..TestStyle::default()
    };
    style.aspect_ratio.auto = true;
    let picture = tree.push_picture(style, Size::new(100.0, 50.0));
    let container = TestStyle {
      flex_direction,
      align_items: items(AlignFlags::START),
      ..TestStyle::default()
    };
    let root = flex_container(&mut tree, container, &[picture]);
    definite_layout(&tree, root, 300.0, 300.0);
    assert_eq!(tree.layout(picture).size, Size::new(100.0, 50.0));
  }
}

#[test]
fn a_leaf_measures_its_content_at_its_limited_width() {
  let cases = [
    (AvailableSpace::MaxContent, Limits::NONE, [200.0, 10.0]),
    (
      AvailableSpace::MaxContent,
      Limits::NONE.max(Some(50.0), None),
      [50.0, 40.0],
    ),
    (
      AvailableSpace::MaxContent,
      Limits::NONE.min(Some(250.0), None),
      [250.0, 10.0],
    ),
    (AvailableSpace::MinContent, Limits::NONE, [10.0, 200.0]),
    (
      AvailableSpace::MinContent,
      Limits::NONE.min(Some(50.0), None),
      [50.0, 40.0],
    ),
  ];
  for (available, limits, [width, height]) in cases {
    let mut tree = TestTree::default();
    let leaf = tree.push_measured_leaf(limits.style(), wrapping_text);
    let space = Size::new(available, AvailableSpace::MaxContent);
    let measured = |axis| {
      tree.compute_layout(
        leaf,
        LayoutInput::measure(Size::NONE, Size::NONE, space, axis),
      )
    };
    let committed = perform_layout(&tree, leaf, Size::NONE, space);
    let expected = Size::new(width, height);
    assert_eq!(
      (
        measured(RequestedAxis::Horizontal).size.width,
        measured(RequestedAxis::Vertical).size.height,
        measured(RequestedAxis::Both).size,
        committed.size,
      ),
      (width, height, expected, expected),
      "{available:?} {limits:?}"
    );
  }
}

const RATIO_ITEMS: &[(bool, bool, f32, Limits, [f32; 10])] = &[
  (
    false,
    true,
    0.0,
    Limits::NONE.max(None, Some(20.0)),
    [40.0, 20.0, 0.0, 20.0, 0.0, 20.0, 300.0, 20.0, 300.0, 0.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.max(None, Some(20.0)),
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.max(Some(50.0), None),
    [50.0, 300.0, 0.0, 300.0, 0.0, 80.0, 50.0, 25.0, 50.0, 0.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.max(Some(50.0), None),
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.min(None, Some(200.0)),
    [
      600.0, 300.0, 400.0, 210.0, 400.0, 200.0, 300.0, 200.0, 400.0, 200.0,
    ],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.min(None, Some(200.0)),
    [
      400.0, 200.0, 400.0, 200.0, 400.0, 200.0, 400.0, 200.0, 400.0, 200.0,
    ],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.min(Some(200.0), None),
    [
      600.0, 300.0, 200.0, 300.0, 200.0, 100.0, 300.0, 150.0, 300.0, 100.0,
    ],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.min(Some(200.0), None),
    [
      200.0, 100.0, 200.0, 100.0, 200.0, 100.0, 200.0, 100.0, 200.0, 100.0,
    ],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.max(Some(100.0), Some(20.0)),
    [40.0, 20.0, 0.0, 20.0, 0.0, 20.0, 100.0, 20.0, 100.0, 0.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.size(None, Some(100.0)).max(None, Some(20.0)),
    [40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 300.0, 20.0, 300.0, 20.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.size(None, Some(100.0)).max(None, Some(20.0)),
    [40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 40.0, 20.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.size(Some(100.0), None).max(Some(50.0), None),
    [50.0, 300.0, 50.0, 300.0, 50.0, 80.0, 50.0, 25.0, 50.0, 25.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.size(Some(100.0), None).max(Some(50.0), None),
    [50.0, 25.0, 50.0, 25.0, 50.0, 25.0, 50.0, 25.0, 50.0, 25.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.size(None, Some(20.0)),
    [40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 300.0, 20.0, 300.0, 20.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.size(None, Some(20.0)),
    [40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 40.0, 20.0],
  ),
  (
    false,
    true,
    0.0,
    Limits::NONE.size(Some(60.0), None),
    [60.0, 300.0, 60.0, 300.0, 60.0, 80.0, 60.0, 30.0, 60.0, 30.0],
  ),
  (
    false,
    false,
    0.0,
    Limits::NONE.size(Some(60.0), None),
    [60.0, 30.0, 60.0, 30.0, 60.0, 30.0, 60.0, 30.0, 60.0, 30.0],
  ),
  (
    false,
    true,
    1.0,
    Limits::NONE.size(None, Some(40.0)),
    [
      220.0, 40.0, 220.0, 40.0, 220.0, 40.0, 300.0, 40.0, 440.0, 220.0,
    ],
  ),
  (
    false,
    false,
    1.0,
    Limits::NONE.size(None, Some(40.0)),
    [
      220.0, 40.0, 220.0, 40.0, 220.0, 40.0, 80.0, 40.0, 440.0, 220.0,
    ],
  ),
  (
    false,
    true,
    1.0,
    Limits::NONE.size(Some(40.0), None),
    [
      220.0, 300.0, 220.0, 300.0, 220.0, 110.0, 40.0, 20.0, 40.0, 220.0,
    ],
  ),
  (
    false,
    false,
    1.0,
    Limits::NONE.size(Some(40.0), None),
    [
      220.0, 110.0, 220.0, 110.0, 220.0, 110.0, 40.0, 20.0, 40.0, 220.0,
    ],
  ),
  (
    true,
    true,
    0.0,
    Limits::NONE.max(None, Some(20.0)),
    [40.0, 20.0, 40.0, 20.0, 40.0, 20.0, 300.0, 20.0, 300.0, 20.0],
  ),
  (
    true,
    true,
    0.0,
    Limits::NONE.max(Some(50.0), None),
    [50.0, 300.0, 50.0, 300.0, 50.0, 80.0, 50.0, 25.0, 50.0, 25.0],
  ),
  (
    true,
    true,
    0.0,
    Limits::NONE.min(None, Some(200.0)),
    [
      600.0, 300.0, 400.0, 210.0, 400.0, 200.0, 300.0, 200.0, 400.0, 200.0,
    ],
  ),
  (
    true,
    true,
    0.0,
    Limits::NONE.size(Some(60.0), None),
    [60.0, 300.0, 60.0, 300.0, 60.0, 80.0, 60.0, 30.0, 60.0, 30.0],
  ),
  (
    true,
    true,
    1.0,
    Limits::NONE.size(None, Some(40.0)),
    [
      220.0, 40.0, 220.0, 40.0, 220.0, 40.0, 300.0, 40.0, 440.0, 220.0,
    ],
  ),
];

#[test]
fn a_ratio_item_is_stretched_and_transfers_its_used_size() {
  let mut wrong = Vec::new();
  for (natural, stretched, grow, limits, expected) in RATIO_ITEMS.iter().copied() {
    let containers = [
      (flex_direction::T::Row, Some(300.0), flex_wrap::T::NOWRAP),
      (flex_direction::T::Row, Some(300.0), flex_wrap::T::WRAP),
      (flex_direction::T::Row, None, flex_wrap::T::NOWRAP),
      (flex_direction::T::Column, None, flex_wrap::T::NOWRAP),
      (flex_direction::T::Column, Some(300.0), flex_wrap::T::WRAP),
    ];
    let cases = containers.into_iter().zip(expected.chunks_exact(2));
    for (((direction, height, wrap), size), auto) in
      cases.flat_map(|case| [(case, false), (case, true)])
    {
      let mut tree = TestTree::default();
      let mut style = TestStyle {
        flex_grow: nn(grow),
        flex_shrink: nn(0.0),
        ..limits.style()
      };
      if !stretched {
        style.align_self = support::self_align(AlignFlags::START);
      }
      let item = if natural {
        if auto {
          style.aspect_ratio = auto_ratio(1.0);
        }
        tree.push_picture(style, Size::new(100.0, 50.0))
      } else {
        style.aspect_ratio = if auto {
          auto_ratio(2.0)
        } else {
          support::ratio(2.0)
        };
        tree.push_leaf(style, Size::ZERO, None)
      };
      let sibling = support::fixed_leaf(&mut tree, 80.0, 80.0);
      let container = TestStyle {
        flex_direction: direction,
        flex_wrap: wrap,
        ..TestStyle::default()
      };
      let root = flex_container(&mut tree, container, &[item, sibling]);
      let known = Size::new(Some(300.0), height);
      let available = known.map(|size| size.map_or(AvailableSpace::MaxContent, Into::into));
      perform_layout(&tree, root, known, available);
      let (found, size) = (tree.layout(item).size, Size::new(size[0], size[1]));
      if found != size {
        wrong.push(format!(
          "natural={natural} auto={auto} stretched={stretched} grow={grow} {limits:?} in {direction:?} {height:?} {wrap:?}: {found:?}, expected {size:?}"
        ));
      }
    }
  }
  assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_ratio_item_transfers_the_cross_size_of_the_probe_it_reads() {
  for (min_height, height) in [
    (size_auto(), 100.0),
    (StyleSize::MinContent, 100.0),
    (support::size_fit_content_px(0.0), 100.0),
  ] {
    let mut tree = TestTree::default();
    let style = TestStyle {
      min_size: Size::new(size_auto(), min_height.clone()),
      aspect_ratio: support::ratio(2.0),
      ..TestStyle::default()
    };
    let item = tree.push_measured_leaf(style, support::vertical_text);
    let container = TestStyle {
      flex_direction: flex_direction::T::Column,
      align_items: items(AlignFlags::START),
      ..TestStyle::default()
    };
    let root = flex_container(&mut tree, container, &[item]);
    let available = Size::new(AvailableSpace::Definite(300.0), AvailableSpace::MinContent);
    let output = perform_layout(&tree, root, Size::new(Some(300.0), None), available);
    assert_eq!(
      (tree.layout(item).size.height, output.size.height),
      (height, height),
      "{min_height:?}"
    );
  }
}

#[test]
fn a_leaf_with_a_resolved_size_answers_the_baselines_asked_for() {
  let mut tree = TestTree::default();
  let limits = Limits::NONE.min(Some(80.0), None).max(Some(80.0), None);
  let style = TestStyle {
    aspect_ratio: support::ratio(2.0),
    ..limits.style()
  };
  let leaf = tree.push_measured_leaf(style, |input| {
    wrapping_text(input)
      .with_first_baseline(Some(8.0))
      .with_last_baseline(Some(18.0))
  });
  let size = Size::new(80.0, 40.0);
  let measured = |axis| LayoutInput::measure(Size::NONE, Size::NONE, Size::MAX_CONTENT, axis);
  let committed = LayoutInput::commit(
    Size::NONE,
    Size::NONE,
    Size::MAX_CONTENT,
    Size::new(false, false),
  );
  for axis in [
    RequestedAxis::Horizontal,
    RequestedAxis::Vertical,
    RequestedAxis::Both,
  ] {
    let first = tree.compute_layout(leaf, measured(axis).reading_first_baseline(true));
    let last = tree.compute_layout(leaf, measured(axis).reading_last_baseline(true));
    assert_eq!(
      (
        first.size,
        first.first_baseline,
        last.size,
        last.last_baseline
      ),
      (size, Some(8.0), size, Some(18.0)),
      "{axis:?}"
    );
  }
  let output = tree.compute_layout(leaf, committed);
  assert_eq!(
    (output.size, output.first_baseline, output.last_baseline),
    (size, Some(8.0), Some(18.0))
  );
}

#[test]
fn an_auto_ratio_yields_to_the_ratio_a_picture_has() {
  let limits = Limits::NONE.size(Some(60.0), None);
  for (size, containment, expected) in [
    (
      Size::new(100.0, 50.0),
      Contain::empty(),
      Size::new(60.0, 30.0),
    ),
    (
      Size::new(100.0, 0.0),
      Contain::empty(),
      Size::new(60.0, 60.0),
    ),
    (Size::new(100.0, 50.0), Contain::SIZE, Size::new(60.0, 60.0)),
  ] {
    for (display, direction) in [
      (Display::Flex, flex_direction::T::Row),
      (Display::Flex, flex_direction::T::Column),
      (Display::Grid, flex_direction::T::Row),
      (Display::GridLanes, flex_direction::T::Row),
    ] {
      let mut tree = TestTree::default();
      let style = TestStyle {
        aspect_ratio: auto_ratio(1.0),
        containment,
        ..limits.style()
      };
      let picture = tree.push_picture(style, size);
      let container = TestStyle {
        flex_direction: direction,
        align_items: items(AlignFlags::START),
        ..TestStyle::default()
      };
      let root = match display {
        Display::Flex => tree.push_flex(container, vec![picture]),
        Display::Grid => tree.push_grid(container, vec![picture]),
        _ => tree.push_grid_lanes(container, vec![picture]),
      };
      let available = Size::new(AvailableSpace::Definite(300.0), AvailableSpace::MaxContent);
      let output = perform_layout(&tree, root, Size::new(Some(300.0), None), available);
      assert_eq!(
        (tree.layout(picture).size, output.size.height),
        (expected, expected.height),
        "{size:?} {containment:?} {display:?} {direction:?}"
      );
    }
  }
}

type RatioText = (Limits, bool, [f32; 2], Option<[f32; 2]>);

const RATIO_TEXTS: &[RatioText] = &[
  (
    Limits::NONE.max(Some(50.0), None),
    false,
    [50.0, 40.0],
    Some([50.0, 25.0]),
  ),
  (
    Limits::NONE.max(Some(50.0), Some(30.0)),
    false,
    [50.0, 30.0],
    Some([50.0, 25.0]),
  ),
  (
    Limits::NONE.min(None, Some(0.0)).max(Some(50.0), None),
    false,
    [50.0, 25.0],
    None,
  ),
  (Limits::NONE.max(Some(50.0), None), true, [50.0, 25.0], None),
  (
    Limits::NONE.size(Some(50.0), None),
    false,
    [50.0, 40.0],
    None,
  ),
  (
    Limits::NONE.size(Some(50.0), None).max(None, Some(20.0)),
    false,
    [50.0, 20.0],
    None,
  ),
  (
    Limits::NONE.size(None, Some(20.0)),
    false,
    [40.0, 20.0],
    None,
  ),
  (Limits::NONE.size(None, Some(2.0)), false, [10.0, 2.0], None),
  (Limits::NONE.max(None, Some(4.0)), false, [8.0, 4.0], None),
  (
    Limits::NONE.size(Some(50.0), None).min(None, Some(10.0)),
    false,
    [50.0, 25.0],
    None,
  ),
  (Limits::NONE.size(None, Some(2.0)), true, [4.0, 2.0], None),
];

fn ratio_text_style(limits: Limits, scrolls: bool) -> TestStyle {
  let overflow = if scrolls {
    Overflow::Hidden
  } else {
    Overflow::Visible
  };
  TestStyle {
    aspect_ratio: support::ratio(2.0),
    flex_shrink: nn(0.0),
    overflow: Point::new(overflow, overflow),
    ..limits.style()
  }
}

#[test]
fn a_ratio_text_is_at_least_as_large_as_its_content() {
  let mut wrong = Vec::new();
  for (limits, scrolls, size, in_column) in RATIO_TEXTS.iter().copied() {
    for parent in [
      "root",
      "absolute",
      "row",
      "column",
      "grid",
      "grid-normal",
      "grid-lanes",
    ] {
      let mut tree = TestTree::default();
      let mut style = ratio_text_style(limits, scrolls);
      if parent == "absolute" {
        style.position = PositionProperty::Absolute;
      }
      let leaf = tree.push_measured_leaf(style, wrapping_text);
      let mut container = TestStyle::default();
      if parent != "grid-normal" {
        container.align_items = items(AlignFlags::START);
        container.justify_items = support::justify_items(AlignFlags::START);
      }
      let root = match parent {
        "root" => leaf,
        "grid" | "grid-normal" => tree.push_grid(container, vec![leaf]),
        "grid-lanes" => tree.push_grid_lanes(container, vec![leaf]),
        _ => {
          if parent == "column" {
            container.flex_direction = flex_direction::T::Column;
          }
          tree.push_flex(container, vec![leaf])
        }
      };
      let space = Size::new(AvailableSpace::Definite(300.0), AvailableSpace::MaxContent);
      let output = if parent == "root" {
        tree.compute_root_layout(root, space);
        tree.layout(root).size
      } else {
        perform_layout(&tree, root, Size::new(Some(300.0), None), space).size
      };
      let [width, height] = in_column.filter(|_| parent == "column").unwrap_or(size);
      let expected = Size::new(width, height);
      let found = tree.layout(leaf).size;
      let content = if parent == "absolute" { 0.0 } else { height };
      if (found, output.height) != (expected, content) {
        wrong.push(format!(
          "{parent} {limits:?} scrolls={scrolls}: {found:?} in {output:?}, expected {expected:?}"
        ));
      }
    }
  }
  assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_ratio_text_answers_one_axis_with_the_size_it_commits() {
  for (limits, scrolls, [width, height], _) in RATIO_TEXTS.iter().copied() {
    let mut tree = TestTree::default();
    let leaf = tree.push_measured_leaf(ratio_text_style(limits, scrolls), wrapping_text);
    let measured = |axis| {
      let input = LayoutInput::measure(Size::NONE, Size::NONE, Size::MAX_CONTENT, axis);
      tree.compute_layout(leaf, input).size
    };
    let answered = Size::new(
      measured(RequestedAxis::Horizontal).width,
      measured(RequestedAxis::Vertical).height,
    );
    assert_eq!(
      answered,
      Size::new(width, height),
      "{limits:?} scrolls={scrolls}"
    );
  }
}

#[test]
fn a_grid_fits_a_ratio_text() {
  for (limits, scrolls, [width, height], _) in RATIO_TEXTS.iter().copied() {
    let mut tree = TestTree::default();
    let leaf = tree.push_measured_leaf(ratio_text_style(limits, scrolls), wrapping_text);
    let container = TestStyle {
      align_items: items(AlignFlags::START),
      justify_items: support::justify_items(AlignFlags::START),
      ..TestStyle::default()
    };
    let root = tree.push_grid(container, vec![leaf]);
    let output = perform_layout(&tree, root, Size::NONE, Size::MAX_CONTENT);
    let expected = Size::new(width, height);
    assert_eq!(
      (tree.layout(leaf).size, output.size),
      (expected, expected),
      "{limits:?} scrolls={scrolls}"
    );
  }
}

#[test]
fn a_column_takes_the_margins_of_a_text_off_its_width_once() {
  for alignment in [AlignFlags::START, AlignFlags::CENTER] {
    let mut tree = TestTree::default();
    let style = TestStyle {
      margin: Edges::uniform(support::margin_px(60.0)),
      ..TestStyle::default()
    };
    let text = tree.push_measured_leaf(style, wrapping_text);
    let container = TestStyle {
      flex_direction: flex_direction::T::Column,
      align_items: items(alignment),
      ..TestStyle::default()
    };
    let root = tree.push_flex(container, vec![text]);
    let known = Size::new(Some(300.0), None);
    let available = Size::new(AvailableSpace::Definite(300.0), AvailableSpace::MaxContent);
    let output = perform_layout(&tree, root, known, available);
    assert_eq!(
      (tree.layout(text).size, output.size),
      (Size::new(180.0, 20.0), Size::new(300.0, 140.0)),
      "{alignment:?}"
    );
  }
}

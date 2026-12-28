// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! CSS containment (`css-contain-2`) conformance over the shared mock host:
//! size containment across all four algorithms and the leaf, layout-containment
//! baseline suppression, and `content-visibility` skipped-contents behavior.

use stylo::computed_values::relative_layout_once;
use stylo::values::computed::Display;

use super::support::*;
use crate::layout_engine::compute::LeafMetrics;
use crate::layout_engine::geometry::{Point, Size};
use crate::layout_engine::style::{Contain, ContainerType, Overflow};
use crate::layout_engine::tree::{AvailableSpace, Layout, LayoutOutput};

fn rigid_leaf(tree: &mut TestTree, width: f32, height: f32) -> TestId {
  let style = TestStyle {
    size: Size::new(size_px(width), size_px(height)),
    flex_basis: basis_px(width),
    flex_grow: nn(0.0),
    flex_shrink: nn(0.0),
    ..TestStyle::default()
  };
  tree.push_leaf(style, Size::new(width, height), None)
}

fn size_contained(mut style: TestStyle, width: f32, height: f32) -> TestStyle {
  style.containment = Contain::SIZE;
  style.contain_intrinsic_width = contain_intrinsic_px(width);
  style.contain_intrinsic_height = contain_intrinsic_px(height);
  style
}

fn inline_size_contained(mut style: TestStyle, width: Option<f32>) -> TestStyle {
  style.containment = Contain::INLINE_SIZE;
  if let Some(width) = width {
    style.contain_intrinsic_width = contain_intrinsic_px(width);
  }
  style.contain_intrinsic_height = contain_intrinsic_px(7.0);
  style
}

fn query_container(mut style: TestStyle, container_type: ContainerType) -> TestStyle {
  style.container_type = container_type;
  style
}

fn measure(tree: &TestTree, node: TestId, available: Size<AvailableSpace>) -> LayoutOutput {
  measure_layout(tree, node, Size::NONE, available)
}

#[test]
fn flex_size_containment_substitutes_intrinsic_and_still_lays_out_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(
    &mut tree,
    size_contained(TestStyle::default(), 50.0, 30.0),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 30.0));
  assert_size(tree.layout(child).size, Size::new(200.0, 100.0));
  assert!(output.content_size.width >= 200.0);
}

#[test]
fn flex_min_content_probe_of_a_contained_child_reports_intrinsic() {
  let mut tree = TestTree::default();
  let inner = rigid_leaf(&mut tree, 300.0, 120.0);
  let contained_child = flex_container(
    &mut tree,
    size_contained(TestStyle::default(), 40.0, 24.0),
    &[inner],
  );

  let min = measure(&tree, contained_child, Size::MIN_CONTENT);
  let max = measure(&tree, contained_child, Size::MAX_CONTENT);
  assert_size(min.size, Size::new(40.0, 24.0));
  assert_size(max.size, Size::new(40.0, 24.0));

  let parent = flex_container(&mut tree, TestStyle::default(), &[contained_child]);
  let output = perform_layout(&tree, parent, Size::NONE, Size::MAX_CONTENT);
  assert_close(output.size.width, 40.0);
  assert_size(tree.layout(inner).size, Size::new(300.0, 120.0));
}

#[test]
fn flex_automatic_minimum_uses_the_contained_min_content() {
  fn item(tree: &mut TestTree, contained: bool) -> TestId {
    let inner = rigid_leaf(tree, 300.0, 50.0);
    let mut style = TestStyle {
      flex_basis: basis_px(300.0),
      flex_grow: nn(0.0),
      flex_shrink: nn(1.0),
      ..TestStyle::default()
    };
    if contained {
      style = size_contained(style, 20.0, 20.0);
    }
    flex_container(tree, style, &[inner])
  }

  let mut tree = TestTree::default();
  let uncontained_item = item(&mut tree, false);
  let uncontained_parent = flex_container(&mut tree, TestStyle::default(), &[uncontained_item]);
  definite_layout(&tree, uncontained_parent, 100.0, 200.0);
  assert_close(tree.layout(uncontained_item).size.width, 300.0);

  let mut tree = TestTree::default();
  let contained_item = item(&mut tree, true);
  let contained_parent = flex_container(&mut tree, TestStyle::default(), &[contained_item]);
  definite_layout(&tree, contained_parent, 100.0, 200.0);
  assert_close(tree.layout(contained_item).size.width, 100.0);
}

#[test]
fn grid_size_containment_substitutes_intrinsic_and_still_lays_out_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 60.0, 40.0);
  let container = tree.push_grid(
    size_contained(TestStyle::default(), 50.0, 30.0),
    vec![child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 30.0));
  assert!(tree.layout(child).size.width > 0.0);
  assert!(tree.layout(child).size.height > 0.0);
}

#[test]
fn linear_size_containment_substitutes_intrinsic_and_still_lays_out_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 70.0, 45.0);
  let container = linear_container(
    &mut tree,
    size_contained(TestStyle::default(), 50.0, 30.0),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 30.0));
  assert_size(tree.layout(child).size, Size::new(70.0, 45.0));
}

#[test]
fn relative_size_containment_substitutes_intrinsic_and_still_lays_out_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 80.0, 55.0);
  let container = relative_container(
    &mut tree,
    size_contained(TestStyle::default(), 50.0, 30.0),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 30.0));
  assert_size(tree.layout(child).size, Size::new(80.0, 55.0));
}

#[test]
fn linear_size_containment_resolves_child_edges_against_the_contained_inline_size() {
  fn build(make: fn(&mut TestTree, TestStyle, &[TestId]) -> TestId) -> (TestTree, TestId, TestId) {
    let mut tree = TestTree::default();
    let mut child_style = TestStyle {
      size: Size::new(size_px(20.0), size_px(20.0)),
      flex_basis: basis_px(20.0),
      flex_grow: nn(0.0),
      flex_shrink: nn(0.0),
      ..TestStyle::default()
    };
    child_style.padding.left = npct(0.5);
    let child = tree.push_leaf(child_style, Size::new(20.0, 20.0), None);
    let container = make(
      &mut tree,
      size_contained(TestStyle::default(), 100.0, 40.0),
      &[child],
    );
    (tree, container, child)
  }

  let (linear_tree, linear_container, linear_child) = build(linear_container);
  let linear_output = perform_layout(
    &linear_tree,
    linear_container,
    Size::NONE,
    Size::MAX_CONTENT,
  );
  assert_close(linear_output.size.width, 100.0);
  assert_close(linear_tree.layout(linear_child).padding.left, 50.0);

  let (flex_tree, flex_container_id, flex_child) = build(flex_container);
  let flex_output = perform_layout(&flex_tree, flex_container_id, Size::NONE, Size::MAX_CONTENT);
  assert_close(flex_output.size.width, 100.0);
  assert_close(
    flex_tree.layout(flex_child).padding.left,
    linear_tree.layout(linear_child).padding.left,
  );
}

#[test]
fn relative_two_pass_size_containment_lays_children_against_the_contained_size() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 90.0, 60.0);
  let mut style = size_contained(TestStyle::default(), 50.0, 30.0);
  style.relative_layout_once = relative_layout_once::T::False;
  let container = relative_container(&mut tree, style, &[child]);

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(50.0, 30.0));
  assert_size(tree.layout(child).size, Size::new(90.0, 60.0));
}

#[test]
fn relative_one_pass_size_containment_substitutes_intrinsic() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 90.0, 60.0);
  let mut style = size_contained(TestStyle::default(), 50.0, 30.0);
  style.relative_layout_once = relative_layout_once::T::True;
  let container = relative_container(&mut tree, style, &[child]);

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(50.0, 30.0));
  assert_size(tree.layout(child).size, Size::new(90.0, 60.0));
}

#[test]
fn leaf_size_containment_skips_the_measurer() {
  let mut tree = TestTree::default();
  let leaf = tree.push_measured_leaf(size_contained(TestStyle::default(), 50.0, 30.0), |_input| {
    LeafMetrics::new(Size::new(999.0, 999.0))
  });

  let output = perform_layout(&tree, leaf, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 30.0));
  assert_eq!(output.first_baseline, None);
  assert_eq!(tree.leaf_measure_calls.get(), 0);
}

#[test]
fn leaf_without_containment_still_calls_its_measurer() {
  let mut tree = TestTree::default();
  let leaf = tree.push_measured_leaf(TestStyle::default(), |_input| {
    LeafMetrics::new(Size::new(999.0, 999.0))
  });

  let output = perform_layout(&tree, leaf, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(999.0, 999.0));
  assert_eq!(tree.leaf_measure_calls.get(), 1);
}

fn baseline_child(tree: &mut TestTree) -> TestId {
  let style = TestStyle {
    size: Size::new(size_px(40.0), size_px(20.0)),
    flex_basis: basis_px(40.0),
    flex_grow: nn(0.0),
    flex_shrink: nn(0.0),
    ..TestStyle::default()
  };
  tree.push_leaf(style, Size::new(40.0, 20.0), Some(12.0))
}

fn layout_contained(style: TestStyle) -> TestStyle {
  TestStyle {
    containment: Contain::LAYOUT,
    ..style
  }
}

#[test]
fn flex_layout_containment_suppresses_the_exported_baseline() {
  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = flex_container(&mut tree, TestStyle::default(), &[child]);
  let normal = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert!(normal.first_baseline.is_some());

  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = flex_container(&mut tree, layout_contained(TestStyle::default()), &[child]);
  let committed = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(committed.first_baseline, None);
  let measured = measure(&tree, container, Size::MAX_CONTENT);
  assert_eq!(measured.first_baseline, None);
}

#[test]
fn grid_layout_containment_suppresses_the_exported_baseline() {
  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = tree.push_grid(TestStyle::default(), vec![child]);
  let normal = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert!(normal.first_baseline.is_some());

  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = tree.push_grid(layout_contained(TestStyle::default()), vec![child]);
  let committed = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(committed.first_baseline, None);
}

#[test]
fn linear_layout_containment_suppresses_the_exported_baseline() {
  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = linear_container(&mut tree, TestStyle::default(), &[child]);
  let normal = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert!(normal.first_baseline.is_some());

  let mut tree = TestTree::default();
  let child = baseline_child(&mut tree);
  let container = linear_container(&mut tree, layout_contained(TestStyle::default()), &[child]);
  let committed = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(committed.first_baseline, None);
  let measured = measure(&tree, container, Size::MAX_CONTENT);
  assert_eq!(measured.first_baseline, None);
}

fn two_baseline_child(tree: &mut TestTree) -> TestId {
  let style = TestStyle {
    size: Size::new(size_px(40.0), size_px(20.0)),
    flex_basis: basis_px(40.0),
    flex_grow: nn(0.0),
    flex_shrink: nn(0.0),
    ..TestStyle::default()
  };
  tree.push_baseline_leaf(style, Size::new(40.0, 20.0), Some(6.0), Some(16.0))
}

#[test]
fn layout_containment_suppresses_the_exported_last_baseline() {
  let mut tree = TestTree::default();
  let child = two_baseline_child(&mut tree);
  let container = tree.push_grid(TestStyle::default(), vec![child]);
  let normal = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(normal.last_baseline, Some(16.0));

  let mut tree = TestTree::default();
  let child = two_baseline_child(&mut tree);
  let container = tree.push_grid(layout_contained(TestStyle::default()), vec![child]);
  let committed = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(committed.last_baseline, None);
  let measured = measure(&tree, container, Size::MAX_CONTENT);
  assert_eq!(measured.last_baseline, None);

  let mut tree = TestTree::default();
  let child = two_baseline_child(&mut tree);
  let container = flex_container(&mut tree, layout_contained(TestStyle::default()), &[child]);
  assert_eq!(
    perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT).last_baseline,
    None
  );
}

#[test]
fn lynx_layouts_export_no_last_baseline() {
  let mut tree = TestTree::default();
  let child = two_baseline_child(&mut tree);
  let container = linear_container(&mut tree, TestStyle::default(), &[child]);
  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(output.first_baseline, Some(6.0));
  assert_eq!(output.last_baseline, None);

  let mut tree = TestTree::default();
  let child = two_baseline_child(&mut tree);
  let container = relative_container(&mut tree, TestStyle::default(), &[child]);
  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(output.last_baseline, None);
}

#[test]
fn scroll_container_child_contributes_only_its_border_box() {
  let mut tree = TestTree::default();
  let inner = rigid_leaf(&mut tree, 200.0, 100.0);
  let scroll = flex_container(
    &mut tree,
    TestStyle {
      size: Size::new(size_px(50.0), size_px(30.0)),
      overflow: Point::new(Overflow::Hidden, Overflow::Hidden),
      ..TestStyle::default()
    },
    &[inner],
  );
  let parent = flex_container(&mut tree, TestStyle::default(), &[scroll]);

  let output = perform_layout(&tree, parent, Size::NONE, Size::MAX_CONTENT);

  assert!(tree.layout(scroll).content_size.width >= 200.0);
  assert!(tree.layout(scroll).content_size.height >= 100.0);
  assert_size(output.content_size, Size::new(50.0, 30.0));
}

#[test]
fn layout_contained_visible_box_excludes_descendant_overflow() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(
    &mut tree,
    layout_contained(TestStyle {
      size: Size::new(size_px(50.0), size_px(30.0)),
      ..TestStyle::default()
    }),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(tree.layout(child).size, Size::new(200.0, 100.0));
  assert_size(output.content_size, Size::new(50.0, 30.0));
}

#[test]
fn layout_contained_scroll_container_keeps_its_interior_scroll_range() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let mut style = layout_contained(TestStyle {
    size: Size::new(size_px(50.0), size_px(30.0)),
    ..TestStyle::default()
  });
  style.overflow = Point::new(Overflow::Hidden, Overflow::Hidden);
  let container = flex_container(&mut tree, style, &[child]);

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(tree.layout(child).size, Size::new(200.0, 100.0));
  assert!(output.content_size.width >= 200.0);
  assert!(output.content_size.height >= 100.0);
}

fn skipped_style(width: f32, height: f32) -> TestStyle {
  TestStyle {
    skips_contents: true,
    containment: Contain::STRICT,
    contain_intrinsic_width: contain_intrinsic_px(width),
    contain_intrinsic_height: contain_intrinsic_auto_px(height),
    ..TestStyle::default()
  }
}

#[test]
fn skipped_contents_size_from_intrinsic_and_hidden_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(&mut tree, skipped_style(60.0, 40.0), &[child]);

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(60.0, 40.0));
  assert_eq!(output.first_baseline, None);
  assert_size(output.content_size, Size::new(60.0, 40.0));
  assert_eq!(tree.layout(child).size, Size::ZERO);
}

#[test]
fn skipped_contents_measure_probe_does_not_hide_children() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(&mut tree, skipped_style(60.0, 40.0), &[child]);
  let mut stale = tree.layout(child);
  stale.size = Size::new(7.0, 7.0);
  tree.set_layout_for_testing(child, stale);

  let output = measure(&tree, container, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(60.0, 40.0));
  assert_size(tree.layout(child).size, Size::new(7.0, 7.0));
}

#[test]
fn normal_to_skipped_transition_cleans_stale_child_layout() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 30.0, 20.0);
  let container = flex_container(&mut tree, TestStyle::default(), &[child]);

  perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(tree.layout(child).size, Size::new(30.0, 20.0));

  tree.source_node_mut(container).style = skipped_style(40.0, 24.0);
  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(40.0, 24.0));
  assert_eq!(tree.layout(child).size, Size::ZERO);
}

#[test]
fn skipped_to_normal_transition_lays_children_out_again() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 30.0, 20.0);
  let container = flex_container(&mut tree, skipped_style(40.0, 24.0), &[child]);

  perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_eq!(tree.layout(child).size, Size::ZERO);

  tree.source_node_mut(container).style = TestStyle::default();
  perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(tree.layout(child).size, Size::new(30.0, 20.0));
}

#[test]
fn a_skipped_box_serves_its_size_from_the_cache() {
  let mut tree = TestTree::default();
  let container = flex_container(&mut tree, skipped_style(40.0, 24.0), &[]);
  tree.enable_cache();

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(40.0, 24.0));

  tree.source_node_mut(container).style = skipped_style(90.0, 50.0);
  let cached = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(cached.size, Size::new(40.0, 24.0));

  tree.clear_layout_cache(container);
  let recomputed = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(recomputed.size, Size::new(90.0, 50.0));
}

#[test]
fn a_cache_served_skipped_box_still_hides_a_child_added_under_it() {
  let mut tree = TestTree::default();
  let container = flex_container(&mut tree, skipped_style(40.0, 24.0), &[]);
  let late = rigid_leaf(&mut tree, 30.0, 20.0);
  tree.enable_cache();

  perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  let mut live = Layout::with_order(0);
  live.size = Size::new(30.0, 20.0);
  tree.set_layout_for_testing(late, live);
  tree.source_node_mut(container).children.push(late);

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(40.0, 24.0));
  assert_eq!(
    tree.layout(late).size,
    Size::ZERO,
    "the hide sweep runs outside the cache the size came back from",
  );
}

#[test]
fn a_box_moved_under_an_already_hidden_box_loses_its_geometry() {
  let mut tree = TestTree::default();
  tree.enable_cache();
  let first = rigid_leaf(&mut tree, 30.0, 20.0);
  let moved = rigid_leaf(&mut tree, 50.0, 20.0);
  let hidden = tree.push_flex(
    TestStyle {
      display: Display::None,
      ..TestStyle::default()
    },
    vec![],
  );
  let root = flex_container(&mut tree, TestStyle::default(), &[first, moved, hidden]);
  definite_layout(&tree, root, 200.0, 50.0);
  assert_eq!(tree.layout(moved).location, Point::new(30.0, 0.0));
  assert_size(tree.layout(moved).size, Size::new(50.0, 20.0));

  tree.source_node_mut(root).children = vec![first, hidden];
  tree.source_node_mut(hidden).children = vec![moved];
  for node in [moved, hidden, root] {
    tree.clear_layout_cache(node);
  }
  definite_layout(&tree, root, 200.0, 50.0);

  assert_eq!(tree.layout(moved), Layout::with_order(0));
}

#[test]
fn flex_inline_size_containment_substitutes_only_the_width() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(
    &mut tree,
    inline_size_contained(TestStyle::default(), Some(50.0)),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 100.0));
  assert_size(tree.layout(child).size, Size::new(200.0, 100.0));
}

#[test]
fn flex_inline_size_containment_without_an_intrinsic_width_is_zero_wide() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 200.0, 100.0);
  let container = flex_container(
    &mut tree,
    TestStyle {
      containment: Contain::INLINE_SIZE,
      ..TestStyle::default()
    },
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(0.0, 100.0));
  assert_size(tree.layout(child).size, Size::new(200.0, 100.0));
}

#[test]
fn a_size_query_container_is_contained_by_its_container_type_alone() {
  fn build(style: TestStyle) -> (TestTree, TestId) {
    let mut tree = TestTree::default();
    let child = rigid_leaf(&mut tree, 200.0, 100.0);
    let container = flex_container(&mut tree, style, &[child]);
    (tree, container)
  }

  let intrinsic = TestStyle {
    contain_intrinsic_width: contain_intrinsic_px(50.0),
    contain_intrinsic_height: contain_intrinsic_px(30.0),
    ..TestStyle::default()
  };

  let (tree, container) = build(query_container(
    intrinsic.clone(),
    ContainerType::INLINE_SIZE,
  ));
  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(50.0, 100.0));

  let (tree, container) = build(query_container(intrinsic.clone(), ContainerType::SIZE));
  let by_container_type = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  let (tree, container) = build(size_contained(TestStyle::default(), 50.0, 30.0));
  let by_contain = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(by_container_type.size, Size::new(50.0, 30.0));
  assert_size(by_container_type.size, by_contain.size);

  let (tree, container) = build(query_container(intrinsic, ContainerType::NORMAL));
  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);
  assert_size(output.size, Size::new(200.0, 100.0));
}

#[test]
fn linear_inline_size_containment_substitutes_only_the_width() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 70.0, 45.0);
  let container = linear_container(
    &mut tree,
    inline_size_contained(TestStyle::default(), Some(50.0)),
    &[child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 45.0));
  assert_size(tree.layout(child).size, Size::new(70.0, 45.0));
}

#[test]
fn grid_inline_size_containment_substitutes_only_the_width() {
  let mut tree = TestTree::default();
  let child = rigid_leaf(&mut tree, 60.0, 40.0);
  let container = tree.push_grid(
    inline_size_contained(TestStyle::default(), Some(50.0)),
    vec![child],
  );

  let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 40.0));
}

#[test]
fn relative_inline_size_containment_substitutes_only_the_width() {
  for once in [
    relative_layout_once::T::True,
    relative_layout_once::T::False,
  ] {
    let mut tree = TestTree::default();
    let child = rigid_leaf(&mut tree, 80.0, 55.0);
    let mut style = inline_size_contained(TestStyle::default(), Some(50.0));
    style.relative_layout_once = once;
    let container = relative_container(&mut tree, style, &[child]);

    let output = perform_layout(&tree, container, Size::NONE, Size::MAX_CONTENT);

    assert_size(output.size, Size::new(50.0, 55.0));
    assert_size(tree.layout(child).size, Size::new(80.0, 55.0));
  }
}

#[test]
fn leaf_inline_size_containment_measures_the_contents_into_the_contained_width() {
  let mut tree = TestTree::default();
  let leaf = tree.push_measured_leaf(
    inline_size_contained(TestStyle::default(), Some(50.0)),
    |input| {
      LeafMetrics::new(Size::new(
        999.0,
        input.known_dimensions.width.unwrap() * 2.0,
      ))
    },
  );

  let output = perform_layout(&tree, leaf, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(50.0, 100.0));
  assert_eq!(tree.leaf_measure_calls.get(), 1);
}

#[test]
fn leaf_block_size_containment_substitutes_the_height_and_drops_the_baseline() {
  let mut tree = TestTree::default();
  let style = TestStyle {
    containment: Contain::BLOCK_SIZE,
    contain_intrinsic_height: contain_intrinsic_px(30.0),
    ..TestStyle::default()
  };
  let leaf = tree.push_measured_leaf(style, |_input| {
    LeafMetrics::new(Size::new(120.0, 999.0)).with_first_baseline(Some(12.0))
  });

  let output = perform_layout(&tree, leaf, Size::NONE, Size::MAX_CONTENT);

  assert_size(output.size, Size::new(120.0, 30.0));
  assert_eq!(output.first_baseline, None);
  assert_eq!(tree.leaf_measure_calls.get(), 1);
}

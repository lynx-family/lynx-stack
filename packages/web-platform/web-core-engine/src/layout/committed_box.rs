// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The **last committed content box**: the content box each element had at
//! the end of the last layout that committed it, and the two CSS features
//! that read it back.
//!
//! The last remembered size (css-sizing-4 §5.2.1) and the size query
//! container (css-contain-3 §2.1) ask layout the same question, so both are
//! answered from one table. [`CommittedBox`] has two fields because they keep
//! different things: the remembered half freezes while a box is
//! size-contained and is removed when the `auto` keyword goes away, while the
//! container half is whatever the last commit produced.
//!
//! The table lives on [`TreeArenas`](crate::tree::TreeArenas) because both
//! readers reach it through `&Node` (a Stylo `TElement` and a [`StyleView`]),
//! and neither can reach `LayoutSlot` or `NodeLayoutState`.
//!
//! The record is made in the commit's own layout run, one step earlier than a
//! browser, which observes after the layout that produced the size: here the
//! commit that laid a box out is the one that remembers it.
//!
//! A `container-type: size` box gets `contain: size` in both axes, so its
//! content box depends only on its own style and layout input.
//! [`container_estimate`] predicts it at the entry of the committing run, so
//! a changed size is published and the subtree is laid out once at the size
//! it will keep, instead of laying the whole document out at a container size
//! about to change. The post-layout loop in `Document::layout` still handles
//! what the estimate cannot predict (`inline-size` containers, whose block
//! axis comes from contents, and Lynx text elements, which implement no size
//! containment); that is why a wrong prediction is a `debug_assert` and not a
//! correctness question.
//!
//! Records are staged in `pending` and published once per pass by
//! [`CommittedBoxTable::apply`], which has the exclusive `&mut TreeArenas`.
//! The container half is read during the style traversal, where nothing writes
//! it, so the published half is a plain `Vec`. Deferring the remembered half too is sound because
//! no read in a pass can observe a record made earlier in that pass:
//! [`axis_value`] looks up only boxes that skip their contents, which are
//! size-contained and so take [`record`]'s frozen branch, and containment and
//! skipping do not change during a pass.
//!
//! csswg-drafts#8407: an element with `content-visibility: auto` behaves as
//! if its `contain-intrinsic-*` values carried `auto`. The patched stylo applies that
//! in `StyleAdjuster::adjust_for_contain_intrinsic_size`, which is
//! `#[cfg(feature = "gecko")]` and never runs in this build, so this module
//! folds it in on the way into layout.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::layout_engine::compute::{compute_skipped_contents_size, used_border, used_padding};
use crate::layout_engine::geometry::Size;
use crate::layout_engine::style::{
  Contain, ContainIntrinsicSize, ContainerType, ContentVisibility, CoreStyle,
};
use crate::layout_engine::tree::{LayoutInput, LayoutOutput};
use rustc_hash::FxHashMap;
use stylo::properties::ComputedValues;
use stylo::values::computed::Length;
use stylo::values::generics::NonNegative;

use super::style::{StyleView, skips_contents};
use crate::tree::document::{NodeId, NodeSlot, TreeArenas};
use crate::tree::node::Node;

pub(crate) const CONTAINER_PASSES: u32 = 4;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct ContentBox {
  pub(crate) width: Option<f32>,
  pub(crate) height: Option<f32>,
}

impl ContentBox {
  #[inline]
  pub(crate) const fn is_empty(self) -> bool {
    self.width.is_none() && self.height.is_none()
  }
}

pub(crate) type RememberedSize = ContentBox;

pub(crate) type ContainerSize = ContentBox;

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct CommittedBox {
  pub(crate) remembered: RememberedSize,
  pub(crate) container: ContainerSize,
}

impl CommittedBox {
  #[inline]
  pub(crate) const fn is_empty(self) -> bool {
    self.remembered.is_empty() && self.container.is_empty()
  }
}

#[derive(Debug, Default)]
pub(crate) struct CommittedBoxTable {
  entries: FxHashMap<usize, CommittedBox>,
  pending: RefCell<Vec<(NodeId, CommittedBox)>>,
  uses_container_units: AtomicBool,
}

impl CommittedBoxTable {
  #[inline]
  pub(crate) fn get(&self, key: usize) -> CommittedBox {
    self.entries.get(&key).copied().unwrap_or_default()
  }

  pub(crate) fn note(&self, id: NodeId, committed: CommittedBox) {
    if committed.is_empty() && self.get(id.arena_key()).is_empty() {
      return;
    }
    self.pending.borrow_mut().push((id, committed));
  }

  pub(crate) fn apply(&mut self, resized: &mut Vec<NodeId>) {
    let mut pending = std::mem::take(self.pending.get_mut());
    for (id, committed) in pending.drain(..) {
      let key = id.arena_key();
      if committed.is_empty() {
        if self
          .entries
          .remove(&key)
          .is_some_and(|old| !old.container.is_empty())
        {
          resized.push(id);
        }
        continue;
      }
      let entry = self.entries.entry(key).or_default();
      if entry.container != committed.container {
        entry.container = committed.container;
        resized.push(id);
      }
      entry.remembered = committed.remembered;
    }
    *self.pending.get_mut() = pending;
  }

  pub(crate) fn reset(&mut self, key: usize) {
    if !self.entries.is_empty() {
      self.entries.remove(&key);
    }
  }

  #[inline]
  pub(crate) fn units_flag(&self) -> &AtomicBool {
    &self.uses_container_units
  }

  #[inline]
  pub(crate) fn uses_container_units(&self) -> bool {
    self.uses_container_units.load(Ordering::Relaxed)
  }
}

fn effective(
  value: ContainIntrinsicSize,
  content_visibility: ContentVisibility,
) -> ContainIntrinsicSize {
  if content_visibility == ContentVisibility::Auto {
    value.add_auto_if_needed().unwrap_or(value)
  } else {
    value
  }
}

const fn has_auto(value: &ContainIntrinsicSize) -> bool {
  matches!(
    value,
    ContainIntrinsicSize::AutoNone | ContainIntrinsicSize::AutoLength(..)
  )
}

const fn has_effective_auto(
  value: &ContainIntrinsicSize,
  content_visibility: ContentVisibility,
) -> bool {
  matches!(content_visibility, ContentVisibility::Auto) || has_auto(value)
}

fn axis_value(
  node: &Node,
  style: &ComputedValues,
  computed: ContainIntrinsicSize,
  axis: impl FnOnce(RememberedSize) -> Option<f32>,
) -> ContainIntrinsicSize {
  let value = effective(computed, *style.get_content_visibility());
  if !has_auto(&value) || !skips_contents(node, style) {
    return value;
  }
  match axis(node.arenas().committed_box(node.id()).remembered) {
    Some(px) => ContainIntrinsicSize::Length(NonNegative(Length::new(px))),
    None => value,
  }
}

pub(crate) fn contain_intrinsic_width(node: &Node, style: &ComputedValues) -> ContainIntrinsicSize {
  axis_value(
    node,
    style,
    style.slow_clone_contain_intrinsic_width(),
    |size| size.width,
  )
}

pub(crate) fn contain_intrinsic_height(
  node: &Node,
  style: &ComputedValues,
) -> ContainIntrinsicSize {
  axis_value(
    node,
    style,
    style.slow_clone_contain_intrinsic_height(),
    |size| size.height,
  )
}

pub(crate) fn record(
  tree: &TreeArenas,
  node: NodeSlot,
  view: &StyleView<'_>,
  input: LayoutInput,
  size: Size<f32>,
) {
  let id = tree.at(node).id();
  let style = view.values();
  let container_type = view.container_type();
  let is_container = container_type.is_size_container_type();
  let content_visibility = *style.get_content_visibility();
  let position = style.get_position();
  let auto = Size::new(
    has_effective_auto(&position.contain_intrinsic_width, content_visibility),
    has_effective_auto(&position.contain_intrinsic_height, content_visibility),
  );

  if !is_container && !auto.width && !auto.height {
    tree.note_committed_box(id, CommittedBox::default());
    return;
  }

  let containment = view.containment();
  let contained = Size::new(
    containment.contains(Contain::INLINE_SIZE),
    containment.contains(Contain::BLOCK_SIZE),
  );
  let published = tree.committed_box(id);
  if contained.width && contained.height && !is_container && published.container.is_empty() {
    return;
  }

  let inner = content_box(view, input, size);
  debug_assert_estimate_agrees(view, input, is_container, inner);

  let axis = |auto: bool, contained: bool, published: Option<f32>, inner: f32| {
    if !auto {
      return None;
    }
    if contained { published } else { Some(inner) }
  };
  let remembered = if !auto.width && !auto.height {
    RememberedSize::default()
  } else if contained.width && contained.height {
    published.remembered
  } else {
    RememberedSize {
      width: axis(
        auto.width,
        contained.width,
        published.remembered.width,
        inner.width,
      ),
      height: axis(
        auto.height,
        contained.height,
        published.remembered.height,
        inner.height,
      ),
    }
  };
  tree.note_committed_box(
    id,
    CommittedBox {
      remembered,
      container: if is_container {
        container_size(container_type, inner)
      } else {
        ContainerSize::default()
      },
    },
  );
}

fn content_box(view: &StyleView<'_>, input: LayoutInput, size: Size<f32>) -> Size<f32> {
  let padding = used_padding(view, input.parent_size.width);
  let border = used_border(view);
  Size::new(
    (size.width - padding.horizontal_sum() - border.horizontal_sum()).max(0.0),
    (size.height - padding.vertical_sum() - border.vertical_sum()).max(0.0),
  )
}

fn container_size(container_type: ContainerType, inner: Size<f32>) -> ContainerSize {
  ContainerSize {
    width: Some(inner.width),
    height: container_type
      .intersects(ContainerType::SIZE)
      .then_some(inner.height),
  }
}

pub(crate) struct ContainerEstimate {
  pub(crate) output: LayoutOutput,
  pub(crate) container: ContainerSize,
}

pub(crate) fn container_estimate(
  view: &StyleView<'_>,
  input: LayoutInput,
) -> Option<ContainerEstimate> {
  let container_type = view.container_type();
  if !container_type.intersects(ContainerType::SIZE) || !view.containment().contains(Contain::SIZE)
  {
    return None;
  }
  let output = compute_skipped_contents_size(view, input);
  Some(ContainerEstimate {
    container: container_size(container_type, content_box(view, input, output.size)),
    output,
  })
}

pub(crate) fn note_container_estimate(tree: &TreeArenas, id: NodeId, container: ContainerSize) {
  tree.note_committed_box(
    id,
    CommittedBox {
      remembered: tree.committed_box(id).remembered,
      container,
    },
  );
}

fn debug_assert_estimate_agrees(
  view: &StyleView<'_>,
  input: LayoutInput,
  is_container: bool,
  inner: Size<f32>,
) {
  if !cfg!(debug_assertions)
    || !is_container
    || crate::layout::paragraph::establishes_paragraph(view.display_mode())
  {
    return;
  }
  let Some(estimate) = container_estimate(view, input) else {
    return;
  };
  let recorded = container_size(view.container_type(), inner);
  let agrees = |estimated: Option<f32>, recorded: Option<f32>| match (estimated, recorded) {
    (Some(estimated), Some(recorded)) => (estimated - recorded).abs() < 1e-3,
    (left, right) => left == right,
  };
  debug_assert!(
    agrees(estimate.container.width, recorded.width)
      && agrees(estimate.container.height, recorded.height),
    "a size query container came out at {recorded:?}, not at the {:?} its own style and \
         layout input predicted before its contents were read",
    estimate.container,
  );
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use stylo::values::computed::Length;
  use stylo::values::generics::NonNegative;

  use super::{
    CommittedBox, CommittedBoxTable, ContainIntrinsicSize, ContainerSize, ContentVisibility,
    RememberedSize, effective, has_auto, has_effective_auto,
  };
  use crate::tree::document::NodeId;

  fn id(key: u64) -> NodeId {
    NodeId::from_bits(key).expect("a bare key is a well-shaped handle")
  }

  fn length(value: f32) -> ContainIntrinsicSize {
    ContainIntrinsicSize::Length(NonNegative(Length::new(value)))
  }

  fn auto_length(value: f32) -> ContainIntrinsicSize {
    ContainIntrinsicSize::AutoLength(NonNegative(Length::new(value)))
  }

  fn container(width: f32, height: Option<f32>) -> CommittedBox {
    CommittedBox {
      remembered: RememberedSize::default(),
      container: ContainerSize {
        width: Some(width),
        height,
      },
    }
  }

  fn remembered(width: Option<f32>, height: Option<f32>) -> CommittedBox {
    CommittedBox {
      remembered: RememberedSize { width, height },
      container: ContainerSize::default(),
    }
  }

  fn publish(table: &mut CommittedBoxTable) -> Vec<NodeId> {
    let mut resized = Vec::new();
    table.apply(&mut resized);
    resized
  }

  #[test]
  fn a_page_that_uses_neither_feature_never_touches_the_table() {
    let mut table = CommittedBoxTable::default();
    for key in 1..8 {
      table.note(id(key), CommittedBox::default());
    }
    assert_eq!(publish(&mut table), []);
    assert!(table.get(4).is_empty());
    assert!(!table.uses_container_units());
  }

  #[test]
  fn a_container_size_is_published_once_and_reports_every_move() {
    let mut table = CommittedBoxTable::default();
    let id = id(3);

    table.note(id, container(200.0, Some(100.0)));
    assert_eq!(publish(&mut table), vec![id]);
    assert_eq!(table.get(3), container(200.0, Some(100.0)));

    table.note(id, container(200.0, Some(100.0)));
    assert_eq!(publish(&mut table), []);

    table.note(id, container(50.0, Some(100.0)));
    table.note(id, container(200.0, Some(100.0)));
    assert_eq!(publish(&mut table), vec![id, id]);
    assert_eq!(table.get(3), container(200.0, Some(100.0)));

    table.note(id, CommittedBox::default());
    assert_eq!(publish(&mut table), vec![id]);
    assert!(table.get(3).is_empty());

    table.note(id, container(10.0, None));
    publish(&mut table);
    table.reset(3);
    assert!(table.get(3).is_empty());
    table.reset(99);
  }

  #[test]
  fn an_element_no_run_has_recorded_remembers_nothing() {
    let mut table = CommittedBoxTable::default();
    assert_eq!(table.get(9), CommittedBox::default());
    assert!(table.get(9).is_empty());

    table.note(id(9), CommittedBox::default());
    assert_eq!(publish(&mut table), []);
    assert_eq!(table.get(9), CommittedBox::default());
  }

  #[test]
  fn remembering_is_per_axis_and_removal_is_recording_an_empty_one() {
    let mut table = CommittedBoxTable::default();
    table.note(id(2), remembered(None, Some(40.0)));
    assert_eq!(
      publish(&mut table),
      Vec::new(),
      "a remembered size moving is no container resize",
    );
    assert_eq!(table.get(2).remembered.height, Some(40.0));
    assert_eq!(
      table.get(2).remembered.width,
      None,
      "an axis without auto keeps none"
    );
    assert_eq!(
      table.get(1),
      CommittedBox::default(),
      "and its neighbours are untouched"
    );

    table.note(id(2), remembered(Some(10.0), Some(50.0)));
    publish(&mut table);
    assert_eq!(table.get(2).remembered.width, Some(10.0));

    table.note(id(2), CommittedBox::default());
    publish(&mut table);
    assert!(table.get(2).is_empty(), "losing `auto` removes it");

    table.note(id(2), remembered(Some(3.0), None));
    publish(&mut table);
    table.reset(2);
    assert!(table.get(2).is_empty(), "and a freed slot starts clean");
    table.reset(77);
  }

  #[test]
  fn a_record_is_staged_until_apply_and_then_carries_both_halves() {
    let mut table = CommittedBoxTable::default();
    let id = id(5);
    let both = CommittedBox {
      remembered: RememberedSize {
        width: Some(30.0),
        height: Some(40.0),
      },
      container: ContainerSize {
        width: Some(30.0),
        height: None,
      },
    };

    table.note(id, both);
    assert_eq!(
      table.get(5),
      CommittedBox::default(),
      "a staged record is invisible to both readers until it is published",
    );
    assert_eq!(publish(&mut table), vec![id]);
    assert_eq!(table.get(5), both);

    let remembered_only = CommittedBox {
      remembered: both.remembered,
      container: ContainerSize::default(),
    };
    table.note(id, remembered_only);
    assert_eq!(
      publish(&mut table),
      vec![id],
      "and dropping the container half is a move",
    );
    assert_eq!(table.get(5), remembered_only);
  }

  #[test]
  fn content_visibility_auto_adds_the_auto_keyword() {
    assert_eq!(
      effective(length(10.0), ContentVisibility::Auto),
      auto_length(10.0),
      "csswg-drafts#8407",
    );
    assert_eq!(
      effective(ContainIntrinsicSize::None, ContentVisibility::Auto),
      ContainIntrinsicSize::AutoNone,
    );
    assert_eq!(
      effective(auto_length(10.0), ContentVisibility::Auto),
      auto_length(10.0),
      "already auto, unchanged",
    );
    for content_visibility in [ContentVisibility::Visible, ContentVisibility::Hidden] {
      assert_eq!(
        effective(length(10.0), content_visibility),
        length(10.0),
        "#8407 is about `auto` alone",
      );
    }

    assert!(has_auto(&auto_length(1.0)));
    assert!(has_auto(&ContainIntrinsicSize::AutoNone));
    assert!(!has_auto(&length(1.0)));
    assert!(!has_auto(&ContainIntrinsicSize::None));
  }

  #[test]
  fn the_recording_side_asks_the_same_question_without_building_the_value() {
    for value in [
      ContainIntrinsicSize::None,
      ContainIntrinsicSize::AutoNone,
      length(10.0),
      auto_length(10.0),
    ] {
      for content_visibility in [
        ContentVisibility::Visible,
        ContentVisibility::Auto,
        ContentVisibility::Hidden,
      ] {
        assert_eq!(
          has_effective_auto(&value, content_visibility),
          has_auto(&effective(value.clone(), content_visibility)),
          "{value:?} under {content_visibility:?}",
        );
      }
    }
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! css-scroll-snap-1: the snap positions of a scroll container, computed from
//! live layout, and the area each of them belongs to.
//!
//! A component reads the positions to name the item it shows and to scroll to
//! another. Which position a scroll ends on is a function over the numbers
//! alone ([`super::snap_table`]), so the areas are kept beside the table that
//! goes to the page, one for each point.
//!
//! After a layout a container stays on the area it was snapped to (§4.1.3).
//! `snapped_area` names that area from the positions before the layout and
//! `position_of` finds it among those after, so nothing is recorded between.
//!
//! `scroll-padding: auto` is `0`, since this engine has no UA-chosen inset.
//!
//! Not implemented: §7's preference for the same element on both axes, since
//! the axes are chosen independently, and §6.2.1's preference for a focused
//! or targeted box.
//!
//! The walk for snap areas does not enter a nested scroll container, so an
//! out-of-flow box escaping from inside a nested scroller to this container
//! is not found, an approximation. Transforms are ignored, as for
//! every measurement in this crate.

use euclid::default::{Point2D, Rect, Size2D, Vector2D};
use stylo::properties::ComputedValues;
use stylo::values::computed::{
  Length, NonNegativeLengthPercentageOrAuto, ScrollSnapAxis, ScrollSnapStop, ScrollSnapStrictness,
};
use stylo::values::specified::box_::ScrollSnapAlignKeyword;

use super::area::wrap_axis;
use super::is_scroll_container;
use super::snap_table::{SnapPoint, SnapTable};
use crate::layout::{DisplayMode, StyleView, box_parent};
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SnapArea {
  node: NodeId,
  order: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct SnapAxis<'a> {
  pub points: &'a [SnapPoint],
  pub period: Option<f32>,
  areas: &'a [SnapArea],
}

impl SnapAxis<'_> {
  #[must_use]
  pub fn area(&self, point: usize) -> NodeId {
    self.areas[point].node
  }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SnapAxisPositions {
  pub(crate) table: SnapTable,
  areas: Vec<SnapArea>,
}

impl SnapAxisPositions {
  fn axis(&self) -> SnapAxis<'_> {
    SnapAxis {
      points: &self.table.points,
      period: self.table.period,
      areas: &self.areas,
    }
  }

  #[must_use]
  pub(super) fn snapped_area(&self, offset: f32) -> Option<NodeId> {
    self
      .table
      .copies_around(offset)
      .filter(|(_, point)| point.holds(offset))
      .map(|(index, _)| self.areas[index])
      .min_by_key(|area| area.order)
      .map(|area| area.node)
  }

  #[must_use]
  pub(super) fn position_of(&self, area: NodeId, offset: f32) -> Option<f32> {
    self
      .table
      .copies_around(offset)
      .filter(|(index, _)| self.areas[*index].node == area)
      .map(|(_, point)| point)
      .min_by(|a, b| a.distance(offset).total_cmp(&b.distance(offset)))
      .map(|point| point.nearest(offset))
  }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SnapPositions {
  pub(crate) x: Option<SnapAxisPositions>,
  pub(crate) y: Option<SnapAxisPositions>,
}

impl SnapPositions {
  #[must_use]
  pub fn x(&self) -> Option<SnapAxis<'_>> {
    self.x.as_ref().map(SnapAxisPositions::axis)
  }

  #[must_use]
  pub fn y(&self) -> Option<SnapAxis<'_>> {
    self.y.as_ref().map(SnapAxisPositions::axis)
  }
}

fn snap_range(
  align: ScrollSnapAlignKeyword,
  area: (f32, f32),
  snapport: (f32, f32),
  max: f32,
  period: Option<f32>,
) -> (f32, f32) {
  let clamp = |offset: f32| offset.clamp(0.0, max.max(0.0));
  let (area_start, area_end) = area;
  let (port_start, port_end) = snapport;
  if area_end - area_start > port_end - port_start {
    let (min, max) = (area_start - port_start, area_end - port_end);
    if let Some(period) = period {
      let start = wrap_axis(min, period);
      return (start, max + (start - min));
    }
    let (min, max) = (clamp(min), clamp(max));
    if min <= max {
      return (min, max);
    }
  }
  let offset = match align {
    ScrollSnapAlignKeyword::Start => area_start - port_start,
    ScrollSnapAlignKeyword::End => area_end - port_end,
    ScrollSnapAlignKeyword::Center => (area_start + area_end - port_start - port_end) / 2.0,
    ScrollSnapAlignKeyword::None => unreachable!("an area with no alignment is not collected"),
  };
  let offset = match period {
    Some(period) => wrap_axis(offset, period),
    None => clamp(offset),
  };
  (offset, offset)
}

pub(super) fn snapping_axes(style: &ComputedValues) -> (bool, bool) {
  let snap_type = style.get_scroll_snap_type();
  if snap_type.strictness() == ScrollSnapStrictness::None {
    return (false, false);
  }
  match snap_type.axis() {
    ScrollSnapAxis::X | ScrollSnapAxis::Inline => (true, false),
    ScrollSnapAxis::Y | ScrollSnapAxis::Block => (false, true),
    ScrollSnapAxis::Both => (true, true),
  }
}

pub(crate) fn scroll_padding(value: &NonNegativeLengthPercentageOrAuto, basis: f32) -> f32 {
  match value {
    NonNegativeLengthPercentageOrAuto::Auto => 0.0,
    NonNegativeLengthPercentageOrAuto::LengthPercentage(length) => {
      length.0.resolve(Length::new(basis)).px()
    }
  }
}

impl Document {
  #[must_use]
  pub fn snap_positions(&self, id: NodeId) -> Option<SnapPositions> {
    let style = self.paint_style(id)?;
    let strictness = style.get_scroll_snap_type().strictness();
    if strictness == ScrollSnapStrictness::None {
      return None;
    }
    let scroll_box = self.scroll_box(id)?;
    let (snaps_x, snaps_y) = snapping_axes(style);
    let node = self.get(id)?;
    let port = scroll_box.scrollport;
    let max = scroll_box.max_offset();
    let (period_x, period_y) = scroll_box.wrap_period();
    let snapport_x = (
      scroll_padding(style.get_scroll_padding_left(), port.width),
      port.width - scroll_padding(style.get_scroll_padding_right(), port.width),
    );
    let snapport_y = (
      scroll_padding(style.get_scroll_padding_top(), port.height),
      port.height - scroll_padding(style.get_scroll_padding_bottom(), port.height),
    );

    let mut x = Vec::new();
    let mut y = Vec::new();
    let mut order = 0;
    let mut pending: Vec<NodeId> = node.flat_children().iter().rev().copied().collect();
    while let Some(child_id) = pending.pop() {
      let Some(child) = self.get(child_id) else {
        continue;
      };
      let Some(view) = StyleView::try_of(child) else {
        continue;
      };
      let mode = view.display_mode();
      if mode == DisplayMode::None {
        continue;
      }
      let values = view.values();
      if mode != DisplayMode::Contents {
        let align = *values.get_scroll_snap_align();
        let wants_x = snaps_x && align.inline() != ScrollSnapAlignKeyword::None;
        let wants_y = snaps_y && align.block() != ScrollSnapAlignKeyword::None;
        if (wants_x || wants_y)
          && self.nearest_scroll_container(child_id) == Some(id)
          && let Some(rect) = self.rect_in_scroll_container(child_id, id)
        {
          let area_x = (
            rect.min_x() - values.get_scroll_margin_left().px(),
            rect.max_x() + values.get_scroll_margin_right().px(),
          );
          let area_y = (
            rect.min_y() - values.get_scroll_margin_top().px(),
            rect.max_y() + values.get_scroll_margin_bottom().px(),
          );
          let point = |(min, max): (f32, f32)| {
            let stop = *values.get_scroll_snap_stop() == ScrollSnapStop::Always;
            let area = SnapArea {
              node: child_id,
              order,
            };
            (SnapPoint { min, max, stop }, area)
          };
          let (inline, block) = (align.inline(), align.block());
          if wants_x {
            let range = snap_range(inline, area_x, snapport_x, max.x, period_x);
            x.push(point(range));
          }
          if wants_y {
            let range = snap_range(block, area_y, snapport_y, max.y, period_y);
            y.push(point(range));
          }
          order += 1;
        }
      }
      if is_scroll_container(values) {
        continue;
      }
      pending.extend(child.flat_children().iter().rev());
    }
    let axis = |snaps: bool, mut found: Vec<(SnapPoint, SnapArea)>, period: Option<f32>| {
      snaps.then(|| {
        found.sort_by(|(a, _), (b, _)| a.min.total_cmp(&b.min));
        let (points, areas) = found.into_iter().unzip();
        SnapAxisPositions {
          table: SnapTable {
            points,
            period,
            mandatory: strictness == ScrollSnapStrictness::Mandatory,
          },
          areas,
        }
      })
    };
    Some(SnapPositions {
      x: axis(snaps_x, x, period_x),
      y: axis(snaps_y, y, period_y),
    })
  }

  pub(crate) fn nearest_scroll_container(&self, id: NodeId) -> Option<NodeId> {
    let mut current = self.scroll_parent(id);
    while let Some(node_id) = current {
      if self.is_scroll_container(node_id) {
        return Some(node_id);
      }
      current = self.scroll_parent(node_id);
    }
    None
  }

  pub(crate) fn rect_in_scroll_container(
    &self,
    id: NodeId,
    container: NodeId,
  ) -> Option<Rect<f32>> {
    let layout = self.rounded_layout(id)?;
    let mut origin = Point2D::new(layout.location.x, layout.location.y);
    let mut current = self.get(id)?;
    loop {
      let ancestor = box_parent(current)?;
      if ancestor.id() == container {
        break;
      }
      let ancestor_layout = self.rounded_layout(ancestor.id())?;
      origin += Vector2D::new(ancestor_layout.location.x, ancestor_layout.location.y);
      current = ancestor;
    }
    let container_layout = self.rounded_layout(container)?;
    origin -= Vector2D::new(container_layout.border.left, container_layout.border.top);
    Some(Rect::new(
      origin,
      Size2D::new(layout.size.width, layout.size.height),
    ))
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp, reason = "the expectations are exact offsets")]
mod tests {
  use super::*;
  use crate::style::engine::StylesheetOrigin;
  use crate::tree::document::tests::device;

  fn found(points: &[(f32, u32)]) -> SnapAxisPositions {
    SnapAxisPositions {
      table: SnapTable {
        points: points
          .iter()
          .map(|&(at, _)| SnapPoint {
            min: at,
            max: at,
            stop: false,
          })
          .collect(),
        period: None,
        mandatory: true,
      },
      areas: points
        .iter()
        .map(|&(_, key)| SnapArea {
          node: area(key),
          order: key,
        })
        .collect(),
    }
  }

  fn area(key: u32) -> NodeId {
    NodeId::from_bits(u64::from(key)).expect("a well-formed handle")
  }

  #[test]
  fn an_area_is_found_again_where_the_layout_moved_it() {
    let before = found(&[(0.0, 1), (100.0, 2)]);
    assert_eq!(before.snapped_area(100.4), Some(area(2)));
    assert_eq!(before.snapped_area(60.0), None, "between two");
    let mut after = found(&[(0.0, 1), (140.0, 2)]);
    assert_eq!(after.position_of(area(2), 100.0), Some(140.0));
    assert_eq!(found(&[(0.0, 1)]).position_of(area(2), 100.0), None);
    after.table.period = Some(600.0);
    assert_eq!(
      after.position_of(area(2), 700.0),
      Some(740.0),
      "the copy nearest to the offset"
    );
  }

  #[test]
  fn of_two_areas_at_one_position_the_first_in_tree_order_holds_it() {
    let points = found(&[(100.0, 7), (100.0, 3)]);
    assert_eq!(points.snapped_area(100.0), Some(area(3)));
  }

  fn snapping_page(container_css: &str, page_css: &str, heights: &[f32]) -> (Document, NodeId) {
    let mut document: Document = Document::new(device(), "page");
    document.add_stylesheet(
      &format!(
        "page {{ display: flex; width: 800px; height: 600px; }}
                 .scroller {{ display: flex; flex-direction: column; overflow: scroll;
                              width: 100px; height: 100px; {container_css} }}
                 .page {{ flex-shrink: 0; width: 100px; scroll-snap-align: start; {page_css} }}"
      ),
      StylesheetOrigin::Author,
    );
    let root = document.document_element().id();
    let scroller = document.create_element("view");
    document.add_class(scroller, "scroller");
    document.append_child(root, scroller);
    for height in heights {
      let page = document.create_element("view");
      document.add_class(page, "page");
      document.set_inline_style(page, &format!("height: {height}px"));
      document.append_child(scroller, page);
    }
    document.layout();
    (document, scroller)
  }

  fn offsets(positions: &SnapAxisPositions) -> Vec<(f32, f32)> {
    positions
      .table
      .points
      .iter()
      .map(|point| (point.min, point.max))
      .collect()
  }

  #[test]
  fn positions_follow_the_alignment_and_clamp_into_the_scrollable_range() {
    let heights = [50.0; 4];
    let (document, scroller) = snapping_page("scroll-snap-type: y mandatory;", "", &heights);
    let positions = document.snap_positions(scroller).expect("snaps on y");
    assert!(positions.x.is_none(), "y only");
    let y = positions.y.as_ref().expect("y axis");
    assert!(y.table.mandatory);
    assert_eq!(
      offsets(y),
      [(0.0, 0.0), (50.0, 50.0), (100.0, 100.0), (100.0, 100.0)]
    );

    let (document, scroller) =
      snapping_page("scroll-snap-type: y;", "scroll-snap-align: end;", &heights);
    let positions = document.snap_positions(scroller).expect("snaps on y");
    let y = positions.y.as_ref().expect("y axis");
    assert!(!y.table.mandatory, "`proximity` is the default");
    assert_eq!(
      offsets(y),
      [(0.0, 0.0), (0.0, 0.0), (50.0, 50.0), (100.0, 100.0)]
    );

    let (document, scroller) = snapping_page(
      "scroll-snap-type: both mandatory;",
      "scroll-snap-align: center;",
      &heights,
    );
    let positions = document.snap_positions(scroller).expect("snaps");
    assert_eq!(
      offsets(positions.y.as_ref().expect("y axis")),
      [(0.0, 0.0), (25.0, 25.0), (75.0, 75.0), (100.0, 100.0)]
    );
    let x = positions.x.as_ref().expect("x axis is asked for");
    assert_eq!(
      offsets(x),
      [(0.0, 0.0); 4],
      "no x overflow: every position clamps to 0"
    );
  }

  #[test]
  fn scroll_padding_and_margin_move_the_positions() {
    let heights = [50.0; 4];
    let (document, scroller) = snapping_page(
      "scroll-snap-type: y mandatory; scroll-padding: 10px;",
      "scroll-margin-top: 5px;",
      &heights,
    );
    let positions = document.snap_positions(scroller).expect("snaps on y");
    assert_eq!(
      offsets(positions.y.as_ref().expect("y axis")),
      [(0.0, 0.0), (35.0, 35.0), (85.0, 85.0), (100.0, 100.0)]
    );

    let (document, scroller) = snapping_page(
      "scroll-snap-type: y mandatory; scroll-padding-top: 20%;",
      "",
      &heights,
    );
    let positions = document.snap_positions(scroller).expect("snaps on y");
    assert_eq!(
      offsets(positions.y.as_ref().expect("y axis")),
      [(0.0, 0.0), (30.0, 30.0), (80.0, 80.0), (100.0, 100.0)],
      "a percentage resolves against the scrollport",
    );
  }

  #[test]
  fn an_area_larger_than_the_snapport_is_a_range_and_a_stop_is_carried() {
    let (mut document, scroller) =
      snapping_page("scroll-snap-type: y mandatory;", "", &[50.0, 300.0, 50.0]);
    let tall = document
      .get(scroller)
      .and_then(|node| node.child_ids().get(1).copied())
      .expect("the tall page");
    document.set_inline_style(tall, "height: 300px; scroll-snap-stop: always");
    document.layout();
    let positions = document.snap_positions(scroller).expect("snaps on y");
    let y = positions.y.as_ref().expect("y axis");
    assert_eq!(offsets(y), [(0.0, 0.0), (50.0, 250.0), (300.0, 300.0)]);
    assert!(y.table.points[1].stop);
    assert!(!y.table.points[0].stop);
  }

  #[test]
  fn nested_scroll_containers_keep_their_own_areas() {
    let (mut document, scroller) =
      snapping_page("scroll-snap-type: y mandatory;", "", &[50.0, 50.0]);
    let first = document
      .get(scroller)
      .and_then(|node| node.child_ids().first().copied())
      .expect("a page");
    document.set_inline_style(first, "height: 50px; overflow: scroll");
    let nested = document.create_element("view");
    document.add_class(nested, "page");
    document.set_inline_style(nested, "height: 50px");
    document.append_child(first, nested);
    document.layout();
    let positions = document.snap_positions(scroller).expect("snaps on y");
    assert_eq!(
      offsets(positions.y.as_ref().expect("y axis")),
      [(0.0, 0.0), (0.0, 0.0)],
      "both outer pages, the nested container among them; the area inside it is its own",
    );
    assert_eq!(
      document.snap_positions(first),
      None,
      "the nested container itself does not snap",
    );
  }

  #[test]
  fn a_circular_axis_publishes_its_period_and_positions_across_the_seam() {
    let (document, scroller) = snapping_page(
      "scroll-snap-type: y mandatory; overscroll-behavior-y: circular;",
      "scroll-snap-align: center;",
      &[50.0; 4],
    );
    let positions = document.snap_positions(scroller).expect("snaps on y");
    let y = positions.y.as_ref().expect("y axis");
    assert_eq!(y.table.period, Some(200.0));
    assert_eq!(
      y.axis().period,
      Some(200.0),
      "the borrowed axis repeats too"
    );
    assert_eq!(
      offsets(y),
      [(25.0, 25.0), (75.0, 75.0), (125.0, 125.0), (175.0, 175.0)]
    );

    let (mut document, scroller) = snapping_page(
      "scroll-snap-type: y mandatory; overscroll-behavior-y: circular;",
      "",
      &[300.0, 50.0, 50.0],
    );
    let tall = document
      .get(scroller)
      .and_then(|node| node.child_ids().first().copied())
      .expect("the tall page");
    document.set_inline_style(tall, "height: 300px; scroll-margin-top: 20px");
    document.layout();
    let positions = document.snap_positions(scroller).expect("snaps on y");
    let y = positions.y.as_ref().expect("y axis");
    assert_eq!(y.table.period, Some(400.0));
    assert_eq!(
      offsets(y),
      [(300.0, 300.0), (350.0, 350.0), (380.0, 600.0)],
      "a range starting before 0 moves into the period whole",
    );

    let (document, scroller) = snapping_page("scroll-snap-type: y mandatory;", "", &[50.0; 4]);
    let positions = document.snap_positions(scroller).expect("snaps on y");
    assert_eq!(positions.y.expect("y axis").table.period, None, "bounded");
  }
}

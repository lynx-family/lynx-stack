// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `list` and `list-item` tags: a scroller whose cells are virtualized by
//! `content-visibility: auto` and placed by `list-type`.
//!
//! The UA rules are translated from web-elements' `x-list.css` with the
//! shadow-part machinery dropped: web-core puts the grid on a
//! `::part(content)` box because a custom element cannot lay its own light
//! children out in two modes at once, while here the authored `list` *is* the
//! box. The base set answers `scrollTo`, as web-core's list has none; UI
//! methods read the last completed layout and never flush, and `getScrollInfo`
//! is not built. The rules are in parts (the host, the cells, the two
//! multi-column types) with the initial index and snapping between them.
//! [`crate::lynx::page::element`] creates the placeholders.
//!
//! The layout follows `list-type`, not `display`, as native's platform list
//! places cells by `list-type`: this definition's `UsedDisplay` keeps `grid`
//! (flow) and `grid-lanes` (waterfall) and lays any other display but `none`
//! and `contents` out linear. An author `display` other than those two on a
//! flow or waterfall list therefore gives linear.
//!
//! The threshold and edge events are decided from the list's own `scroll`
//! rather than by web-core's sentinel observers, so an insertion moves a count
//! threshold's watched child with no bookkeeping.
//!
//! `initial-scroll-index` is read once, at connect, as a presentational hint
//! of `--list-initial-index`, whose UA default of `-1` stops a list without
//! the hint from inheriting an outer list's.
//!
//! A list's cells are its element children, a `wrapper` child standing for its
//! own (`cells`); `getVisibleCells` and `snap` count the `list-item`s among
//! them, as web-elements does. CSS cannot add up the children of siblings, so
//! the initial index alone counts a `wrapper` before a cell as one cell.
//!
//! The sheet deliberately leaves web-core in the span-count default, the
//! horizontal grid reset, `waterfall` on `grid-lanes`, a cell outside a list
//! and the `wrapper` exemption.
//!
//! Under `l-lazy-cells` an unbuilt cell is told apart by `l-list-placeholder`
//! rather than by `:empty`, so an empty built cell (`<list-item />`) keeps
//! its measured size. A placeholder is size-contained at its estimate unless
//! its list carries `l-list-unanswered`, written once `componentAtIndex` built
//! no cell: then a revealed placeholder lays out at 0, so the placeholders
//! after it enter the relevance region.
//!
//! Sticky cell attributes match `"true"`, not presence: `__SetAttribute`
//! stringifies a boolean. Gaps are the author's `row-gap`/`column-gap`;
//! web-core's gap custom properties only rename properties this grammar lacks.
//!
//! A definition has no callback for an inserted child, so `list-item` has a
//! definition of its own to write its `listitem` role on itself.

use std::borrow::Cow;

use crate::link::event::ElementEvent;
use crate::link::scroll::{ScrollBehavior, ScrollBox};
use crate::link::stylo::values::computed::Display;
use crate::link::{
  CustomElement, MethodCall, MethodError, MethodOutcome, Node, NodeId, Rect, Size2D, UsedDisplay,
  Vector2D,
};
use crate::lynx::page::element::ITEM_KEY;
use crate::lynx::page::record::write_record_field;
pub(super) use crate::lynx::page::tag::{LIST_CELL_TAG as CELL_TAG, LIST_TAG};
use serde_json::{Map, Value};
use smallvec::SmallVec;

use super::accessibility::write_role;
use super::list_target::ListTargets;
use super::scroll_container::{
  LOWER_THRESHOLD, SCROLL_END_EVENT, SCROLL_EVENT, ScrollEdges, UPPER_THRESHOLD, Zones, along,
  auto_scroll, clamp_to_range, is_own_scroll, object, offset_px, parse_int, rect_in_scroller,
  rendered_scroll_box, scroll_by, threshold_px, with_axis,
};
use super::{
  ComponentDetail, ComponentEvents, Field, InvalidParams, LynxDocument, child_index,
  element_children, is_truthy,
};

const USED_DISPLAY: UsedDisplay = UsedDisplay {
  keeps: &[Display::Grid, Display::GridLanes],
  otherwise: Display::Linear,
};

pub(super) const HOST_UA_RULES: &str = r#"
@property --list-item-span-count { syntax: "<integer>"; inherits: false; initial-value: 1; }
@property --list-item-sticky-offset { syntax: "<length>"; inherits: true; initial-value: 0px; }
list {
  display: linear;
  overflow-x: clip; overflow-y: scroll;
  flex-direction: column; linear-direction: column;
  contain: layout; container-type: size;
  --list-item-span-count: attr(span-count number, attr(column-count number));
  --list-item-sticky-offset: attr(sticky-offset px, 0px);
}
list[scroll-orientation="horizontal"] {
  overflow-x: scroll; overflow-y: clip;
  flex-direction: row; linear-direction: row;
}
list[enable-scroll="false"] { overflow-y: hidden; }
list[scroll-orientation="horizontal"][enable-scroll="false"] { overflow-x: hidden; }
"#;

pub(super) const CELL_UA_RULES: &str = r#"list > *:not(list-item):not(wrapper) { display: none; }
list-item {
  content-visibility: auto; contain: layout paint;
  contain-intrinsic-size: none auto attr(estimated-main-axis-size-px px, 100cqh);
  flex: 0 0 auto;
}
list[scroll-orientation="horizontal"] > list-item,
list[scroll-orientation="horizontal"] > wrapper > list-item {
  contain-intrinsic-size: auto attr(estimated-main-axis-size-px px, 100cqw) none;
}
list-item[recyclable="false"] { content-visibility: visible; contain: none; }
list[l-lazy-cells] > list-item:not([l-list-placeholder]),
list[l-lazy-cells] > wrapper > list-item:not([l-list-placeholder]) {
  contain-intrinsic-size: none auto none;
}
list[l-lazy-cells][scroll-orientation="horizontal"] > list-item:not([l-list-placeholder]),
list[l-lazy-cells][scroll-orientation="horizontal"] > wrapper > list-item:not([l-list-placeholder]) {
  contain-intrinsic-size: auto none none;
}
list[l-lazy-cells] > list-item[l-list-placeholder],
list[l-lazy-cells] > wrapper > list-item[l-list-placeholder] {
  overflow-anchor: none;
}
list[l-lazy-cells]:not([l-list-unanswered]) > list-item[l-list-placeholder],
list[l-lazy-cells]:not([l-list-unanswered]) > wrapper > list-item[l-list-placeholder] {
  contain: size layout paint;
}
list[sticky="true"] list-item[sticky-top="true"],
list[sticky="true"] list-item[sticky-bottom="true"] { position: sticky; z-index: 1; }
list[sticky="true"] > list-item[sticky-top="true"],
list[sticky="true"] > wrapper > list-item[sticky-top="true"] {
  top: max(0px, var(--list-item-sticky-offset));
}
list[sticky="true"] > list-item[sticky-bottom="true"],
list[sticky="true"] > wrapper > list-item[sticky-bottom="true"] {
  bottom: max(0px, var(--list-item-sticky-offset));
}
list[sticky="true"][scroll-orientation="horizontal"] > list-item[sticky-top="true"],
list[sticky="true"][scroll-orientation="horizontal"] > wrapper > list-item[sticky-top="true"] {
  top: unset; left: max(0px, var(--list-item-sticky-offset));
}
list[sticky="true"][scroll-orientation="horizontal"] > list-item[sticky-bottom="true"],
list[sticky="true"][scroll-orientation="horizontal"] > wrapper > list-item[sticky-bottom="true"] {
  bottom: unset; right: max(0px, var(--list-item-sticky-offset));
}
"#;

pub(super) const TYPE_UA_RULES: &str = r#"list[list-type="flow"] {
  display: grid;
  grid-template-columns: repeat(max(1, var(--list-item-span-count)), 1fr);
  grid-auto-rows: min-content;
  justify-items: stretch; align-items: start;
}
list[list-type="flow"][scroll-orientation="horizontal"] {
  grid-template-columns: none;
  grid-template-rows: repeat(max(1, var(--list-item-span-count)), 1fr);
  grid-auto-flow: column; grid-auto-columns: min-content;
  justify-items: start; align-items: stretch;
}
list[list-type="flow"] list-item[full-span]:not([full-span="false"]) { grid-column: 1 / -1; }
list[list-type="flow"][scroll-orientation="horizontal"] > list-item[full-span]:not([full-span="false"]),
list[list-type="flow"][scroll-orientation="horizontal"] > wrapper > list-item[full-span]:not([full-span="false"]) {
  grid-column: auto; grid-row: 1 / -1;
}
list[list-type="waterfall"] {
  display: grid-lanes;
  grid-template-columns: repeat(max(1, var(--list-item-span-count)), minmax(0, 1fr));
  fit-tolerance: 0;
}
list[list-type="waterfall"][scroll-orientation="horizontal"] {
  grid-template-columns: none;
  grid-template-rows: repeat(max(1, var(--list-item-span-count)), minmax(0, 1fr));
}
list[list-type="waterfall"] list-item[full-span]:not([full-span="false"]) { grid-column: 1 / -1; }
list[list-type="waterfall"][scroll-orientation="horizontal"] list-item[full-span]:not([full-span="false"]) { grid-row: 1 / -1; }
"#;

pub(super) const INITIAL_INDEX_UA_RULES: &str = r#"@property --list-initial-index { syntax: "<integer>"; inherits: true; initial-value: -1; }
list { --list-initial-index: -1; }
list[initial-scroll-index] > * {
  scroll-initial-target:
    if(style(--list-initial-index: calc(sibling-index() - 1)): nearest; else: none);
}
@property --list-wrapper-index { syntax: "<integer>"; inherits: true; initial-value: 0; }
list[initial-scroll-index] > wrapper { --list-wrapper-index: calc(sibling-index() - 1); }
list[initial-scroll-index] > wrapper > * {
  scroll-initial-target:
    if(style(--list-initial-index: calc(var(--list-wrapper-index) + sibling-index() - 1)): nearest; else: none);
}
"#;

pub(super) const SNAP_UA_RULES: &str = r#"list[item-snap], list[paging-enabled]:not([paging-enabled="false"]) {
  scroll-snap-type: y mandatory; scroll-snap-stop: always;
}
list[item-snap][scroll-orientation="horizontal"],
list[paging-enabled]:not([paging-enabled="false"])[scroll-orientation="horizontal"] {
  scroll-snap-type: x mandatory;
}
list[item-snap] > list-item, list[item-snap] > wrapper > list-item { scroll-snap-align: start; }
"#;

const WRAPPER_TAG: &str = "wrapper";

const UPPER_THRESHOLD_ITEM_COUNT: &str = "upper-threshold-item-count";

const LOWER_THRESHOLD_ITEM_COUNT: &str = "lower-threshold-item-count";

const INITIAL_SCROLL_INDEX: &str = "initial-scroll-index";

const ITEM_SNAP: &str = "item-snap";

pub(super) const SNAP_EVENT: &str = "snap";

const INITIAL_INDEX_PROPERTY: &str = "--list-initial-index";

fn initial_index(value: &str) -> i32 {
  value.trim().parse().unwrap_or(-1)
}

fn freeze_initial_index(document: &mut LynxDocument, list: NodeId) {
  let Some(index) = document
    .get(list)
    .and_then(|node| node.attribute(INITIAL_SCROLL_INDEX))
    .map(|value| initial_index(&value))
  else {
    return;
  };
  document.set_presentational_hint(list, INITIAL_INDEX_PROPERTY, &index.to_string());
}

pub(super) fn define(document: &mut LynxDocument, targets: ListTargets, events: ComponentEvents) {
  document.define(
    LIST_TAG,
    Box::new(List {
      events,
      edges: ScrollEdges::default(),
      targets,
    }),
  );
  document.define(CELL_TAG, Box::new(Cell));
}

struct Cell;

impl CustomElement for Cell {
  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    write_role(document, element, "listitem");
  }
}

struct List {
  events: ComponentEvents,
  edges: ScrollEdges,
  targets: ListTargets,
}

impl CustomElement for List {
  fn used_display(&self) -> Option<UsedDisplay> {
    Some(USED_DISPLAY)
  }

  fn observed_events(&self) -> &'static [&'static str] {
    &[SCROLL_EVENT, SCROLL_END_EVENT]
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    write_role(document, element, "list");
  }

  fn connected_callback(&self, document: &mut LynxDocument, element: NodeId) {
    freeze_initial_index(document, element);
  }

  fn freed(&self, element: NodeId) {
    self.edges.forget(element);
  }

  fn handle_event(&self, document: &mut LynxDocument, element: NodeId, event: &ElementEvent) {
    if event.type_name() == SCROLL_END_EVENT && event.target() == element {
      self.scroll_ended(document, element);
      return;
    }
    if !is_own_scroll(element, event) {
      return;
    }
    let Some(scroll_box) = rendered_scroll_box(document, element) else {
      return;
    };
    let zones = zones(document, element, &scroll_box);
    self
      .edges
      .record(document, &self.events, element, scroll_box.offset, zones);
  }

  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    let answer = match call.name {
      "scrollToPosition" => {
        scroll_to_position(document, element, call.params, &self.targets).map(|()| None)
      }
      "scrollBy" => {
        let horizontal = is_horizontal(document, element);
        scroll_by(document, element, call.params, horizontal).map(|by| Some(by.record()))
      }
      "autoScroll" => {
        let horizontal = is_horizontal(document, element);
        auto_scroll(document, element, call.params, horizontal).map(|()| None)
      }
      "getScrollContainerInfo" => Ok(Some(scroll_container_info(document, element).record())),
      "getVisibleCells" => Ok(Some(cells_record(&visible_cells(document, element)))),
      _ => return MethodOutcome::NotFound,
    };
    match answer {
      Ok(None) => MethodOutcome::Done,
      Ok(Some(fields)) => MethodOutcome::Data(fields),
      Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
    }
  }
}

impl List {
  fn scroll_ended(&self, document: &LynxDocument, list: NodeId) {
    let snapping = document
      .get(list)
      .is_some_and(|node| node.attribute(ITEM_SNAP).is_some());
    if !snapping || !document.has_listener(list, SNAP_EVENT) {
      return;
    }
    let Some(scroll_box) = rendered_scroll_box(document, list) else {
      return;
    };
    let mut fields: SmallVec<[(&'static str, Field); 4]> = SmallVec::new();
    if let Some(position) = snapped_cell(document, list, &scroll_box) {
      #[expect(clippy::cast_precision_loss, reason = "a cell's index, far below 2^52")]
      fields.push(("position", Field::Number(position as f64)));
    }
    fields.push(("scrollTop", Field::Number(f64::from(scroll_box.offset.y))));
    fields.push(("scrollLeft", Field::Number(f64::from(scroll_box.offset.x))));
    self
      .events
      .queue_detailed(list, SNAP_EVENT, ComponentDetail::Fields(fields));
  }
}

fn snapped_cell(document: &LynxDocument, list: NodeId, scroll_box: &ScrollBox) -> Option<usize> {
  let horizontal = is_horizontal(document, list);
  let offset = along(scroll_box.offset, horizontal);
  item_cells(document, list).position(|cell| {
    generates_box(document, cell.id())
      && rect_in_scroller(document, list, cell.id()).is_some_and(|rect| {
        let start = along(rect.origin.to_vector(), horizontal);
        offset >= start && offset < start + along(rect.size.to_vector(), horizontal)
      })
  })
}

fn is_wrapper(document: &LynxDocument, node: NodeId) -> bool {
  document
    .get(node)
    .is_some_and(|node| node.tag_name() == Some(WRAPPER_TAG))
}

pub(super) fn cells(
  document: &LynxDocument,
  list: NodeId,
) -> impl DoubleEndedIterator<Item = NodeId> + '_ {
  element_children(document, list).flat_map(move |child| {
    let wraps = is_wrapper(document, child);
    let wrapped = wraps.then(|| element_children(document, child));
    let itself = (!wraps).then_some(child);
    itself.into_iter().chain(wrapped.into_iter().flatten())
  })
}

pub(super) fn is_cell_of(document: &LynxDocument, list: NodeId, node: NodeId) -> bool {
  let parent_of = |node| document.get(node)?.parent_id();
  let Some(parent) = parent_of(node) else {
    return false;
  };
  if parent == list {
    return !is_wrapper(document, node);
  }
  is_wrapper(document, parent) && parent_of(parent) == Some(list)
}

fn item_cells(document: &LynxDocument, list: NodeId) -> impl Iterator<Item = &Node> + '_ {
  cells(document, list)
    .filter_map(|cell| document.get(cell))
    .filter(|node| node.tag_name() == Some(CELL_TAG))
}

fn is_horizontal(document: &LynxDocument, list: NodeId) -> bool {
  document
    .get(list)
    .is_some_and(|node| node.attribute("scroll-orientation").as_deref() == Some("horizontal"))
}

fn zones(document: &LynxDocument, list: NodeId, scroll_box: &ScrollBox) -> Zones {
  let horizontal = is_horizontal(document, list);
  let offset = along(scroll_box.offset, horizontal);
  let upper = match item_count(document, list, UPPER_THRESHOLD_ITEM_COUNT) {
    0 => offset <= threshold_px(document, list, UPPER_THRESHOLD),
    count => cells(document, list)
      .nth(count - 1)
      .is_some_and(|child| overlaps_scrollport(document, list, child, scroll_box, horizontal)),
  };
  let lower = match item_count(document, list, LOWER_THRESHOLD_ITEM_COUNT) {
    0 => {
      let max = along(scroll_box.max_offset(), horizontal);
      offset >= max - threshold_px(document, list, LOWER_THRESHOLD)
    }
    count => cells(document, list)
      .nth_back(count - 1)
      .is_some_and(|child| overlaps_scrollport(document, list, child, scroll_box, horizontal)),
  };
  let max = along(scroll_box.max_offset(), horizontal);
  Zones {
    upper,
    lower,
    upper_edge: offset <= 0.0,
    lower_edge: offset >= max,
  }
}

fn item_count(document: &LynxDocument, list: NodeId, name: &str) -> usize {
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a positive whole number; one past any child count saturates and names none"
  )]
  document
    .get(list)
    .and_then(|node| node.attribute(name))
    .and_then(|value| parse_int(&value))
    .filter(|count| *count > 0.0)
    .map_or(0, |count| count as usize)
}

fn overlaps_scrollport(
  document: &LynxDocument,
  list: NodeId,
  child: NodeId,
  scroll_box: &ScrollBox,
  horizontal: bool,
) -> bool {
  if !generates_box(document, child) {
    return false;
  }
  let Some(rect) = rect_in_scroller(document, list, child) else {
    return false;
  };
  let start = along(rect.origin.to_vector(), horizontal);
  let end = start + along(rect.size.to_vector(), horizontal);
  let offset = along(scroll_box.offset, horizontal);
  let scrollport = along(scroll_box.scrollport.to_vector(), horizontal);
  start < offset + scrollport && end > offset
}

pub(super) fn generates_box(document: &LynxDocument, cell: NodeId) -> bool {
  document
    .get(cell)
    .and_then(Node::computed_style)
    .is_some_and(|style| {
      let display = *style.get_display();
      display != Display::None && display != Display::Contents
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AlignTo {
  Top,
  Middle,
  Bottom,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Aim {
  pub(super) cell: NodeId,
  align: AlignTo,
  offset: f64,
}

pub(super) fn aim(
  document: &LynxDocument,
  list: NodeId,
  to: &Aim,
) -> Option<(Vector2D<f32>, bool)> {
  let horizontal = is_horizontal(document, list);
  let scroll_box = rendered_scroll_box(document, list)?;
  if !generates_box(document, to.cell) {
    return None;
  }
  let rect = rect_in_scroller(document, list, to.cell)?;
  let start = along(rect.origin.to_vector(), horizontal);
  let slack =
    along(scroll_box.scrollport.to_vector(), horizontal) - along(rect.size.to_vector(), horizontal);
  let aligned = match to.align {
    AlignTo::Top => start,
    AlignTo::Middle => start - slack / 2.0,
    AlignTo::Bottom => start - slack,
  };
  let max = along(scroll_box.max_offset(), horizontal);
  let target = clamp_to_range(f64::from(aligned) + to.offset, max);
  Some((with_axis(scroll_box.offset, horizontal, target), horizontal))
}

fn scroll_to_position(
  document: &mut LynxDocument,
  list: NodeId,
  params: &str,
  targets: &ListTargets,
) -> Result<(), InvalidParams> {
  let params = object(params)?;
  let offset = match params.get("offset") {
    None => 0.0,
    Some(offset) => offset_px(document, offset).ok_or(InvalidParams)?,
  };
  let to = Aim {
    cell: target_cell(document, list, &params)?,
    align: match params.get("alignTo").and_then(Value::as_str) {
      Some("middle") => AlignTo::Middle,
      Some("bottom") => AlignTo::Bottom,
      _ => AlignTo::Top,
    },
    offset,
  };
  let behavior = if params.get("smooth").is_some_and(is_truthy) {
    ScrollBehavior::Smooth
  } else {
    ScrollBehavior::Instant
  };
  if let Some((target, _)) = aim(document, list, &to) {
    document.scroll_to_with(list, target, behavior);
    targets.follow_from(document, list, to, behavior);
  }
  Ok(())
}

fn target_cell(
  document: &LynxDocument,
  list: NodeId,
  params: &Map<String, Value>,
) -> Result<NodeId, InvalidParams> {
  if let Some(key) = params.get("itemKey").and_then(Value::as_str) {
    let keyed = cells(document, list).find(|cell| {
      document
        .get(*cell)
        .and_then(|node| node.attribute(ITEM_KEY))
        .as_deref()
        == Some(key)
    });
    if let Some(cell) = keyed {
      return Ok(cell);
    }
  }
  let number = params
    .get("index")
    .or_else(|| params.get("position"))
    .and_then(Value::as_f64)
    .ok_or(InvalidParams)?;
  child_index(number.trunc())
    .and_then(|index| cells(document, list).nth(index))
    .ok_or(InvalidParams)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct ScrollContainerInfo {
  pub(super) offset: Vector2D<f32>,
  pub(super) scroll_size: Size2D<f32>,
}

impl ScrollContainerInfo {
  fn record(self) -> String {
    let mut record = String::new();
    for value in [
      self.offset.y,
      self.offset.x,
      self.scroll_size.height,
      self.scroll_size.width,
    ] {
      write_record_field(&mut record, &value.to_string());
    }
    record
  }
}

pub(super) fn scroll_container_info(document: &LynxDocument, list: NodeId) -> ScrollContainerInfo {
  rendered_scroll_box(document, list).map_or(
    ScrollContainerInfo {
      offset: Vector2D::zero(),
      scroll_size: Size2D::zero(),
    },
    |scroll_box| ScrollContainerInfo {
      offset: scroll_box.offset,
      scroll_size: scroll_box.scroll_size,
    },
  )
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct VisibleCell {
  pub(super) id: String,
  pub(super) item_key: String,
  pub(super) index: usize,
  pub(super) rect: Rect<f32>,
}

pub(super) fn visible_cells(document: &LynxDocument, list: NodeId) -> Vec<VisibleCell> {
  let Some(scroll_box) = rendered_scroll_box(document, list) else {
    return Vec::new();
  };
  let scrollport = Rect::from_size(scroll_box.scrollport);
  item_cells(document, list)
    .enumerate()
    .filter_map(|(index, node)| {
      if !generates_box(document, node.id()) {
        return None;
      }
      let rect = rect_in_scroller(document, list, node.id())?.translate(-scroll_box.offset);
      rect.intersects(&scrollport).then(|| VisibleCell {
        id: node
          .attribute("id")
          .map(Cow::into_owned)
          .unwrap_or_default(),
        item_key: node
          .attribute(ITEM_KEY)
          .map(Cow::into_owned)
          .unwrap_or_default(),
        index,
        rect,
      })
    })
    .collect()
}

fn cells_record(cells: &[VisibleCell]) -> String {
  let mut record = String::new();
  write_record_field(&mut record, &cells.len().to_string());
  for cell in cells {
    write_record_field(&mut record, &cell.id);
    write_record_field(&mut record, &cell.item_key);
    write_record_field(&mut record, &cell.index.to_string());
    for value in [
      cell.rect.min_x(),
      cell.rect.min_y(),
      cell.rect.max_x(),
      cell.rect.max_y(),
    ] {
      write_record_field(&mut record, &value.to_string());
    }
  }
  record
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::event::EventDetail;
  use crate::link::scroll::ScrollBehavior;
  use crate::link::stylo::computed_values::{flex_direction, linear_direction};
  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::{Display, Overflow};
  use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, Rect, Size2D, Vector2D};

  use super::super::scroll_container::tests::{heard, listen, scrolled};
  use super::super::scroll_container::{
    SCROLL_TO_LOWER_EDGE_EVENT, SCROLL_TO_LOWER_EVENT, SCROLL_TO_UPPER_EDGE_EVENT,
    SCROLL_TO_UPPER_EVENT,
  };
  use super::super::test_support::{
    TestDocument as _, child, display, document, element_under, fields_heard, overflow, style_of,
    with_component_events, with_config,
  };
  use super::super::{ComponentEvents, Field, InvalidParams, LynxDocument, PageConfig};
  use super::{
    CELL_TAG, LIST_TAG, ListTargets, SNAP_EVENT, ScrollContainerInfo, VisibleCell,
    scroll_container_info, visible_cells,
  };

  #[test]
  fn a_list_and_its_cells_write_their_default_roles() {
    super::super::accessibility::assert_default_role(LIST_TAG, "list");
    super::super::accessibility::assert_default_role(CELL_TAG, "listitem");
  }

  fn scroll_to_position(
    document: &mut LynxDocument,
    list: NodeId,
    params: &str,
  ) -> Result<(), InvalidParams> {
    super::scroll_to_position(document, list, params, &ListTargets::default())
  }

  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

  fn list_page(style: &str) -> (LynxDocument, NodeId) {
    let mut document = document();
    assert_eq!(
      document.register_fonts_as(crate::link::FontBlob::from_static(AHEM), "Ahem"),
      1
    );
    let list = child(&mut document, "list", style);
    (document, list)
  }

  fn cell(document: &mut LynxDocument, list: NodeId, style: &str) -> NodeId {
    element_under(document, list, "list-item", style)
  }

  fn labelled_cell(document: &mut LynxDocument, list: NodeId) -> (NodeId, NodeId) {
    let cell = cell(document, list, "");
    let label = element_under(document, cell, "text", "");
    let run = element_under(document, label, "raw-text", "");
    document.set_attribute(run, "text", "x");
    (cell, label)
  }

  fn rect(document: &LynxDocument, element: NodeId) -> (f32, f32, f32, f32) {
    let layout = document.rounded_layout(element).expect("a live element");
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn set_attribute(document: &mut LynxDocument, element: NodeId, name: &str, value: Option<&str>) {
    if let Some(value) = value {
      document.set_attribute(element, name, value);
    } else {
      document.remove_attribute(element, name);
    }
  }

  #[test]
  fn a_list_scrolls_one_axis_and_clips_the_other() {
    let mut document = document();
    let vertical = child(&mut document, "list", "");
    let horizontal = child(&mut document, "list", "");
    document.set_attribute(horizontal, "scroll-orientation", "horizontal");
    document.layout();

    let style = style_of(&document, vertical);
    assert_eq!(
      (*style.get_overflow_x(), *style.get_overflow_y()),
      (Overflow::Hidden, Overflow::Scroll),
      "the clipped axis computes to `hidden` beside a scrolling one"
    );
    assert_eq!(*style.get_flex_direction(), flex_direction::T::Column);
    assert_eq!(*style.get_linear_direction(), linear_direction::T::Column);

    let style = style_of(&document, horizontal);
    assert_eq!(
      (*style.get_overflow_x(), *style.get_overflow_y()),
      (Overflow::Scroll, Overflow::Hidden)
    );
    assert_eq!(*style.get_flex_direction(), flex_direction::T::Row);
    assert_eq!(*style.get_linear_direction(), linear_direction::T::Row);
  }

  #[test]
  fn enable_scroll_false_leaves_a_list_only_script_can_move() {
    let mut document = document();
    let vertical = child(&mut document, "list", "");
    let horizontal = child(&mut document, "list", "");
    document.set_attribute(vertical, "enable-scroll", "false");
    document.set_attribute(horizontal, "scroll-orientation", "horizontal");
    document.set_attribute(horizontal, "enable-scroll", "false");
    document.layout();

    for list in [vertical, horizontal] {
      assert_eq!(
        overflow(&document, list),
        (Overflow::Hidden, Overflow::Hidden),
        "neither axis is `scroll` any more, so no drag reaches either"
      );
    }
  }

  #[test]
  fn a_list_lays_its_cells_out_along_the_axis_it_scrolls() {
    for horizontal in [false, true] {
      let (mut document, list) = list_page("width: 100px; height: 100px; border: 10px solid");
      if horizontal {
        document.set_attribute(list, "scroll-orientation", "horizontal");
      }
      let cells: Vec<_> = (0..2)
        .map(|_| cell(&mut document, list, "width: 30px; height: 30px"))
        .collect();
      document.layout();

      assert_eq!(
        rect(&document, list),
        (0.0, 0.0, 100.0, 100.0),
        "border-box sizing puts the border inside the declared size"
      );
      let offsets: Vec<_> = cells
        .iter()
        .map(|cell| {
          let (x, y, width, height) = rect(&document, *cell);
          assert_eq!((width, height), (30.0, 30.0));
          (x, y)
        })
        .collect();
      let stacked = if horizontal {
        [(10.0, 10.0), (40.0, 10.0)]
      } else {
        [(10.0, 10.0), (10.0, 40.0)]
      };
      assert_eq!(offsets, stacked, "horizontal={horizontal}");
    }
  }

  const CELLS: usize = 40;
  const CELL_HEIGHT: f32 = 20.0;
  const CELLS_EXTENT: f32 = 800.0;

  fn virtualized_list() -> (LynxDocument, NodeId, Vec<(NodeId, NodeId)>) {
    let (mut document, list) = list_page(
      "width: 200px; height: 200px; font-family: Ahem; font-size: 20px; line-height: 20px",
    );
    let cells = (0..CELLS)
      .map(|_| {
        let (cell, label) = labelled_cell(&mut document, list);
        set_attribute(
          &mut document,
          cell,
          "estimated-main-axis-size-px",
          Some("20"),
        );
        (cell, label)
      })
      .collect();
    (document, list, cells)
  }

  #[test]
  fn a_cell_past_the_window_skips_its_contents_and_stands_at_its_estimate() {
    let (mut document, list, cells) = virtualized_list();
    document.layout_with_relevance();

    let (head, head_label) = cells[0];
    assert!(
      document.paragraph_size(head_label).is_some(),
      "the first cell is inside the window, so its label is shaped",
    );
    assert_eq!(rect(&document, head), (0.0, 0.0, 200.0, CELL_HEIGHT));

    let (tail, tail_label) = cells[CELLS - 1];
    assert!(
      document.paragraph_size(tail_label).is_none(),
      "the last cell is far past the encode window, so nothing inside it laid out",
    );
    assert_eq!(
      rect(&document, tail),
      (0.0, CELLS_EXTENT - CELL_HEIGHT, 200.0, CELL_HEIGHT),
      "a skipped cell still has the box its estimate names",
    );

    document.scroll_to(list, Vector2D::new(0.0, CELLS_EXTENT));
    document.layout_with_relevance();
    assert!(
      document.paragraph_size(tail_label).is_some(),
      "the reveal shapes the label the skip threw away",
    );
  }

  #[test]
  fn a_remembered_cell_size_takes_precedence_over_a_changed_estimate() {
    let (mut document, list, cells) = virtualized_list();
    let (head, label) = cells[0];
    document.layout_with_relevance();
    assert_eq!(rect(&document, head).3, CELL_HEIGHT);

    document.scroll_to(list, Vector2D::new(0.0, CELLS_EXTENT));
    document.layout_with_relevance();
    assert!(
      document.paragraph_size(label).is_none(),
      "the head now skips"
    );
    document.set_attribute(head, "estimated-main-axis-size-px", "120");
    document.layout_with_relevance();
    assert_eq!(
      rect(&document, head).3,
      CELL_HEIGHT,
      "a skipped cell retains the size it measured while visible",
    );
  }

  #[test]
  fn a_non_recyclable_cell_never_skips() {
    let (mut document, _list, cells) = virtualized_list();
    let (tail, tail_label) = cells[CELLS - 1];
    document.set_attribute(tail, "recyclable", "false");
    document.layout_with_relevance();

    assert_eq!(
      value(&document, tail, "content-visibility"),
      "visible",
      "the opt-out is a cascade fact, not a component one",
    );
    assert_eq!(value(&document, tail, "contain"), "none");
    assert!(
      document.paragraph_size(tail_label).is_some(),
      "a non-recyclable cell lays its contents out wherever it stands",
    );
  }

  #[test]
  fn the_cell_estimate_falls_back_to_one_scrollport_of_its_list() {
    let (mut document, list) = list_page("width: 300px; height: 200px");
    let bare = cell(&mut document, list, "");
    let estimated = cell(&mut document, list, "");
    set_attribute(
      &mut document,
      estimated,
      "estimated-main-axis-size-px",
      Some("42"),
    );
    document.layout();

    assert_eq!(
      value(&document, bare, "contain-intrinsic-height"),
      "auto 200px",
      "100cqh is the list's own content box, because the list is a size query container",
    );
    assert_eq!(
      value(&document, bare, "contain-intrinsic-width"),
      "none",
      "the cross axis has no estimate at all",
    );
    assert_eq!(
      rect(&document, estimated).3,
      42.0,
      "the attribute outranks the fallback",
    );

    set_attribute(
      &mut document,
      estimated,
      "estimated-main-axis-size-px",
      None,
    );
    document.layout();
    assert_eq!(
      rect(&document, estimated).3,
      200.0,
      "removing the attribute restores the scrollport fallback",
    );
  }

  #[test]
  fn a_horizontal_lists_cell_estimates_along_the_inline_axis() {
    let (mut document, list) = list_page("width: 300px; height: 200px");
    document.set_attribute(list, "scroll-orientation", "horizontal");
    let bare = cell(&mut document, list, "");
    let estimated = cell(&mut document, list, "");
    set_attribute(
      &mut document,
      estimated,
      "estimated-main-axis-size-px",
      Some("42"),
    );
    document.layout();

    assert_eq!(
      value(&document, bare, "contain-intrinsic-width"),
      "auto 300px"
    );
    assert_eq!(value(&document, bare, "contain-intrinsic-height"), "none");
    assert_eq!(rect(&document, estimated).2, 42.0);
  }

  #[test]
  fn a_lazy_lists_built_cells_carry_no_estimate_and_its_placeholders_anchor_nothing() {
    let (mut document, lazy) = list_page("width: 300px; height: 200px");
    document.set_attribute(lazy, "l-lazy-cells", "");
    let placeholder = cell(&mut document, lazy, "");
    document.set_attribute(placeholder, "l-list-placeholder", "");
    let built = cell(&mut document, lazy, "");
    element_under(&mut document, built, "view", "height: 20px");
    let empty_built = cell(&mut document, lazy, "");
    let wrapper = element_under(&mut document, lazy, "wrapper", "");
    let wrapped_empty_built = cell(&mut document, wrapper, "");
    let wrapped_placeholder = cell(&mut document, wrapper, "");
    document.set_attribute(wrapped_placeholder, "l-list-placeholder", "");
    let eager = child(&mut document, "list", "width: 300px; height: 200px");
    let card_cell = cell(&mut document, eager, "");
    element_under(&mut document, card_cell, "view", "height: 20px");
    let horizontal = child(&mut document, "list", "width: 300px; height: 200px");
    document.set_attribute(horizontal, "scroll-orientation", "horizontal");
    document.set_attribute(horizontal, "l-lazy-cells", "");
    let built_across = cell(&mut document, horizontal, "");
    element_under(&mut document, built_across, "view", "width: 20px");
    let empty_built_across = cell(&mut document, horizontal, "");
    document.layout();

    assert_eq!(
      value(&document, placeholder, "contain-intrinsic-height"),
      "auto 200px"
    );
    assert_eq!(value(&document, placeholder, "overflow-anchor"), "none");
    assert_eq!(
      value(&document, wrapped_placeholder, "contain-intrinsic-height"),
      "auto 200px"
    );
    assert_eq!(
      value(&document, wrapped_placeholder, "overflow-anchor"),
      "none"
    );
    assert_eq!(
      value(&document, built, "contain-intrinsic-height"),
      "auto none",
      "a built cell is laid out at its own size before it can skip",
    );
    assert_eq!(value(&document, built, "overflow-anchor"), "auto");
    assert_eq!(
      value(&document, empty_built, "contain-intrinsic-height"),
      "auto none",
      "an empty hydrated cell must not snap back to 100cqh or its estimate",
    );
    assert_eq!(value(&document, empty_built, "overflow-anchor"), "auto");
    assert_eq!(
      value(&document, wrapped_empty_built, "contain-intrinsic-height"),
      "auto none",
    );
    assert_eq!(
      value(&document, wrapped_empty_built, "overflow-anchor"),
      "auto"
    );
    assert_eq!(
      value(&document, card_cell, "contain-intrinsic-height"),
      "auto 200px",
      "a list whose cells a card appends keeps the estimate",
    );
    assert_eq!(value(&document, card_cell, "overflow-anchor"), "auto");
    assert_eq!(
      value(&document, built_across, "contain-intrinsic-width"),
      "auto none"
    );
    assert_eq!(
      value(&document, built_across, "contain-intrinsic-height"),
      "none"
    );
    assert_eq!(
      value(&document, empty_built_across, "contain-intrinsic-width"),
      "auto none"
    );
    for size_contained in [placeholder, wrapped_placeholder] {
      assert_eq!(
        value(&document, size_contained, "contain"),
        "size layout paint"
      );
    }
    for built in [built, empty_built, wrapped_empty_built, card_cell] {
      assert_eq!(value(&document, built, "contain"), "layout paint");
    }
  }

  #[test]
  fn a_revealed_placeholder_keeps_its_estimate_so_the_region_reveals_no_further() {
    const ESTIMATE: f32 = 50.0;
    for horizontal in [false, true] {
      let (mut document, list) = list_page("width: 200px; height: 200px");
      document.set_attribute(list, "l-lazy-cells", "");
      if horizontal {
        document.set_attribute(list, "scroll-orientation", "horizontal");
      }
      let placeholders: Vec<_> = (0..20)
        .map(|_| {
          let placeholder = cell(&mut document, list, "");
          document.set_attribute(placeholder, "l-list-placeholder", "");
          set_attribute(
            &mut document,
            placeholder,
            "estimated-main-axis-size-px",
            Some("50"),
          );
          placeholder
        })
        .collect();
      document.layout_with_relevance();

      let revealed: Vec<_> = document
        .take_content_visibility_changes()
        .into_iter()
        .map(|change| {
          assert!(!change.skipped, "horizontal={horizontal}");
          placeholders
            .iter()
            .position(|&placeholder| placeholder == change.node)
            .expect("only placeholders change")
        })
        .collect();
      assert_eq!(
        revealed,
        (0..=8).collect::<Vec<_>>(),
        "horizontal={horizontal}: the scrollport and one more reach 400px, \
                 and no revealed placeholder lays out at 0, so none after them enter the region",
      );
      for (index, &placeholder) in placeholders.iter().enumerate() {
        #[expect(clippy::cast_precision_loss, reason = "an index below 20")]
        let start = ESTIMATE * index as f32;
        let expected = if horizontal {
          (start, 0.0, ESTIMATE, 200.0)
        } else {
          (0.0, start, 200.0, ESTIMATE)
        };
        assert_eq!(
          rect(&document, placeholder),
          expected,
          "horizontal={horizontal}: placeholder {index}, revealed or not",
        );
      }
    }
  }

  #[test]
  fn placeholders_are_size_contained_only_under_a_list_not_marked_unanswered() {
    let (mut document, unanswered) = list_page("width: 200px; height: 200px");
    let waiting = child(&mut document, "list", "width: 200px; height: 200px");
    let placeholder = |document: &mut LynxDocument, parent: NodeId| {
      let placeholder = cell(document, parent, "");
      document.set_attribute(placeholder, "l-list-placeholder", "");
      document.set_attribute(placeholder, "estimated-main-axis-size-px", "50");
      placeholder
    };
    let [unanswered_cells, waiting_cells] = [unanswered, waiting].map(|list| {
      document.set_attribute(list, "l-lazy-cells", "");
      let direct = placeholder(&mut document, list);
      let wrapper = element_under(&mut document, list, "wrapper", "");
      [direct, placeholder(&mut document, wrapper)]
    });
    let placeholders = [unanswered_cells, waiting_cells].concat();
    document.layout_with_relevance();
    for &placeholder in &placeholders {
      assert_eq!(
        value(&document, placeholder, "contain"),
        "size layout paint"
      );
    }
    let revealed: Vec<_> = document
      .take_content_visibility_changes()
      .into_iter()
      .filter(|change| !change.skipped)
      .map(|change| change.node)
      .collect();
    assert!(
      placeholders.iter().all(|p| revealed.contains(p)),
      "every placeholder is revealed"
    );

    document.set_attribute(unanswered, "l-list-unanswered", "");
    document.layout_with_relevance();
    for (cells, contain) in [
      (unanswered_cells, "layout paint"),
      (waiting_cells, "size layout paint"),
    ] {
      for placeholder in cells {
        assert_eq!(value(&document, placeholder, "contain"), contain);
        assert_eq!(value(&document, placeholder, "overflow-anchor"), "none");
      }
    }
    assert_eq!(
      [unanswered_cells, waiting_cells].map(|cells| cells.map(|p| rect(&document, p))),
      [
        [(0.0, 0.0, 200.0, 0.0), (0.0, 0.0, 200.0, 0.0)],
        [(0.0, 0.0, 200.0, 50.0), (0.0, 50.0, 200.0, 50.0)],
      ],
      "a revealed placeholder collapses under the marked list, direct or wrapped, and \
             keeps its estimate under the other",
    );
  }

  #[test]
  fn only_a_cell_or_a_wrapper_generates_a_box_inside_a_list() {
    let (mut document, list) = list_page("width: 200px; height: 200px");
    let view = element_under(&mut document, list, "view", "");
    let image = element_under(&mut document, list, "image", "");
    let wrapper = element_under(&mut document, list, "wrapper", "");
    let nested = element_under(&mut document, wrapper, "list-item", "height: 30px");
    let plain = cell(&mut document, list, "height: 30px");
    document.layout();

    assert_eq!(display(&document, view), Display::None);
    assert_eq!(display(&document, image), Display::None);
    assert_eq!(
      display(&document, wrapper),
      Display::Contents,
      "a wrapper is exempt, or every ReactLynx cell would vanish with it",
    );
    assert_eq!(rect(&document, nested), (0.0, 0.0, 200.0, 30.0));
    assert_eq!(
      rect(&document, plain),
      (0.0, 30.0, 200.0, 30.0),
      "a hidden child takes no space, so the two cells are adjacent",
    );
  }

  #[test]
  fn a_list_lays_out_by_list_type_whatever_display_it_computes() {
    for (linear, list_type, style, placed) in [
      (
        true,
        None,
        "display: flex; flex-direction: row",
        [(0.0, 0.0), (0.0, 50.0)],
      ),
      (true, None, "display: relative", [(0.0, 0.0), (0.0, 50.0)]),
      (false, None, "", [(0.0, 0.0), (0.0, 50.0)]),
      (false, Some("flow"), "", [(0.0, 0.0), (100.0, 0.0)]),
    ] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      });
      let list = child(
        &mut document,
        LIST_TAG,
        &format!("width: 200px; height: 400px; {style}"),
      );
      if let Some(list_type) = list_type {
        document.set_attribute(list, "list-type", list_type);
        document.set_attribute(list, "span-count", "2");
      }
      let cells = [0, 1].map(|_| cell(&mut document, list, "height: 50px"));
      document.layout_with_relevance();

      let origins = cells.map(|cell| {
        let (x, y, _, _) = rect(&document, cell);
        (x, y)
      });
      assert_eq!(
        origins, placed,
        "defaultDisplayLinear {linear}, list-type {list_type:?}: {style}"
      );
    }
  }

  #[test]
  fn flow_places_cells_in_span_count_columns() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    document.set_attribute(list, "list-type", "flow");
    set_attribute(&mut document, list, "span-count", Some("2"));
    let cells: Vec<_> = (0..5)
      .map(|_| cell(&mut document, list, "height: 50px"))
      .collect();
    document.set_attribute(cells[2], "full-span", "true");
    set_attribute(
      &mut document,
      cells[2],
      "estimated-main-axis-size-px",
      Some("50"),
    );
    document.set_attribute(cells[3], "full-span", "false");
    document.layout_with_relevance();

    assert_eq!(display(&document, list), Display::Grid);
    assert_eq!(rect(&document, cells[0]), (0.0, 0.0, 100.0, 50.0));
    assert_eq!(rect(&document, cells[1]), (100.0, 0.0, 100.0, 50.0));
    assert_eq!(
      rect(&document, cells[2]),
      (0.0, 50.0, 200.0, 50.0),
      "`full-span` spans every column",
    );
    assert_eq!(
      rect(&document, cells[3]),
      (0.0, 100.0, 100.0, 50.0),
      "`full-span=\"false\"` is the string ReactLynx sends for `false`, \
             so it must not be matched as a presence",
    );
    assert_eq!(rect(&document, cells[4]), (100.0, 100.0, 100.0, 50.0));
  }

  #[test]
  fn the_span_count_default_is_one_lane() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    document.set_attribute(list, "list-type", "flow");
    let cells: Vec<_> = (0..2)
      .map(|_| cell(&mut document, list, "height: 50px"))
      .collect();
    document.layout_with_relevance();

    assert_eq!(
      value(&document, list, "grid-template-columns"),
      "repeat(1, 1fr)",
      "the substituted count reaches the computed track list",
    );
    assert_eq!(rect(&document, cells[0]), (0.0, 0.0, 200.0, 50.0));
    assert_eq!(rect(&document, cells[1]), (0.0, 50.0, 200.0, 50.0));
  }

  #[test]
  fn waterfall_stacks_each_cell_into_the_shortest_lane() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    document.set_attribute(list, "list-type", "waterfall");
    set_attribute(&mut document, list, "span-count", Some("2"));
    let cells: Vec<_> = [30.0_f32, 50.0, 10.0, 25.0]
      .into_iter()
      .map(|height| cell(&mut document, list, &format!("height: {height}px")))
      .collect();
    document.layout_with_relevance();

    assert_eq!(display(&document, list), Display::GridLanes);
    assert_eq!(rect(&document, cells[0]), (0.0, 0.0, 100.0, 30.0));
    assert_eq!(rect(&document, cells[1]), (100.0, 0.0, 100.0, 50.0));
    assert_eq!(
      rect(&document, cells[2]),
      (0.0, 30.0, 100.0, 10.0),
      "the first lane is 30 tall against the second's 50",
    );
    assert_eq!(
      rect(&document, cells[3]),
      (0.0, 40.0, 100.0, 25.0),
      "and still the shorter of the two at 40",
    );
  }

  #[test]
  fn a_full_span_waterfall_cell_levels_every_lane() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    document.set_attribute(list, "list-type", "waterfall");
    set_attribute(&mut document, list, "span-count", Some("2"));
    let cells: Vec<_> = [30.0_f32, 50.0, 20.0, 15.0]
      .into_iter()
      .map(|height| cell(&mut document, list, &format!("height: {height}px")))
      .collect();
    document.set_attribute(cells[2], "full-span", "true");
    document.layout_with_relevance();

    assert_eq!(rect(&document, cells[0]), (0.0, 0.0, 100.0, 30.0));
    assert_eq!(rect(&document, cells[1]), (100.0, 0.0, 100.0, 50.0));
    assert_eq!(rect(&document, cells[2]), (0.0, 50.0, 200.0, 20.0));
    assert_eq!(rect(&document, cells[3]), (0.0, 70.0, 100.0, 15.0));
  }

  #[test]
  fn a_horizontal_list_type_puts_its_tracks_on_the_block_axis() {
    for list_type in ["flow", "waterfall"] {
      let (mut document, list) = list_page("width: 400px; height: 200px");
      document.set_attribute(list, "list-type", list_type);
      document.set_attribute(list, "scroll-orientation", "horizontal");
      set_attribute(&mut document, list, "span-count", Some("2"));
      let cells: Vec<_> = (0..4)
        .map(|_| cell(&mut document, list, "width: 40px"))
        .collect();
      document.layout_with_relevance();

      assert_eq!(
        value(&document, list, "grid-template-columns"),
        "none",
        "{list_type}: otherwise grid-lanes would carry the tracks inline",
      );
      let rows = if list_type == "flow" {
        "repeat(2, 1fr)"
      } else {
        "repeat(2, minmax(0px, 1fr))"
      };
      assert_eq!(
        value(&document, list, "grid-template-rows"),
        rows,
        "{list_type}"
      );
      let first = rect(&document, cells[0]);
      let second = rect(&document, cells[1]);
      assert_eq!(
        first.0, 0.0,
        "{list_type}: the first cell starts at the left"
      );
      assert_eq!(
        second.0, 0.0,
        "{list_type}: the second is in the second row"
      );
      assert!(second.1 > 0.0, "{list_type}: rows, not columns");
      assert_eq!(
        rect(&document, cells[2]).0,
        40.0,
        "{list_type}: the third cell is one column along",
      );
      assert_eq!(rect(&document, cells[3]).0, 40.0, "{list_type}");
    }
  }

  #[test]
  fn span_count_and_column_count_both_map_to_the_lane_count() {
    for name in ["span-count", "column-count"] {
      let (mut document, list) = list_page("width: 200px; height: 400px");
      document.set_attribute(list, "list-type", "flow");
      for (written, expected) in [
        ("3", "3"),
        ("2.0", "1"),
        ("+4px", "1"),
        ("2.5", "1"),
        ("calc(2)", "1"),
        ("2 trailing", "1"),
        ("0", "1"),
        ("-1", "1"),
        ("", "1"),
        ("auto", "1"),
      ] {
        set_attribute(&mut document, list, name, Some(written));
        document.layout();
        assert_eq!(
          value(&document, list, "grid-template-columns"),
          format!("repeat({expected}, 1fr)"),
          "{name}=\"{written}\"",
        );
      }

      set_attribute(&mut document, list, name, None);
      document.layout();
      assert_eq!(
        value(&document, list, "grid-template-columns"),
        "repeat(1, 1fr)",
        "{name}: removal restores the default",
      );
    }
  }

  #[test]
  fn sticky_offset_maps_to_a_pixel_length() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    let probe = cell(&mut document, list, "");

    set_attribute(&mut document, list, "sticky-offset", Some("12"));
    document.layout();
    assert_eq!(
      value(&document, probe, "--list-item-sticky-offset"),
      "12px",
      "the offset is written on the list and inherits to its cells",
    );

    set_attribute(&mut document, list, "sticky-offset", Some("nope"));
    document.layout();
    assert_eq!(
      value(&document, probe, "--list-item-sticky-offset"),
      "0px",
      "an unusable value uses the UA default",
    );

    set_attribute(&mut document, list, "sticky-offset", Some("7.5"));
    document.layout();
    assert_eq!(
      value(&document, probe, "--list-item-sticky-offset"),
      "7.5px"
    );

    set_attribute(&mut document, list, "sticky-offset", None);
    document.layout();
    assert_eq!(value(&document, probe, "--list-item-sticky-offset"), "0px");
  }

  #[test]
  fn span_count_precedes_column_count_independently_of_mutation_order() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    document.set_attribute(list, "list-type", "flow");
    for (name, input, expected) in [
      ("span-count", Some("2"), "2"),
      ("column-count", Some("3"), "2"),
      ("span-count", None, "3"),
      ("span-count", Some("4"), "4"),
      ("span-count", Some("bad"), "3"),
      ("span-count", Some("0"), "1"),
      ("column-count", None, "1"),
      ("span-count", None, "1"),
    ] {
      set_attribute(&mut document, list, name, input);
      document.layout();
      assert_eq!(
        value(&document, list, "grid-template-columns"),
        format!("repeat({expected}, 1fr)"),
        "{name}={input:?}",
      );
    }
  }

  #[test]
  fn sticky_offsets_require_numbers_and_ignore_negatives() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    let cell = cell(&mut document, list, "");
    document.set_attribute(list, "sticky", "true");
    document.set_attribute(cell, "sticky-top", "true");
    for (input, expected) in [
      (Some("12.5"), "12.5px"),
      (Some("-5"), "0px"),
      (Some("12px"), "0px"),
      (Some("12 trailing"), "0px"),
      (Some("calc(12)"), "0px"),
      (Some("7"), "7px"),
      (None, "0px"),
    ] {
      set_attribute(&mut document, list, "sticky-offset", input);
      document.layout();
      assert_eq!(value(&document, cell, "top"), expected, "{input:?}");
    }
  }

  fn insets(document: &LynxDocument, cell: NodeId) -> [String; 5] {
    ["position", "top", "bottom", "left", "right"].map(|name| value(document, cell, name))
  }

  #[test]
  fn a_cell_is_sticky_only_in_a_list_with_sticky_true() {
    let (mut document, list) = list_page("width: 200px; height: 400px");
    let top = cell(&mut document, list, "");
    let bottom = cell(&mut document, list, "");
    document.set_attribute(top, "sticky-top", "true");
    document.set_attribute(bottom, "sticky-bottom", "true");
    set_attribute(&mut document, list, "sticky-offset", Some("6"));
    for written in [None, Some("false"), Some("")] {
      set_attribute(&mut document, list, "sticky", written);
      document.layout();
      for cell in [top, bottom] {
        assert_eq!(
          value(&document, cell, "position"),
          "relative",
          "{written:?}"
        );
        assert_eq!(value(&document, cell, "z-index"), "auto", "{written:?}");
      }
    }

    document.set_attribute(list, "sticky", "true");
    document.layout();
    assert_eq!(
      insets(&document, top),
      ["sticky", "6px", "auto", "auto", "auto"]
    );
    assert_eq!(
      insets(&document, bottom),
      ["sticky", "auto", "6px", "auto", "auto"]
    );
    assert_eq!(value(&document, bottom, "z-index"), "1");

    document.set_attribute(top, "sticky-top", "false");
    document.layout();
    assert_eq!(
      value(&document, top, "position"),
      "relative",
      "a cell attribute is matched by its value"
    );
  }

  #[test]
  fn a_horizontal_sticky_list_insets_its_cells_along_x() {
    let (mut document, list) = list_page("width: 400px; height: 200px");
    document.set_attribute(list, "scroll-orientation", "horizontal");
    document.set_attribute(list, "sticky", "true");
    set_attribute(&mut document, list, "sticky-offset", Some("4"));
    let top = cell(&mut document, list, "");
    let wrapper = element_under(&mut document, list, "wrapper", "");
    let bottom = cell(&mut document, wrapper, "");
    document.set_attribute(top, "sticky-top", "true");
    document.set_attribute(bottom, "sticky-bottom", "true");
    document.layout();
    assert_eq!(
      insets(&document, top),
      ["sticky", "auto", "auto", "4px", "auto"]
    );
    assert_eq!(
      insets(&document, bottom),
      ["sticky", "auto", "auto", "auto", "4px"],
      "a cell inside a `wrapper` takes the inset too"
    );
  }

  #[test]
  fn item_snap_snaps_the_list_to_the_start_of_each_cell() {
    for horizontal in [false, true] {
      let (mut document, list) = list_page("width: 200px; height: 200px");
      if horizontal {
        document.set_attribute(list, "scroll-orientation", "horizontal");
      }
      let direct = cell(&mut document, list, "");
      let wrapper = element_under(&mut document, list, "wrapper", "");
      let inner = cell(&mut document, wrapper, "");
      document.layout();
      assert_eq!(value(&document, list, "scroll-snap-type"), "none");
      assert_eq!(value(&document, direct, "scroll-snap-align"), "none");

      document.set_attribute(list, "item-snap", "");
      document.layout();
      let axis = if horizontal { "x" } else { "y" };
      assert_eq!(
        value(&document, list, "scroll-snap-type"),
        format!("{axis} mandatory")
      );
      assert_eq!(value(&document, list, "scroll-snap-stop"), "always");
      for cell in [direct, inner] {
        assert_eq!(value(&document, cell, "scroll-snap-align"), "start");
      }
    }
  }

  #[test]
  fn paging_enabled_makes_the_list_a_mandatory_snap_container() {
    for horizontal in [false, true] {
      let (mut document, list) = list_page("width: 200px; height: 200px");
      if horizontal {
        document.set_attribute(list, "scroll-orientation", "horizontal");
      }
      let cell = cell(&mut document, list, "");
      let axis = if horizontal { "x" } else { "y" };
      for (written, expected) in [
        (Some(""), format!("{axis} mandatory")),
        (Some("true"), format!("{axis} mandatory")),
        (Some("false"), "none".to_owned()),
        (None, "none".to_owned()),
      ] {
        set_attribute(&mut document, list, "paging-enabled", written);
        document.layout();
        assert_eq!(
          value(&document, list, "scroll-snap-type"),
          expected,
          "{written:?}"
        );
        assert_eq!(
          value(&document, cell, "scroll-snap-align"),
          "none",
          "only `item-snap` aligns the cells"
        );
      }
    }
  }

  #[test]
  fn cell_estimates_use_numbers_and_a_css_scrollport_fallback() {
    for horizontal in [false, true] {
      let (mut document, list) = list_page("width: 300px; height: 200px");
      if horizontal {
        document.set_attribute(list, "scroll-orientation", "horizontal");
      }
      let cell = cell(&mut document, list, "");
      let fallback: f32 = if horizontal { 300.0 } else { 200.0 };
      for (written, expected) in [
        (Some("120"), 120.0),
        (Some("120.5"), 120.5),
        (Some("1e2"), 100.0),
        (Some("0"), 0.0),
        (Some(""), fallback),
        (Some("12px"), fallback),
        (Some("calc(12)"), fallback),
        (Some("42"), 42.0),
        (None, fallback),
      ] {
        set_attribute(&mut document, cell, "estimated-main-axis-size-px", written);
        document.layout();
        let size = document.rounded_layout(cell).unwrap().size;
        assert_eq!(
          if horizontal { size.width } else { size.height },
          expected.round(),
          "horizontal={horizontal}, estimate={written:?}",
        );
      }
    }
  }

  #[test]
  fn list_attribute_rules_are_scoped_to_their_tags() {
    let (mut document, list) = list_page("width: 200px; height: 200px");
    document.set_attribute(list, "list-type", "flow");
    let cell = cell(&mut document, list, "");

    set_attribute(
      &mut document,
      list,
      "estimated-main-axis-size-px",
      Some("120"),
    );
    for name in ["span-count", "column-count", "sticky-offset"] {
      set_attribute(&mut document, cell, name, Some("2"));
    }
    let untouched = self::cell(&mut document, list, "");
    set_attribute(&mut document, cell, "list-type", Some("waterfall"));
    document.layout();

    assert_eq!(
      value(&document, cell, "contain-intrinsic-height"),
      "auto 200px",
      "a cell estimate written on the list is not the cell's own, and \
             the scrollport fallback stands",
    );
    assert_eq!(
      value(&document, list, "grid-template-columns"),
      "repeat(1, 1fr)",
      "a lane count written on a cell never reaches the list",
    );
    assert_eq!(
      value(&document, cell, "--list-item-sticky-offset"),
      "0px",
      "and a sticky offset written on a cell writes nothing, so the \
             list's inherited default stands",
    );
    assert_eq!(
      display(&document, cell),
      display(&document, untouched),
      "`list-type` selects a layout mode on a list, and nothing on a cell",
    );
  }

  const SIZES: [f32; 6] = [100.0, 80.0, 40.0, 80.0, 70.0, 100.0];

  fn methods_list(attribute: Option<(&str, &str)>) -> (LynxDocument, NodeId, Vec<NodeId>) {
    let (mut document, list) = list_page("width: 200px; height: 200px; border: 10px solid");
    if let Some((name, value)) = attribute {
      document.set_attribute(list, name, value);
    }
    let horizontal = attribute == Some(("scroll-orientation", "horizontal"));
    let cells = SIZES
      .iter()
      .map(|size| {
        let style = if horizontal {
          format!("width: {size}px")
        } else {
          format!("height: {size}px")
        };
        cell(&mut document, list, &style)
      })
      .collect();
    document.layout();
    (document, list, cells)
  }

  fn invoke(document: &mut LynxDocument, list: NodeId, name: &str, params: &str) -> MethodOutcome {
    document.invoke_element_method(list, MethodCall { name, params })
  }

  fn carried(document: &mut LynxDocument, list: NodeId) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    document.layout_with_relevance();
    document.requested_scroll(list)
  }

  #[test]
  fn the_layout_the_method_tests_assume() {
    let (document, list, _) = methods_list(None);
    let scroll_box = document.scroll_box(list).expect("a scroll container");
    assert_eq!(scroll_box.scrollport, Size2D::new(180.0, 180.0));
    assert_eq!(scroll_box.max_offset(), Vector2D::new(0.0, 290.0));
    let (document, list, _) = methods_list(Some(("scroll-orientation", "horizontal")));
    let scroll_box = document.scroll_box(list).expect("a scroll container");
    assert_eq!(scroll_box.max_offset(), Vector2D::new(290.0, 0.0));
  }

  #[test]
  fn a_list_is_a_defined_element() {
    let (document, list, _) = methods_list(None);
    assert!(
      document
        .matches(list, ":defined")
        .expect("a valid selector")
    );
    assert_eq!(LIST_TAG, "list");
  }

  #[test]
  fn scroll_to_position_aligns_the_cell() {
    for (params, expected) in [
      (r#"{"position":2}"#, 180.0),
      (r#"{"position":2,"alignTo":"top"}"#, 180.0),
      (r#"{"position":2,"alignTo":"middle"}"#, 110.0),
      (r#"{"position":2,"alignTo":"bottom"}"#, 40.0),
      (r#"{"position":2,"alignTo":"Bottom"}"#, 180.0),
      (r#"{"position":2,"alignTo":2}"#, 180.0),
      (r#"{"position":3,"alignTo":"middle"}"#, 170.0),
      (r#"{"position":0,"alignTo":"bottom"}"#, 0.0),
      (r#"{"position":5}"#, 290.0),
    ] {
      let (mut document, list, _) = methods_list(None);
      assert_eq!(
        invoke(&mut document, list, "scrollToPosition", params),
        MethodOutcome::Done,
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, expected),
        "{params}"
      );
    }
  }

  #[test]
  fn scroll_to_position_adds_the_offset_after_aligning() {
    for (params, expected) in [
      (r#"{"position":2,"offset":15}"#, 195.0),
      (r#"{"position":2,"offset":"15px"}"#, 195.0),
      (r#"{"position":2,"offset":"15"}"#, 195.0),
      (r#"{"position":2,"offset":-30,"alignTo":"bottom"}"#, 10.0),
      (r#"{"position":4,"offset":1000}"#, 290.0),
    ] {
      let (mut document, list, _) = methods_list(None);
      assert_eq!(
        scroll_to_position(&mut document, list, params),
        Ok(()),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, expected),
        "{params}"
      );
    }
    let (mut document, list, _) = methods_list(None);
    scroll_to_position(&mut document, list, r#"{"position":2,"offset":"10rpx"}"#)
      .expect("valid params");
    let offset = document.scroll_offset(list).y;
    assert!((offset - 185.24).abs() < 1e-3, "{offset}");
  }

  #[test]
  fn an_item_key_that_names_a_cell_wins() {
    for (params, expected) in [
      (r#"{"position":1,"itemKey":"k3"}"#, 220.0),
      (r#"{"index":1,"itemKey":"k3"}"#, 220.0),
      (r#"{"itemKey":"k3"}"#, 220.0),
      (r#"{"itemKey":"k3","position":"not read"}"#, 220.0),
      (r#"{"itemKey":"dup"}"#, 290.0),
      (r#"{"itemKey":"nope","position":1}"#, 100.0),
      (r#"{"itemKey":3,"position":1}"#, 100.0),
    ] {
      let (mut document, list, cells) = methods_list(None);
      document.set_attribute(cells[3], "item-key", "k3");
      document.set_attribute(cells[4], "item-key", "dup");
      document.set_attribute(cells[5], "item-key", "dup");
      assert_eq!(
        scroll_to_position(&mut document, list, params),
        Ok(()),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, expected),
        "the first `dup` starts at 300 and clamps to 290: {params}"
      );
    }
  }

  #[test]
  fn index_is_an_alias_read_before_position_and_truncated() {
    for (params, expected) in [
      (r#"{"index":3}"#, 220.0),
      (r#"{"index":3,"position":1}"#, 220.0),
      (r#"{"position":2.9}"#, 180.0),
      (r#"{"index":3.99}"#, 220.0),
      (r#"{"position":-0.5,"offset":5}"#, 5.0),
    ] {
      let (mut document, list, _) = methods_list(None);
      assert_eq!(
        scroll_to_position(&mut document, list, params),
        Ok(()),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, expected),
        "{params}"
      );
    }
  }

  #[test]
  fn scroll_to_position_refuses_bad_params_and_moves_nothing() {
    for params in [
      r#"{"position":6}"#,
      r#"{"position":-1}"#,
      r#"{"position":1e300}"#,
      r#"{"position":"1"}"#,
      r#"{"position":null}"#,
      r#"{"position":true}"#,
      r#"{"index":"3","position":1}"#,
      r#"{"index":-1,"position":1}"#,
      r#"{"itemKey":"nope"}"#,
      "{}",
      r#"{"offset":10}"#,
      r#"{"position":1,"offset":"abc"}"#,
      r#"{"position":1,"offset":"10vw"}"#,
      r#"{"position":1,"offset":null}"#,
      "null",
      "[1]",
      "1",
      "not json",
    ] {
      let (mut document, list, _) = methods_list(None);
      document.scroll_to(list, Vector2D::new(0.0, 30.0));
      assert_eq!(
        invoke(&mut document, list, "scrollToPosition", params),
        MethodOutcome::Failed(MethodError::InvalidParams),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, 30.0),
        "{params}"
      );
      assert_eq!(document.requested_scroll(list), None, "{params}");
    }
  }

  #[test]
  fn scroll_to_position_is_instant_unless_smooth_is_truthy() {
    for (smooth, behavior) in [
      ("false", ScrollBehavior::Instant),
      ("0", ScrollBehavior::Instant),
      ("true", ScrollBehavior::Smooth),
      ("\"yes\"", ScrollBehavior::Smooth),
    ] {
      let (mut document, list, _) = methods_list(None);
      let params = format!(r#"{{"position":2,"smooth":{smooth}}}"#);
      assert_eq!(
        scroll_to_position(&mut document, list, &params),
        Ok(()),
        "{params}"
      );
      let moved = if behavior == ScrollBehavior::Instant {
        180.0
      } else {
        0.0
      };
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, moved),
        "{params}"
      );
      assert_eq!(
        carried(&mut document, list),
        Some((Vector2D::new(0.0, 180.0), behavior)),
        "{params}"
      );
    }
  }

  #[test]
  fn a_horizontal_list_scrolls_to_a_position_along_x() {
    for (params, expected) in [
      (r#"{"position":2,"alignTo":"middle"}"#, 110.0),
      (r#"{"position":3,"offset":"10px"}"#, 230.0),
      (r#"{"position":5,"alignTo":"bottom"}"#, 290.0),
    ] {
      let (mut document, list, _) = methods_list(Some(("scroll-orientation", "horizontal")));
      assert_eq!(
        scroll_to_position(&mut document, list, params),
        Ok(()),
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(expected, 0.0),
        "{params}"
      );
    }
  }

  #[test]
  fn a_list_the_user_cannot_scroll_still_scrolls_from_script() {
    let (mut document, list, _) = methods_list(Some(("enable-scroll", "false")));
    assert_eq!(
      overflow(&document, list),
      (Overflow::Hidden, Overflow::Hidden)
    );
    assert_eq!(
      invoke(&mut document, list, "scrollToPosition", r#"{"position":2}"#),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(list), Vector2D::new(0.0, 180.0));
    assert_eq!(
      invoke(&mut document, list, "scrollBy", r#"{"offset":50}"#),
      MethodOutcome::Data("1:02:502:501:0".to_owned())
    );
    assert_eq!(document.scroll_offset(list), Vector2D::new(0.0, 230.0));
  }

  #[test]
  fn a_list_with_no_box_moves_nothing_and_reports_zeros() {
    let (mut document, list) = list_page("display: none; width: 200px; height: 200px");
    for _ in 0..3 {
      cell(&mut document, list, "height: 100px");
    }
    document.layout();
    assert_eq!(
      invoke(&mut document, list, "scrollToPosition", r#"{"position":2}"#),
      MethodOutcome::Done
    );
    assert_eq!(
      document.requested_scroll(list),
      None,
      "`scrollToPosition` records nothing"
    );
    assert_eq!(
      invoke(&mut document, list, "scrollToPosition", r#"{"position":3}"#),
      MethodOutcome::Failed(MethodError::InvalidParams),
      "the params are read before the box is looked at"
    );
    assert_eq!(
      invoke(&mut document, list, "scrollBy", r#"{"offset":10}"#),
      MethodOutcome::Data("1:01:02:102:10".to_owned()),
      "consumedX 0, consumedY 0, unconsumedX 10, unconsumedY 10"
    );
    assert_eq!(document.scroll_offset(list), Vector2D::zero());
    document.layout_with_relevance();
    assert_eq!(
      invoke(&mut document, list, "getScrollContainerInfo", "{}"),
      MethodOutcome::Data("1:01:01:01:0".to_owned())
    );
    assert_eq!(
      invoke(&mut document, list, "getVisibleCells", "{}"),
      MethodOutcome::Data("1:0".to_owned())
    );
  }

  #[test]
  fn a_child_with_no_box_moves_nothing() {
    let (mut document, list) = list_page("width: 200px; height: 200px");
    cell(&mut document, list, "height: 100px");
    element_under(&mut document, list, "view", "height: 100px");
    cell(&mut document, list, "display: none");
    cell(&mut document, list, "height: 300px");
    document.layout();
    document.scroll_to(list, Vector2D::new(0.0, 40.0));
    for position in [1, 2] {
      let params = format!(r#"{{"position":{position},"offset":5}}"#);
      assert_eq!(
        invoke(&mut document, list, "scrollToPosition", &params),
        MethodOutcome::Done,
        "{params}"
      );
      assert_eq!(
        document.scroll_offset(list),
        Vector2D::new(0.0, 40.0),
        "{params}"
      );
      assert_eq!(document.requested_scroll(list), None, "{params}");
    }
    assert_eq!(
      scroll_to_position(&mut document, list, r#"{"position":3}"#),
      Ok(())
    );
    assert_eq!(
      document.scroll_offset(list),
      Vector2D::new(0.0, 100.0),
      "the element children are counted, cell or not"
    );
  }

  #[test]
  fn scroll_by_answers_what_it_consumed_up_to_the_end() {
    let (mut document, list, _) = methods_list(None);
    assert_eq!(
      invoke(&mut document, list, "scrollBy", r#"{"offset":200}"#),
      MethodOutcome::Data("1:03:2003:2001:0".to_owned()),
      "consumedX 0, consumedY 200, unconsumedX 200, unconsumedY 0"
    );
    assert_eq!(
      invoke(&mut document, list, "scrollBy", r#"{"offset":200}"#),
      MethodOutcome::Data("1:02:903:2003:110".to_owned()),
      "the range ends at 290: consumedY 90, unconsumedY 110"
    );
    assert_eq!(document.scroll_offset(list), Vector2D::new(0.0, 290.0));
    assert_eq!(
      carried(&mut document, list),
      Some((Vector2D::new(0.0, 290.0), ScrollBehavior::Instant))
    );

    let (mut document, list, _) = methods_list(Some(("scroll-orientation", "horizontal")));
    assert_eq!(
      invoke(&mut document, list, "scrollBy", r#"{"offset":300}"#),
      MethodOutcome::Data("3:2901:02:103:300".to_owned()),
      "consumedX 290, consumedY 0, unconsumedX 10, unconsumedY 300"
    );
    assert_eq!(document.scroll_offset(list), Vector2D::new(290.0, 0.0));
  }

  #[test]
  fn scroll_by_refuses_params_without_a_numeric_offset() {
    for params in ["{}", r#"{"offset":"10"}"#, r#"{"offset":null}"#, "null"] {
      let (mut document, list, _) = methods_list(None);
      assert_eq!(
        invoke(&mut document, list, "scrollBy", params),
        MethodOutcome::Failed(MethodError::InvalidParams),
        "{params}"
      );
      assert_eq!(document.scroll_offset(list), Vector2D::zero(), "{params}");
      assert_eq!(document.requested_scroll(list), None, "{params}");
    }
  }

  #[test]
  fn get_scroll_container_info_answers_the_offset_and_the_scrolling_area() {
    let (mut document, list, _) = methods_list(None);
    assert_eq!(
      scroll_container_info(&document, list),
      ScrollContainerInfo {
        offset: Vector2D::zero(),
        scroll_size: Size2D::new(180.0, 470.0),
      }
    );
    document.scroll_to(list, Vector2D::new(0.0, 100.5));
    assert_eq!(
      invoke(&mut document, list, "getScrollContainerInfo", "not json"),
      MethodOutcome::Data("5:100.51:03:4703:180".to_owned()),
      "scrollTop, scrollLeft, scrollHeight, scrollWidth; params are not read"
    );

    let (mut document, list, _) = methods_list(Some(("scroll-orientation", "horizontal")));
    document.scroll_to(list, Vector2D::new(50.0, 0.0));
    assert_eq!(
      scroll_container_info(&document, list),
      ScrollContainerInfo {
        offset: Vector2D::new(50.0, 0.0),
        scroll_size: Size2D::new(470.0, 180.0),
      }
    );
  }

  fn cells_list() -> (LynxDocument, NodeId) {
    let (mut document, list) = list_page("width: 200px; height: 200px; border: 10px solid");
    for (at, size) in SIZES.iter().enumerate() {
      let cell = cell(&mut document, list, &format!("height: {size}px"));
      match at {
        0 => {
          document.set_attribute(cell, "id", "a,b");
          document.set_attribute(cell, "item-key", "k0");
          element_under(&mut document, list, "view", "height: 50px");
        }
        1 => document.set_attribute(cell, "item-key", ""),
        2 => {
          self::cell(&mut document, list, "display: none");
        }
        _ => {}
      }
    }
    document.layout();
    (document, list)
  }

  fn visible(id: &str, item_key: &str, index: usize, rect: [f32; 4]) -> VisibleCell {
    let [x, y, width, height] = rect;
    VisibleCell {
      id: id.to_owned(),
      item_key: item_key.to_owned(),
      index,
      rect: Rect::new(crate::link::Point2D::new(x, y), Size2D::new(width, height)),
    }
  }

  #[test]
  fn get_visible_cells_reports_the_cells_in_the_scrollport() {
    let (mut document, list) = cells_list();
    assert_eq!(
      visible_cells(&document, list),
      [
        visible("a,b", "k0", 0, [0.0, 0.0, 180.0, 100.0]),
        visible("", "", 1, [0.0, 100.0, 180.0, 80.0]),
      ]
    );
    assert_eq!(
      invoke(&mut document, list, "getVisibleCells", "{}"),
      MethodOutcome::Data("1:23:a,b2:k01:01:01:03:1803:1000:0:1:11:03:1003:1803:180".to_owned()),
      "the count, then id, itemKey, index, left, top, right, bottom per cell"
    );
  }

  #[test]
  fn get_visible_cells_follows_the_scroll_offset() {
    let (mut document, list) = cells_list();
    document.scroll_to(list, Vector2D::new(0.0, 150.0));
    assert_eq!(
      visible_cells(&document, list),
      [
        visible("", "", 1, [0.0, -50.0, 180.0, 80.0]),
        visible("", "", 2, [0.0, 30.0, 180.0, 40.0]),
        visible("", "", 4, [0.0, 70.0, 180.0, 80.0]),
        visible("", "", 5, [0.0, 150.0, 180.0, 70.0]),
      ]
    );
  }

  #[test]
  fn a_horizontal_list_reports_cells_along_x() {
    let (mut document, list, _) = methods_list(Some(("scroll-orientation", "horizontal")));
    assert_eq!(
      visible_cells(&document, list),
      [
        visible("", "", 0, [0.0, 0.0, 100.0, 180.0]),
        visible("", "", 1, [100.0, 0.0, 80.0, 180.0]),
      ]
    );
    document.scroll_to(list, Vector2D::new(250.0, 0.0));
    assert_eq!(
      visible_cells(&document, list),
      [
        visible("", "", 3, [-30.0, 0.0, 80.0, 180.0]),
        visible("", "", 4, [50.0, 0.0, 70.0, 180.0]),
        visible("", "", 5, [120.0, 0.0, 100.0, 180.0]),
      ]
    );
  }

  #[test]
  fn a_cell_that_skips_its_contents_is_still_visible() {
    let (mut document, list, cells) = virtualized_list();
    document.layout_with_relevance();
    document.scroll_to(list, Vector2D::new(0.0, CELLS_EXTENT));
    let (_, tail_label) = cells[CELLS - 1];
    assert!(
      document.paragraph_size(tail_label).is_none(),
      "no render has reached the tail since the scroll"
    );
    let reported = visible_cells(&document, list);
    assert_eq!(reported.len(), 10, "the last 200px of 20px cells");
    assert_eq!(
      reported.last(),
      Some(&visible(
        "",
        "",
        CELLS - 1,
        [0.0, 180.0, 200.0, CELL_HEIGHT]
      ))
    );
  }

  #[test]
  fn auto_scroll_runs_on_the_lists_axis() {
    for (attribute, horizontal) in [
      (None, false),
      (Some(("scroll-orientation", "horizontal")), true),
    ] {
      let (mut document, list, _) = methods_list(attribute);
      assert_eq!(
        invoke(
          &mut document,
          list,
          "autoScroll",
          r#"{"rate":"30px","start":true,"autoStop":false}"#
        ),
        MethodOutcome::Done
      );
      let running = Some((30.0, horizontal, false));
      assert_eq!(document.running_auto_scroll(list), running);
      assert_eq!(
        invoke(&mut document, list, "autoScroll", r#"{"start":true}"#),
        MethodOutcome::Failed(MethodError::InvalidParams),
        "no rate"
      );
      assert_eq!(document.running_auto_scroll(list), running);
    }
  }

  #[test]
  fn methods_not_built_are_not_found() {
    let (mut document, list, _) = methods_list(None);
    for name in [
      "getScrollInfo",
      "selectTab",
      "scrollTo",
      "boundingClientRect",
      "scrollIntoView",
      "",
    ] {
      assert_eq!(
        invoke(&mut document, list, name, r#"{"rate":60,"start":true}"#),
        MethodOutcome::NotFound,
        "{name}"
      );
    }
    assert_eq!(document.requested_scroll(list), None);
  }

  fn edge_list(attributes: &[(&str, &str)]) -> (LynxDocument, ComponentEvents, NodeId) {
    let (mut document, events) = with_component_events(PageConfig::default());
    let list = child(
      &mut document,
      LIST_TAG,
      "width: 200px; height: 200px; border: 10px solid",
    );
    let mut horizontal = false;
    for (name, value) in attributes {
      document.set_attribute(list, name, value);
      horizontal |= (*name, *value) == ("scroll-orientation", "horizontal");
    }
    for size in SIZES {
      let style = if horizontal {
        format!("width: {size}px")
      } else {
        format!("height: {size}px")
      };
      cell(&mut document, list, &style);
    }
    document.layout();
    (document, events, list)
  }

  fn y(offset: f32) -> Vector2D<f32> {
    Vector2D::new(0.0, offset)
  }

  #[test]
  fn a_list_fires_by_the_px_thresholds_as_a_scroll_view_does() {
    let (mut document, events, list) =
      edge_list(&[("upper-threshold", "30"), ("lower-threshold", "10px")]);
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    scrolled(&mut document, list, y(40.0));
    assert_eq!(heard(&events, list), [], "past 30 and short of 280");
    scrolled(&mut document, list, y(30.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_UPPER_EVENT, y(-10.0))]);
    scrolled(&mut document, list, y(280.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EVENT, y(250.0))]);
    scrolled(&mut document, list, y(290.0));
    assert_eq!(heard(&events, list), [], "still inside the lower zone");
  }

  #[test]
  fn an_upper_item_count_watches_that_child_from_the_start() {
    let (mut document, events, list) = edge_list(&[("upper-threshold-item-count", "2")]);
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    scrolled(&mut document, list, y(0.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_UPPER_EVENT, y(0.0))]);
    scrolled(&mut document, list, y(150.0));
    assert_eq!(heard(&events, list), [], "the cell still overlaps 150..330");
    scrolled(&mut document, list, y(180.0));
    assert_eq!(
      heard(&events, list),
      [],
      "a cell ending at the start overlaps nothing"
    );
    scrolled(&mut document, list, y(179.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_UPPER_EVENT, y(-1.0))]);
  }

  #[test]
  fn a_lower_item_count_watches_that_child_from_the_end() {
    let (mut document, events, list) = edge_list(&[("lower-threshold-item-count", "2")]);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    scrolled(&mut document, list, y(120.0));
    assert_eq!(
      heard(&events, list),
      [],
      "a cell starting at the end overlaps nothing"
    );
    scrolled(&mut document, list, y(121.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EVENT, y(1.0))]);
    scrolled(&mut document, list, y(290.0));
    scrolled(&mut document, list, y(110.0));
    assert_eq!(heard(&events, list), []);
    scrolled(&mut document, list, y(200.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EVENT, y(90.0))]);
  }

  #[test]
  fn an_item_count_reads_the_children_at_each_scroll() {
    let (mut document, events, list) = edge_list(&[("lower-threshold-item-count", "1")]);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    scrolled(&mut document, list, y(290.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EVENT, y(290.0))]);
    cell(&mut document, list, "height: 100px");
    document.layout();
    scrolled(&mut document, list, y(280.0));
    scrolled(&mut document, list, y(390.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_LOWER_EVENT, y(110.0))],
      "the zone followed the new last child"
    );
  }

  #[test]
  fn an_item_count_naming_no_child_with_a_box_holds_no_zone() {
    let (mut document, events, list) = edge_list(&[
      ("upper-threshold-item-count", "7"),
      ("lower-threshold-item-count", "1"),
    ]);
    element_under(&mut document, list, "view", "height: 50px");
    document.layout();
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    for offset in [0.0, 290.0, 0.0] {
      scrolled(&mut document, list, y(offset));
    }
    assert_eq!(
      heard(&events, list),
      [],
      "the seventh child is the hidden `view`, and so is the last"
    );
    document.set_attribute(list, "upper-threshold-item-count", "8");
    scrolled(&mut document, list, y(10.0));
    assert_eq!(heard(&events, list), [], "a count past the children");
  }

  #[test]
  fn a_horizontal_list_watches_its_children_along_x() {
    let (mut document, events, list) = edge_list(&[
      ("scroll-orientation", "horizontal"),
      ("upper-threshold-item-count", "3"),
    ]);
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    scrolled(&mut document, list, Vector2D::zero());
    assert_eq!(
      heard(&events, list),
      [],
      "a cell starting at the end overlaps nothing"
    );
    scrolled(&mut document, list, Vector2D::new(10.0, 0.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_UPPER_EVENT, Vector2D::new(10.0, 0.0))]
    );
  }

  #[test]
  fn a_list_with_no_box_decides_nothing() {
    let (mut document, events, list) = edge_list(&[]);
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    document.write_style(list, "display: none");
    document.layout();
    scrolled(&mut document, list, y(0.0));
    assert_eq!(heard(&events, list), []);
  }

  #[test]
  fn a_list_fires_each_edge_event_on_reaching_its_edge() {
    let (mut document, events, list) = edge_list(&[("upper-threshold", "50")]);
    listen(&mut document, list, SCROLL_TO_UPPER_EDGE_EVENT);
    listen(&mut document, list, SCROLL_TO_LOWER_EDGE_EVENT);
    scrolled(&mut document, list, y(10.0));
    assert_eq!(
      heard(&events, list),
      [],
      "inside the upper threshold, short of the edge"
    );
    scrolled(&mut document, list, y(0.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_UPPER_EDGE_EVENT, y(-10.0))]
    );
    scrolled(&mut document, list, y(0.0));
    assert_eq!(heard(&events, list), [], "still at the start edge");
    scrolled(&mut document, list, y(289.0));
    assert_eq!(heard(&events, list), [], "one px short of the end edge");
    scrolled(&mut document, list, y(290.0));
    assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EDGE_EVENT, y(1.0))]);
    scrolled(&mut document, list, y(290.0));
    assert_eq!(heard(&events, list), [], "still at the end edge");
    scrolled(&mut document, list, y(0.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_UPPER_EDGE_EVENT, y(-290.0))],
      "re-entering the start edge fires again"
    );
    scrolled(&mut document, list, y(290.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_LOWER_EDGE_EVENT, y(290.0))],
      "and so does re-entering the end edge"
    );
  }

  #[test]
  fn a_horizontal_list_reaches_its_edges_along_x() {
    let (mut document, events, list) = edge_list(&[("scroll-orientation", "horizontal")]);
    listen(&mut document, list, SCROLL_TO_LOWER_EDGE_EVENT);
    scrolled(&mut document, list, Vector2D::new(290.0, 0.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_LOWER_EDGE_EVENT, Vector2D::new(290.0, 0.0))]
    );
  }

  #[test]
  fn an_edge_event_needs_a_listener_for_its_own_name() {
    let (mut document, events, list) = edge_list(&[]);
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    listen(&mut document, list, SCROLL_TO_LOWER_EVENT);
    scrolled(&mut document, list, y(10.0));
    scrolled(&mut document, list, y(0.0));
    assert_eq!(
      heard(&events, list),
      [(SCROLL_TO_UPPER_EVENT, y(-10.0))],
      "the threshold event alone"
    );
    listen(&mut document, list, SCROLL_TO_LOWER_EDGE_EVENT);
    scrolled(&mut document, list, y(290.0));
    assert_eq!(
      heard(&events, list),
      [
        (SCROLL_TO_LOWER_EVENT, y(290.0)),
        (SCROLL_TO_LOWER_EDGE_EVENT, y(290.0))
      ]
    );
  }

  fn snap(
    position: Option<f64>,
    top: f64,
    left: f64,
  ) -> (&'static str, Vec<(&'static str, Field)>) {
    let mut fields = Vec::new();
    if let Some(position) = position {
      fields.push(("position", Field::Number(position)));
    }
    fields.push(("scrollTop", Field::Number(top)));
    fields.push(("scrollLeft", Field::Number(left)));
    (SNAP_EVENT, fields)
  }

  fn rested(document: &mut LynxDocument, list: NodeId, offset: Vector2D<f32>) {
    scrolled(document, list, offset);
    document.dispatch_element_event(list, "scrollend", &EventDetail::None, false, false);
  }

  #[test]
  fn an_item_snap_list_fires_snap_at_scrollend_with_the_cell_at_its_offset() {
    let (mut document, events, list) = edge_list(&[("item-snap", "")]);
    listen(&mut document, list, SNAP_EVENT);
    for (offset, position) in [(0.0, 0.0), (100.0, 1.0), (179.0, 1.0), (180.0, 2.0)] {
      rested(&mut document, list, y(offset));
      assert_eq!(
        fields_heard(&events, list),
        [snap(Some(position), f64::from(offset), 0.0)],
        "{offset}"
      );
    }
  }

  #[test]
  fn snap_counts_only_the_lists_cells_and_omits_a_position_none_holds() {
    let (mut document, events, list) = edge_list(&[("item-snap", "")]);
    listen(&mut document, list, SNAP_EVENT);
    let cells = document.get(list).unwrap().child_ids().to_vec();
    let view = document.create_element("view");
    document.insert_before(list, view, Some(cells[0]));
    document.write_style(cells[1], "height: 80px; margin-top: 10px");
    document.layout();
    rested(&mut document, list, y(110.0));
    assert_eq!(
      fields_heard(&events, list),
      [snap(Some(1.0), 110.0, 0.0)],
      "the `view` is no cell, and so not counted"
    );
    rested(&mut document, list, y(105.0));
    assert_eq!(
      fields_heard(&events, list),
      [snap(None, 105.0, 0.0)],
      "the offset falls in the gap between two cells"
    );
  }

  #[test]
  fn a_horizontal_item_snap_list_reads_its_cells_along_x() {
    let (mut document, events, list) =
      edge_list(&[("scroll-orientation", "horizontal"), ("item-snap", "")]);
    listen(&mut document, list, SNAP_EVENT);
    rested(&mut document, list, Vector2D::new(100.0, 0.0));
    assert_eq!(fields_heard(&events, list), [snap(Some(1.0), 0.0, 100.0)]);
  }

  #[test]
  fn snap_needs_item_snap_and_a_listener() {
    let (mut document, events, list) = edge_list(&[("paging-enabled", "true")]);
    listen(&mut document, list, SNAP_EVENT);
    rested(&mut document, list, y(100.0));
    assert!(events.is_empty(), "`paging-enabled` alone fires no `snap`");

    let (mut document, events, list) = edge_list(&[("item-snap", "")]);
    rested(&mut document, list, y(100.0));
    assert!(events.is_empty(), "nobody listens for `snap`");
    listen(&mut document, list, SCROLL_TO_UPPER_EVENT);
    document.dispatch_element_event(list, "scrollend", &EventDetail::None, false, false);
    assert!(
      events.is_empty(),
      "a `scrollend` decides no threshold event"
    );
  }

  fn targets(document: &LynxDocument, cells: &[NodeId]) -> Vec<String> {
    cells
      .iter()
      .map(|cell| value(document, *cell, "scroll-initial-target"))
      .collect()
  }

  fn indexed_styles(horizontal: bool) -> (&'static str, &'static str) {
    if horizontal {
      ("width: 300px; height: 300px", "width: 300px")
    } else {
      ("width: 300px; height: 600px", "height: 300px")
    }
  }

  fn indexed_list(
    attributes: &[(&str, &str)],
    count: usize,
  ) -> (LynxDocument, NodeId, Vec<NodeId>) {
    let horizontal = attributes.contains(&("scroll-orientation", "horizontal"));
    let (list_style, cell_style) = indexed_styles(horizontal);
    let mut document = document();
    let list = document.create_element(LIST_TAG);
    document.write_style(list, list_style);
    for (name, value) in attributes {
      document.set_attribute(list, name, value);
    }
    let page = document.document_element().id();
    document.append_child(page, list);
    let cells = (0..count)
      .map(|_| cell(&mut document, list, cell_style))
      .collect();
    (document, list, cells)
  }

  #[test]
  fn initial_scroll_index_starts_the_list_on_the_cell() {
    for orientation in [None, Some(("scroll-orientation", "horizontal"))] {
      for (index, offset) in [("0", 0.0), ("1", 300.0), ("2", 600.0)] {
        let mut attributes = vec![("initial-scroll-index", index)];
        attributes.extend(orientation);
        let (mut document, list, cells) = indexed_list(&attributes, 4);
        let expected_offset = if orientation.is_some() {
          Vector2D::new(offset, 0.0)
        } else {
          Vector2D::new(0.0, offset)
        };
        document.layout_with_relevance();
        assert_eq!(
          document.scroll_offset(list),
          expected_offset,
          "{attributes:?}"
        );
        assert_eq!(value(&document, list, "--list-initial-index"), index);
        let expected: Vec<&str> = (0..4)
          .map(|cell| {
            if cell.to_string() == index {
              "nearest"
            } else {
              "none"
            }
          })
          .collect();
        assert_eq!(targets(&document, &cells), expected, "{attributes:?}");
      }
    }
  }

  #[test]
  fn an_initial_scroll_index_naming_no_cell_scrolls_nothing() {
    for index in [None, Some("-1"), Some("4"), Some("10")]
      .into_iter()
      .chain(["abc", "1.5", ""].map(Some))
    {
      let attributes: Vec<(&str, &str)> = index
        .map(|index| ("initial-scroll-index", index))
        .into_iter()
        .collect();
      let (mut document, list, cells) = indexed_list(&attributes, 4);
      assert_eq!(carried(&mut document, list), None, "{index:?}");
      assert_eq!(document.scroll_offset(list), Vector2D::zero(), "{index:?}");
      assert_eq!(targets(&document, &cells), ["none"; 4], "{index:?}");
    }
  }

  #[test]
  fn the_initial_scroll_index_counts_every_element_child() {
    let (mut document, list, _) = indexed_list(&[("initial-scroll-index", "2")], 0);
    let first = cell(&mut document, list, "height: 300px");
    let hidden = element_under(&mut document, list, "view", "height: 300px");
    let target = cell(&mut document, list, "height: 300px");
    cell(&mut document, list, "height: 300px");
    document.layout_with_relevance();
    assert_eq!(display(&document, hidden), Display::None);
    assert_eq!(targets(&document, &[first, target]), ["none", "nearest"]);
    assert_eq!(document.scroll_offset(list), Vector2D::new(0.0, 300.0));
  }

  fn scrolled_away_list() -> (LynxDocument, NodeId, Vec<NodeId>) {
    let (mut document, list, cells) = indexed_list(&[("initial-scroll-index", "1")], 4);
    document.layout_with_relevance();
    assert_eq!(document.scroll_offset(list).y, 300.0);
    document.scroll_to(list, Vector2D::new(0.0, 50.0));
    assert_eq!(document.take_scroll_moves().len(), 1);
    (document, list, cells)
  }

  #[test]
  fn a_later_initial_scroll_index_write_does_not_scroll_the_list() {
    let (mut document, list, cells) = scrolled_away_list();
    document.write_style(cells[0], "height: 300px; opacity: 0.5");
    assert_eq!(carried(&mut document, list), None);
    assert_eq!(document.scroll_offset(list).y, 50.0);

    for index in ["2", "0", "abc"] {
      set_attribute(&mut document, list, "initial-scroll-index", Some(index));
      assert_eq!(carried(&mut document, list), None, "{index}");
      assert_eq!(document.scroll_offset(list).y, 50.0, "{index}");
      assert_eq!(value(&document, list, "--list-initial-index"), "1");
      assert_eq!(
        targets(&document, &cells),
        ["none", "nearest", "none", "none"],
        "{index}"
      );
    }
  }

  #[test]
  fn removing_initial_scroll_index_after_connect_does_not_scroll_the_list() {
    let (mut document, list, cells) = scrolled_away_list();
    set_attribute(&mut document, list, "initial-scroll-index", None);
    assert_eq!(carried(&mut document, list), None);
    assert_eq!(document.scroll_offset(list).y, 50.0);
    assert_eq!(targets(&document, &cells), ["none"; 4]);

    set_attribute(&mut document, list, "initial-scroll-index", Some("3"));
    assert_eq!(carried(&mut document, list), None);
    assert_eq!(document.scroll_offset(list).y, 50.0);
    assert_eq!(
      targets(&document, &cells),
      ["none", "nearest", "none", "none"]
    );
  }

  #[test]
  fn an_initial_scroll_index_written_after_connect_is_not_read() {
    let (mut document, outer, outer_cells) = indexed_list(&[("initial-scroll-index", "1")], 3);
    let (list_style, cell_style) = indexed_styles(false);
    let inner = element_under(&mut document, outer_cells[1], LIST_TAG, list_style);
    let cells: Vec<NodeId> = (0..3)
      .map(|_| cell(&mut document, inner, cell_style))
      .collect();
    set_attribute(&mut document, inner, "initial-scroll-index", Some("1"));
    document.layout_with_relevance();
    assert_eq!(value(&document, inner, "--list-initial-index"), "-1");
    assert_eq!(targets(&document, &cells), ["none"; 3]);
    assert_eq!(document.scroll_offset(inner), Vector2D::zero());
    assert_eq!(document.scroll_offset(outer).y, 300.0);
  }

  #[test]
  fn a_list_in_a_subtree_attached_later_reads_the_attribute_then() {
    let mut document = document();
    let holder = document.create_element("view");
    let (list_style, cell_style) = indexed_styles(false);
    let list = element_under(&mut document, holder, LIST_TAG, list_style);
    document.set_attribute(list, "initial-scroll-index", "2");
    for _ in 0..4 {
      cell(&mut document, list, cell_style);
    }
    let page = document.document_element().id();
    document.append_child(page, holder);
    document.layout_with_relevance();
    assert_eq!(value(&document, list, "--list-initial-index"), "2");
    assert_eq!(document.scroll_offset(list), Vector2D::new(0.0, 600.0));
  }

  #[test]
  fn initial_index_reads_an_integer_as_typed_attr_does() {
    use super::initial_index;

    for (value, expected) in [
      ("0", 0),
      ("2", 2),
      ("+3", 3),
      (" 4 ", 4),
      ("-1", -1),
      ("-7", -7),
      ("1.5", -1),
      ("1e1", -1),
      ("abc", -1),
      ("", -1),
    ] {
      assert_eq!(initial_index(value), expected, "{value:?}");
    }
  }

  const KEYS: [&str; 5] = ["k0", "k1", "k2", "k3", "k4"];

  fn wrapped_list(
    attributes: &[(&str, &str)],
    direct: usize,
    wrapped: &[usize],
  ) -> (LynxDocument, ComponentEvents, NodeId, Vec<NodeId>) {
    let (mut document, events) = with_component_events(PageConfig::default());
    let page = document.document_element().id();
    let list = document.create_element(LIST_TAG);
    document.write_style(list, "width: 200px; height: 200px");
    for (name, value) in attributes {
      document.set_attribute(list, name, value);
    }
    document.append_child(page, list);
    let mut cells = Vec::new();
    let groups = std::iter::once((false, direct)).chain(wrapped.iter().map(|count| (true, *count)));
    for (wraps, count) in groups {
      let parent = if wraps {
        element_under(&mut document, list, "wrapper", "")
      } else {
        list
      };
      for _ in 0..count {
        let cell = cell(&mut document, parent, "width: 100px; height: 100px");
        document.set_attribute(cell, "item-key", KEYS[cells.len()]);
        cells.push(cell);
      }
    }
    document.layout_with_relevance();
    (document, events, list, cells)
  }

  const WRAPPED: [(usize, &[usize]); 5] = [
    (5, &[]),
    (0, &[5]),
    (0, &[1, 1, 1, 1, 1]),
    (2, &[3]),
    (1, &[2, 0, 2]),
  ];

  #[test]
  fn the_methods_count_a_wrappers_cells_in_its_place() {
    for (direct, wrapped) in WRAPPED {
      for params in [
        r#"{"position":2}"#,
        r#"{"index":2}"#,
        r#"{"position":0,"itemKey":"k2"}"#,
      ] {
        let (mut document, _, list, _) = wrapped_list(&[], direct, wrapped);
        assert_eq!(
          invoke(&mut document, list, "scrollToPosition", params),
          MethodOutcome::Done
        );
        assert_eq!(
          document.scroll_offset(list),
          y(200.0),
          "{direct} {wrapped:?} {params}"
        );
        let visible: Vec<_> = visible_cells(&document, list)
          .into_iter()
          .map(|cell| (cell.item_key, cell.index, cell.rect.min_y()))
          .collect();
        assert_eq!(
          visible,
          [("k2".to_owned(), 2, 0.0), ("k3".to_owned(), 3, 100.0)],
          "{direct} {wrapped:?}"
        );
      }
      let (mut document, _, list, _) = wrapped_list(&[], direct, wrapped);
      assert_eq!(
        invoke(&mut document, list, "scrollToPosition", r#"{"position":5}"#),
        MethodOutcome::Failed(MethodError::InvalidParams)
      );
    }
  }

  #[test]
  fn the_events_count_a_wrappers_cells_in_its_place() {
    for (direct, wrapped) in WRAPPED {
      let (mut document, events, list, _) = wrapped_list(
        &[
          ("upper-threshold-item-count", "2"),
          ("lower-threshold-item-count", "2"),
          ("item-snap", ""),
        ],
        direct,
        wrapped,
      );
      for name in [SCROLL_TO_UPPER_EVENT, SCROLL_TO_LOWER_EVENT] {
        listen(&mut document, list, name);
      }
      scrolled(&mut document, list, y(100.0));
      assert_eq!(heard(&events, list), [(SCROLL_TO_UPPER_EVENT, y(100.0))]);
      scrolled(&mut document, list, y(101.0));
      assert_eq!(heard(&events, list), [(SCROLL_TO_LOWER_EVENT, y(1.0))]);
      scrolled(&mut document, list, y(200.0));
      scrolled(&mut document, list, y(199.0));
      assert_eq!(
        heard(&events, list),
        [(SCROLL_TO_UPPER_EVENT, y(-1.0))],
        "{direct} {wrapped:?}"
      );
      listen(&mut document, list, SNAP_EVENT);
      rested(&mut document, list, y(200.0));
      assert_eq!(
        fields_heard(&events, list).last(),
        Some(&snap(Some(2.0), 200.0, 0.0)),
        "{direct} {wrapped:?}"
      );
    }
  }

  #[test]
  fn the_initial_scroll_index_counts_a_wrappers_cells_from_its_place() {
    for (direct, wrapped) in &WRAPPED[..4] {
      for (index, name, offset) in [
        (0, "0", 0.0),
        (1, "1", 100.0),
        (2, "2", 200.0),
        (3, "3", 300.0),
      ] {
        for orientation in ["vertical", "horizontal"] {
          let attributes = [
            ("initial-scroll-index", name),
            ("scroll-orientation", orientation),
          ];
          let (document, _, list, cells) = wrapped_list(&attributes, *direct, wrapped);
          let mut expected = ["none"; 5];
          expected[index] = "nearest";
          let context = format!("{direct} {wrapped:?} {attributes:?}");
          assert_eq!(targets(&document, &cells), expected, "{context}");
          if orientation == "vertical" {
            assert_eq!(document.scroll_offset(list), y(offset), "{context}");
          }
        }
      }
    }
  }

  #[test]
  fn a_list_in_a_wrapped_cell_counts_its_own_wrappers() {
    let (mut document, _, outer, cells) = wrapped_list(&[("initial-scroll-index", "1")], 1, &[4]);
    let inner = document.create_element(LIST_TAG);
    document.write_style(inner, "width: 100px; height: 100px");
    document.set_attribute(inner, "initial-scroll-index", "2");
    document.append_child(cells[1], inner);
    let wrapper = element_under(&mut document, inner, "wrapper", "");
    let nested: Vec<_> = (0..4)
      .map(|_| cell(&mut document, wrapper, "height: 100px"))
      .collect();
    document.layout_with_relevance();
    assert_eq!(
      targets(&document, &nested),
      ["none", "none", "nearest", "none"]
    );
    assert_eq!(document.scroll_offset(inner), y(200.0));
    assert_eq!(document.scroll_offset(outer), y(100.0));
  }

  #[test]
  fn a_nested_lists_cells_take_their_estimate_on_their_own_lists_axis() {
    for (outer_axis, inner_axis) in [
      ("horizontal", "vertical"),
      ("vertical", "horizontal"),
      ("horizontal", "horizontal"),
      ("vertical", "vertical"),
    ] {
      for wrapped in [false, true] {
        let mut document = document();
        let size = "width: 200px; height: 200px";
        let outer = child(&mut document, "list", size);
        document.set_attribute(outer, "scroll-orientation", outer_axis);
        let holder = cell(&mut document, outer, size);
        let inner = element_under(&mut document, holder, "list", size);
        document.set_attribute(inner, "scroll-orientation", inner_axis);
        let parent = if wrapped {
          element_under(&mut document, inner, "wrapper", "")
        } else {
          inner
        };
        let cells: Vec<_> = (0..40)
          .map(|_| {
            let cell = cell(&mut document, parent, "");
            document.set_attribute(cell, "estimated-main-axis-size-px", "50");
            element_under(&mut document, cell, "view", "width: 30px; height: 30px");
            cell
          })
          .collect();
        document.layout_with_relevance();
        let estimates = ["contain-intrinsic-width", "contain-intrinsic-height"]
          .map(|property| value(&document, cells[39], property));
        let (_, _, width, height) = rect(&document, cells[39]);
        let context = format!("{outer_axis} {inner_axis} {wrapped}");
        if inner_axis == "horizontal" {
          assert_eq!(estimates, ["auto 50px", "none"], "{context}");
          assert_eq!(width, 50.0, "{context}");
        } else {
          assert_eq!(estimates, ["none", "auto 50px"], "{context}");
          assert_eq!(height, 50.0, "{context}");
        }
      }
    }
  }

  fn full_span_third(list_type: &str, wrapped: bool) -> Vec<(f32, f32, f32, f32)> {
    let (mut document, list) = list_page("width: 400px; height: 200px");
    document.set_attribute(list, "list-type", list_type);
    document.set_attribute(list, "scroll-orientation", "horizontal");
    document.set_attribute(list, "span-count", "2");
    let parent = if wrapped {
      element_under(&mut document, list, "wrapper", "")
    } else {
      list
    };
    let cells: Vec<_> = (0..4)
      .map(|_| cell(&mut document, parent, "width: 40px"))
      .collect();
    document.set_attribute(cells[2], "full-span", "true");
    document.layout_with_relevance();
    cells.iter().map(|cell| rect(&document, *cell)).collect()
  }

  #[test]
  fn a_full_span_cell_of_a_horizontal_list_keeps_its_place() {
    for list_type in ["flow", "waterfall"] {
      for wrapped in [false, true] {
        assert_eq!(
          full_span_third(list_type, wrapped),
          [
            (0.0, 0.0, 40.0, 100.0),
            (0.0, 100.0, 40.0, 100.0),
            (40.0, 0.0, 40.0, 200.0),
            (80.0, 0.0, 40.0, 100.0),
          ],
          "{list_type} {wrapped}"
        );
      }
    }
  }

  #[test]
  fn a_full_span_cell_of_a_vertical_flow_list_in_a_horizontal_one_spans_its_columns() {
    let mut document = document();
    let size = "width: 200px; height: 200px";
    let outer = child(&mut document, "list", size);
    document.set_attribute(outer, "scroll-orientation", "horizontal");
    document.set_attribute(outer, "list-type", "flow");
    let holder = cell(&mut document, outer, size);
    let inner = element_under(&mut document, holder, "list", size);
    document.set_attribute(inner, "list-type", "flow");
    document.set_attribute(inner, "span-count", "2");
    let cells: Vec<_> = (0..3)
      .map(|_| cell(&mut document, inner, "height: 40px"))
      .collect();
    document.set_attribute(cells[2], "full-span", "true");
    document.layout_with_relevance();
    let placed: Vec<_> = cells.iter().map(|cell| rect(&document, *cell)).collect();
    assert_eq!(
      placed,
      [
        (0.0, 0.0, 100.0, 40.0),
        (100.0, 0.0, 100.0, 40.0),
        (0.0, 40.0, 200.0, 40.0),
      ]
    );
  }
}

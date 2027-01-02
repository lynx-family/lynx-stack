// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Element boxes as a consumer that recreates the box hierarchy elsewhere
//! reads them: which DOM elements have a box, each box against the nearest
//! DOM ancestor element that has one, and an opt-in list of the elements
//! whose answer changed since the last take.
//!
//! The geometry is the rounded layout with no transform, scroll offset,
//! sticky offset or anchor scroll shift applied, because a consumer that
//! positions real elements applies those itself. Each rounded location is
//! relative to the box's layout parent, and a box-less ancestor
//! (`display: contents`) or a box that carries atomic inline boxes inside a
//! paragraph lays out at zero offset and size, so summing locations up
//! `ContainingBlockChain`, the walk `bounding_client_rect` takes, reaches the
//! same origin from either side of such a box. An element counts as having a
//! box when it is laid out, connected through boxes to the document element,
//! not hidden by `display: none` or skipped contents, and not inline content
//! of a paragraph (`inline_flow::is_inline_content`), whose geometry is the
//! paragraph's fragments rather than a box. Skipped contents are found on the
//! chain's own steps, which are all the boxed ancestors: the mark layout leaves
//! on what it hides misses a box moved under one that was hidden before.
//!
//! The change report has to name an element whose own rounded record did not
//! change when its offset from the nearest boxed ancestor did, and one that
//! gained or lost a box with no visible change of record. Comparing against
//! what was last handed out, per element, covers both without tracking every
//! cause. Rounding is where every rounded record is written, and a box whose
//! record changes passes its change to all of its descendants, so the layout
//! host lists each element rounding writes (`rounded_layout_committed`) and
//! the take compares only those.

use crate::layout_engine::geometry::Edges;
use crate::layout_engine::style::{CoreStyle, PositionProperty};
use crate::layout_engine::tree::Layout;
use euclid::default::{Point2D, Rect, Size2D, Vector2D};
use rustc_hash::{FxHashMap, FxHashSet};

use super::anchors::containing_block_generator;
use super::inline_flow::is_inline_content;
use super::{ChainEnd, ContainingBlockChain, StyleView};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FixedContainingBlock {
  Viewport,
  Element(NodeId),
}

#[derive(Debug, Default)]
pub(crate) struct BoxReports {
  written: Vec<NodeId>,
  reported: FxHashMap<NodeId, BoxRecord>,
}

impl BoxReports {
  #[inline]
  pub(crate) fn note_written(&mut self, node: NodeId) {
    self.written.push(node);
  }

  pub(crate) fn forget(&mut self, node: NodeId) {
    self.reported.remove(&node);
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct BoxRecord {
  parent: Option<NodeId>,
  rect: Rect<f32>,
  padding: Edges<f32>,
  border: Edges<f32>,
  margin: Edges<f32>,
}

#[derive(Clone, Copy)]
enum Reach {
  NearestBox,
  Element(NodeId),
  Origin,
}

struct Placed<'a> {
  layout: &'a Layout,
  parent: Option<NodeId>,
  origin: Point2D<f32>,
}

impl Document {
  pub(crate) fn own_box(&self, id: NodeId) -> Option<(&Node, StyleView<'_>, &Layout)> {
    let node = self.get(id)?;
    let style = StyleView::try_of(node)?;
    if matches!(
      style.display_mode(),
      super::DisplayMode::None | super::DisplayMode::Contents
    ) {
      return None;
    }
    let state = self.layout_state().get(self.slot(id)?)?;
    if state.slot.is_hidden() {
      return None;
    }
    Some((node, style, &state.slot.rounded))
  }

  fn element_box(&self, id: NodeId) -> Option<(&Node, StyleView<'_>, &Layout)> {
    let (node, style, layout) = self.own_box(id)?;
    (node.is_element()
      && !node.is_generated_box()
      && !is_inline_content(node)
      && self.layout_state().has_entry(node.slot()))
    .then_some((node, style, layout))
  }

  fn placed(&self, id: NodeId, reach: Reach) -> Option<Placed<'_>> {
    let (node, style, layout) = self.element_box(id)?;
    let mut origin = Point2D::new(layout.location.x, layout.location.y);
    let mut chain = ContainingBlockChain::new(self, node, style.values());
    for step in &mut chain {
      if step.style.skips_contents() {
        return None;
      }
      let ancestor_box = match reach {
        Reach::NearestBox => self.element_box(step.id),
        Reach::Element(ancestor) if step.id == ancestor => self.element_box(step.id),
        Reach::Element(_) | Reach::Origin => None,
      };
      if let Some((_, _, ancestor)) = ancestor_box {
        origin -= Vector2D::new(ancestor.border.left, ancestor.border.top);
        return Some(Placed {
          layout,
          parent: Some(step.id),
          origin,
        });
      }
      if matches!(reach, Reach::Element(ancestor) if step.id == ancestor) {
        return None;
      }
      origin += Vector2D::new(step.layout.location.x, step.layout.location.y);
    }
    (!matches!(reach, Reach::Element(_)) && chain.end() == Some(ChainEnd::DocumentElement))
      .then_some(Placed {
        layout,
        parent: None,
        origin,
      })
  }

  #[must_use]
  pub fn has_layout_box(&self, id: NodeId) -> bool {
    self.placed(id, Reach::Origin).is_some()
  }

  #[must_use]
  pub fn layout_box_parent(&self, id: NodeId) -> Option<NodeId> {
    let parent = self.placed(id, Reach::NearestBox)?.parent?;
    self.has_layout_box(parent).then_some(parent)
  }

  #[must_use]
  pub fn layout_box_rect(&self, id: NodeId, ancestor: Option<NodeId>) -> Option<Rect<f32>> {
    let placed = self.placed(id, ancestor.map_or(Reach::Origin, Reach::Element))?;
    Some(Rect::new(
      placed.origin,
      Size2D::new(placed.layout.size.width, placed.layout.size.height),
    ))
  }

  #[must_use]
  pub fn fixed_containing_block(&self, id: NodeId) -> Option<FixedContainingBlock> {
    let node = self.get(id)?;
    let style = node.layout_computed_style()?;
    if !self.arenas().top_layer().places_against_viewport(id)
      && *style.get_box().get_position() != PositionProperty::Fixed
    {
      return None;
    }
    Some(match containing_block_generator(node) {
      None => FixedContainingBlock::Viewport,
      Some(block) => FixedContainingBlock::Element(block.id()),
    })
  }

  pub fn start_layout_box_reporting(&mut self) {
    let reports = &mut self.layout_state_mut().output.box_reports;
    reports.get_or_insert_with(Box::default);
  }

  #[must_use]
  pub fn take_layout_box_changes(&mut self) -> Vec<NodeId> {
    let Some(mut reports) = self.layout_state_mut().output.box_reports.take() else {
      return Vec::new();
    };
    let mut changed = Vec::new();
    if !reports.written.is_empty() {
      let mut written = std::mem::take(&mut reports.written);
      let mut seen = FxHashSet::with_capacity_and_hasher(written.len(), rustc_hash::FxBuildHasher);
      for id in written.drain(..) {
        if !seen.insert(id) {
          continue;
        }
        let Some(node) = self.get(id) else {
          continue;
        };
        if !node.is_element() || node.is_generated_box() {
          continue;
        }
        let record = self.placed(id, Reach::NearestBox).map(|placed| BoxRecord {
          parent: placed.parent,
          rect: Rect::new(
            placed.origin,
            Size2D::new(placed.layout.size.width, placed.layout.size.height),
          ),
          padding: placed.layout.padding,
          border: placed.layout.border,
          margin: placed.layout.margin,
        });
        let previous = match record {
          Some(record) => reports.reported.insert(id, record),
          None => reports.reported.remove(&id),
        };
        if previous != record {
          changed.push(id);
        }
      }
      if written.capacity() <= 512 {
        reports.written = written;
      }
    }
    self.layout_state_mut().output.box_reports = Some(reports);
    changed
  }
}

#[cfg(test)]
#[allow(clippy::float_cmp)]
mod tests {
  use euclid::default::{Point2D, Rect, Size2D, Vector2D};

  use super::FixedContainingBlock;
  use crate::test_common::Doc;
  use crate::tree::document::{DOCUMENT_ELEMENT_NODE_ID, NodeId};

  const PAGE: &str = "page { display: flex; flex-direction: column; align-items: flex-start; \
                               width: 400px; height: 300px; }
         view { display: flex; flex-direction: column; align-items: flex-start; }
         .outer { margin-left: 10px; margin-top: 7px; padding: 5px; \
                  border: 2px solid black; width: 200px; height: 200px; }
         .inner { margin-left: 3px; margin-top: 4px; width: 50px; height: 20px; }
         .contents { display: contents; }";

  fn rect(x: f32, y: f32, width: f32, height: f32) -> Rect<f32> {
    Rect::new(Point2D::new(x, y), Size2D::new(width, height))
  }

  fn page() -> (Doc, NodeId, NodeId) {
    let mut doc = Doc::with_css(PAGE);
    let outer = doc.el(doc.root, "view.outer");
    let inner = doc.el(outer, "view.inner");
    (doc, outer, inner)
  }

  fn changes(doc: &mut Doc) -> Vec<NodeId> {
    let mut changed = doc.dom.take_layout_box_changes();
    changed.sort_by_key(|id| id.to_bits());
    changed
  }

  fn sorted(mut ids: Vec<NodeId>) -> Vec<NodeId> {
    ids.sort_by_key(|id| id.to_bits());
    ids
  }

  #[test]
  fn an_in_flow_child_is_placed_against_its_parents_padding_box() {
    let (mut doc, outer, inner) = page();
    doc.flush();
    assert_eq!(
      doc.dom.layout_box_rect(inner, Some(outer)),
      Some(rect(8.0, 9.0, 50.0, 20.0))
    );
    assert_eq!(
      doc.dom.layout_box_rect(inner, None),
      Some(rect(20.0, 18.0, 50.0, 20.0))
    );
    assert_eq!(
      doc.dom.layout_box_rect(outer, Some(doc.root)),
      Some(rect(10.0, 7.0, 214.0, 214.0))
    );
    assert_eq!(doc.dom.layout_box_parent(inner), Some(outer));
    assert_eq!(doc.dom.layout_box_parent(outer), Some(doc.root));
    assert_eq!(doc.dom.layout_box_parent(doc.root), None);
    let edges = doc.dom.rounded_layout(outer).expect("laid out");
    assert_eq!((edges.padding.left, edges.border.top), (5.0, 2.0));
    assert_eq!(doc.dom.layout_box_rect(outer, Some(inner)), None);
  }

  #[test]
  fn a_child_of_a_contents_element_is_placed_against_the_box_above_it() {
    let mut doc = Doc::with_css(PAGE);
    let outer = doc.el(doc.root, "view.outer");
    let contents = doc.el(outer, "view.contents");
    let inner = doc.el(contents, "view.inner");
    doc.flush();
    assert!(!doc.dom.has_layout_box(contents));
    assert_eq!(doc.dom.layout_box_rect(contents, None), None);
    assert_eq!(doc.dom.layout_box_parent(inner), Some(outer));
    assert_eq!(
      doc.dom.layout_box_rect(inner, Some(outer)),
      Some(rect(8.0, 9.0, 50.0, 20.0))
    );
    assert_eq!(doc.dom.layout_box_rect(inner, Some(contents)), None);
  }

  #[test]
  fn an_absolute_box_is_read_against_any_boxed_ancestor() {
    let mut doc = Doc::with_css(
      &(PAGE.to_owned()
        + ".outer { position: relative; }
                   .middle { margin-left: 6px; margin-top: 2px; width: 100px; height: 100px; }
                   .abs { position: absolute; left: 30px; top: 40px; width: 10px; height: 10px; }"),
    );
    let outer = doc.el(doc.root, "view.outer");
    let middle = doc.el(outer, "view.middle");
    let absolute = doc.el(middle, "view.abs");
    doc.flush();
    assert_eq!(doc.dom.layout_box_parent(absolute), Some(middle));
    assert_eq!(
      doc.dom.layout_box_rect(absolute, Some(outer)),
      Some(rect(30.0, 40.0, 10.0, 10.0))
    );
    assert_eq!(
      doc.dom.layout_box_rect(absolute, Some(middle)),
      Some(rect(19.0, 33.0, 10.0, 10.0))
    );
    assert_eq!(doc.dom.fixed_containing_block(absolute), None);
  }

  #[test]
  fn an_atomic_inline_box_is_placed_against_its_text_element() {
    let mut doc = Doc::with_css(
      &(PAGE.to_owned()
        + "text { font-family: Ahem; font-size: 10px; padding: 3px; }
                   .atom { width: 15px; height: 10px; }"),
    );
    doc.define_lynx_text("text");
    let text = doc.el(doc.root, "text");
    let run = doc.dom.create_text_node("aa");
    doc.dom.append_child(text, run);
    let atom = doc.el(text, "view.atom");
    let span = doc.el(text, "text");
    let nested = doc.el(span, "view.atom");
    doc.flush();

    let placed = doc.dom.layout_box_rect(atom, Some(text)).expect("placed");
    assert_eq!((placed.origin.x, placed.size.width), (23.0, 15.0));
    let page_rect = |id| doc.dom.bounding_client_rect(id).expect("rendered");
    assert_eq!(
      placed.origin,
      Point2D::origin() + (page_rect(atom).origin - page_rect(text).origin)
    );
    assert_eq!(doc.dom.layout_box_parent(atom), Some(text));

    assert!(!doc.dom.has_layout_box(span));
    assert_eq!(doc.dom.layout_box_parent(nested), Some(text));
    let nested_rect = doc.dom.layout_box_rect(nested, Some(text)).expect("placed");
    assert_eq!(
      nested_rect.origin,
      Point2D::origin() + (page_rect(nested).origin - page_rect(text).origin)
    );
    assert!(nested_rect.origin.x > placed.origin.x);
  }

  #[test]
  fn a_scroll_offset_does_not_move_a_box() {
    let mut doc = Doc::with_css(
      &(PAGE.to_owned()
        + ".outer { overflow: scroll; height: 50px; } .tall { flex-shrink: 0; height: 200px; }"),
    );
    let outer = doc.el(doc.root, "view.outer");
    let inner = doc.el(outer, "view.inner.tall");
    doc.flush();
    let before = doc.dom.bounding_client_rect(inner).expect("rendered");
    assert_eq!(
      doc.dom.scroll_to(outer, Vector2D::new(0.0, 30.0)),
      Vector2D::new(0.0, 30.0)
    );
    doc.flush();
    let after = doc.dom.bounding_client_rect(inner).expect("rendered");
    assert_eq!(after.origin.y, before.origin.y - 30.0);
    assert_eq!(
      doc.dom.layout_box_rect(inner, Some(outer)),
      Some(rect(8.0, 9.0, 50.0, 200.0))
    );
  }

  #[test]
  fn a_fixed_box_names_its_containing_block() {
    let mut doc = Doc::with_css(
      &(PAGE.to_owned()
        + ".fixed { position: fixed; left: 5px; top: 6px; width: 10px; height: 10px; }
                   .moved { transform: translateX(1px); }"),
    );
    let outer = doc.el(doc.root, "view.outer");
    let fixed = doc.el(outer, "view.fixed");
    doc.flush();
    assert_eq!(
      doc.dom.fixed_containing_block(fixed),
      Some(FixedContainingBlock::Viewport)
    );
    assert_eq!(
      doc.dom.layout_box_rect(fixed, None),
      Some(rect(5.0, 6.0, 10.0, 10.0))
    );
    assert_eq!(doc.dom.layout_box_parent(fixed), Some(outer));

    doc.add_class(outer, "moved");
    doc.flush();
    assert_eq!(
      doc.dom.fixed_containing_block(fixed),
      Some(FixedContainingBlock::Element(outer))
    );
    assert_eq!(
      doc.dom.layout_box_rect(fixed, Some(outer)),
      Some(rect(5.0, 6.0, 10.0, 10.0))
    );
    assert_eq!(doc.dom.fixed_containing_block(outer), None);
  }

  #[test]
  fn reporting_lists_each_box_once_and_only_what_changed_after() {
    let (mut doc, outer, inner) = page();
    doc.el(outer, "view.contents");
    let text = doc.dom.create_text_node("loose");
    doc.dom.append_child(inner, text);
    assert_eq!(doc.dom.take_layout_box_changes(), []);
    doc.dom.start_layout_box_reporting();
    doc.flush();
    assert_eq!(
      changes(&mut doc),
      sorted(vec![DOCUMENT_ELEMENT_NODE_ID, outer, inner])
    );
    assert_eq!(changes(&mut doc), []);
    doc.flush();
    assert_eq!(changes(&mut doc), []);

    doc.set_inline(inner, "width: 60px");
    doc.flush();
    assert_eq!(changes(&mut doc), vec![inner]);

    doc.set_inline(outer, "border-width: 3px");
    doc.flush();
    assert_eq!(
      changes(&mut doc),
      vec![outer],
      "the inner box keeps its place in the padding box"
    );

    doc.set_inline(inner, "display: none");
    doc.flush();
    assert_eq!(changes(&mut doc), vec![inner]);
    doc.set_inline(inner, "");
    doc.flush();
    assert_eq!(changes(&mut doc), vec![inner]);
  }

  #[test]
  fn a_margin_that_moves_no_box_is_reported() {
    let (mut doc, _, inner) = page();
    doc.dom.start_layout_box_reporting();
    doc.flush();
    let _ = changes(&mut doc);
    doc.set_inline(inner, "margin-bottom: 9px");
    doc.flush();
    assert_eq!(changes(&mut doc), vec![inner]);
  }

  #[test]
  fn gaining_or_losing_a_box_is_reported_with_an_unchanged_record() {
    let mut doc = Doc::with_css(
      "page { display: flex; flex-direction: column; align-items: flex-start; }
             .empty { width: 0; height: 0; }",
    );
    let empty = doc.el(doc.root, "view.empty");
    doc.dom.start_layout_box_reporting();
    doc.flush();
    assert!(changes(&mut doc).contains(&empty));
    let record = doc.dom.rounded_layout(empty).expect("laid out").clone();
    doc.set_inline(empty, "display: none");
    doc.flush();
    assert_eq!(doc.dom.rounded_layout(empty), Some(&record));
    assert_eq!(changes(&mut doc), vec![empty]);
    doc.set_inline(empty, "");
    doc.flush();
    assert_eq!(changes(&mut doc), vec![empty]);
  }

  #[test]
  fn a_wrapper_that_gains_a_box_reports_the_boxes_below_it() {
    let mut doc = Doc::with_css(&(PAGE.to_owned() + ".boxed { display: flex; }"));
    let outer = doc.el(doc.root, "view.outer");
    let wrapper = doc.el(outer, "view.contents");
    let inner = doc.el(wrapper, "view.inner");
    doc.dom.start_layout_box_reporting();
    doc.flush();
    let _ = doc.dom.take_layout_box_changes();
    doc.add_class(wrapper, "boxed");
    doc.flush();
    let changed = changes(&mut doc);
    assert!(changed.contains(&wrapper));
    assert!(changed.contains(&inner));
    assert_eq!(doc.dom.layout_box_parent(inner), Some(wrapper));
  }

  #[test]
  fn the_flat_tree_readers_cross_a_shadow_root() {
    let (mut doc, outer, inner) = page();
    let root = doc.dom.attach_shadow(outer);
    let shadowed = doc.el(root, "view.inner");
    let node = |id| doc.dom.get(id).expect("live");
    assert_eq!(node(outer).flat_children(), [shadowed]);
    assert_eq!(node(shadowed).flat_parent_id(), Some(outer));
    assert_eq!(
      node(inner).flat_parent_id(),
      None,
      "an unslotted child is outside the flat tree"
    );
    assert_eq!(node(doc.root).flat_children(), [outer]);
  }

  #[test]
  fn a_freed_element_leaves_the_report() {
    let (mut doc, _, inner) = page();
    doc.dom.start_layout_box_reporting();
    doc.flush();
    let _ = doc.dom.take_layout_box_changes();
    let held = |doc: &Doc| {
      doc
        .dom
        .layout_state()
        .output
        .box_reports
        .as_ref()
        .is_some_and(|reports| reports.reported.contains_key(&inner))
    };
    assert!(held(&doc));
    doc.dom.drop_element(inner);
    assert!(!held(&doc));
    doc.flush();
    assert!(!doc.dom.take_layout_box_changes().contains(&inner));
    assert!(doc.dom.get(inner).is_none());
  }
}

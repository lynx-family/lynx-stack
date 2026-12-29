// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The cell a list's `scrollToPosition` keeps as its target until the list
//! stands where the call asked.
//!
//! A cell the list has not built stands at its estimate, and a built one the
//! relevance region has not reached at 0, so the cells a scroll passes or
//! lands among change size under it, and the offset computed when the call was
//! made is then another row's. Native keeps the target and computes its offset
//! again at every flush (`list_layout_manager.cc`, `UpdateScrollInfo`);
//! web-core computes it once. This follows native: after a layout the target's
//! rectangle is read again and, where it moved, the scroll is re-aimed
//! (`Document::follow_scroll_target`). An instant call is followed the same way, as
//! native lays a non-smooth one out around its target.
//!
//! The target is compared in coordinates that move with scroll anchoring,
//! because an anchor correction moves the offset, and a glide's end with it,
//! by the same distance.
//!
//! The document marks the list as aimed and takes the mark away at whatever
//! else moves the list.
//!
//! What ends it: the scroll arrived and a layout with no placeholder left to
//! build finds the target where it was aimed at; the user moved the list;
//! another scroll was asked of the list; the target or the list is gone; or
//! [`MOST_REAIMS`] re-aims, so that a page whose cells change size for ever
//! does not hold the list for ever. Native ends it when the platform's
//! animation ends, on a drag and on another call.
//!
//! A placeholder is replaced by the cell built for it, which is a new node.
//! A target with an `item-key` is then the cell with the same key, or, where
//! none has it, the cell at the same place if that has no key; a target
//! without a key is the cell at the same place. That is the one time the
//! list's cells are walked: a layout reads one rectangle. A target that was
//! moved out of the list, into another list or not, is searched for in the
//! same way.

use std::cell::RefCell;
use std::rc::Rc;

use crate::link::scroll::ScrollBehavior;
use crate::link::{NodeId, Vector2D};
use crate::lynx::page::element::ITEM_KEY;
use smallvec::SmallVec;

use super::LynxDocument;
use super::list::{Aim, aim, cells, is_cell_of};
use super::scroll_container::along;

pub(crate) const MOST_REAIMS: u32 = 256;

const MOVED_PX: f32 = 0.1;

#[derive(Clone, Debug, Default)]
pub(crate) struct ListTargets(Rc<RefCell<SmallVec<[ListTarget; 1]>>>);

#[derive(Debug)]
struct ListTarget {
  list: NodeId,
  aim: Aim,
  index: usize,
  key: Option<Box<str>>,
  behavior: ScrollBehavior,
  aimed_at: f32,
  reaims_left: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Followed {
  Ended,
  Kept,
  Reaimed,
}

impl ListTargets {
  pub(crate) fn clear(&self) {
    self.0.borrow_mut().clear();
  }

  pub(super) fn follow_from(
    &self,
    document: &mut LynxDocument,
    list: NodeId,
    aim: Aim,
    behavior: ScrollBehavior,
  ) {
    let mut targets = self.0.borrow_mut();
    targets.retain(|target| target.list != list);
    document.aim_scroll(list);
    let (Some(index), Some(aimed_at)) = (
      cells(document, list).position(|cell| cell == aim.cell),
      anchored_target(document, list, &aim),
    ) else {
      return;
    };
    targets.push(ListTarget {
      list,
      index,
      key: item_key(document, aim.cell),
      aim,
      behavior,
      aimed_at,
      reaims_left: MOST_REAIMS,
    });
  }

  pub(crate) fn follow(&self, document: &mut LynxDocument) -> bool {
    let mut reaimed = false;
    self
      .0
      .borrow_mut()
      .retain_mut(|target| match target.follow(document) {
        Followed::Ended => false,
        Followed::Kept => true,
        Followed::Reaimed => {
          reaimed = true;
          true
        }
      });
    reaimed
  }
}

impl ListTarget {
  fn follow(&mut self, document: &mut LynxDocument) -> Followed {
    if !document.is_scroll_aimed(self.list) || !self.find_cell(document) {
      return Followed::Ended;
    }
    let Some(at) = anchored_target(document, self.list, &self.aim) else {
      return Followed::Ended;
    };
    if (at - self.aimed_at).abs() < MOVED_PX {
      let arrived = !document.is_scroll_moving(self.list);
      return if arrived && !document.has_pending_content_visibility_changes() {
        Followed::Ended
      } else {
        Followed::Kept
      };
    }
    let Some((offset, _)) = aim(document, self.list, &self.aim) else {
      return Followed::Ended;
    };
    if self.reaims_left == 0 {
      return Followed::Ended;
    }
    document.follow_scroll_target(self.list, offset, self.behavior);
    self.aimed_at = at;
    self.reaims_left -= 1;
    Followed::Reaimed
  }

  fn find_cell(&mut self, document: &LynxDocument) -> bool {
    if document.get(self.list).is_none() {
      return false;
    }
    if is_cell_of(document, self.list, self.aim.cell) {
      return true;
    }
    let at_place = || cells(document, self.list).nth(self.index);
    let found = if self.key.is_none() {
      at_place()
    } else {
      cells(document, self.list)
        .find(|cell| item_key(document, *cell) == self.key)
        .or_else(|| at_place().filter(|cell| item_key(document, *cell).is_none()))
    };
    if let Some(cell) = found {
      self.aim.cell = cell;
    }
    found.is_some()
  }
}

fn item_key(document: &LynxDocument, cell: NodeId) -> Option<Box<str>> {
  let key = document.get(cell)?.attribute(ITEM_KEY)?;
  Some(key.as_ref().into())
}

fn anchored_target(document: &LynxDocument, list: NodeId, to: &Aim) -> Option<f32> {
  let (offset, horizontal) = aim(document, list, to)?;
  let shift: Vector2D<f32> = document.scroll_anchor_shift(list);
  Some(along(offset, horizontal) - along(shift, horizontal))
}

#[cfg(test)]
mod tests {
  use crate::link::scroll::{ScrollBehavior, ScrollState};
  use crate::link::{MethodCall, MethodOutcome, NodeId, Vector2D, Viewport};

  use super::MOST_REAIMS;
  use crate::lynx::test_support::{TestDocument as _, child, element_under};
  use crate::lynx::{Components, PageConfig};
  use crate::scroll::played_page::PlayedPage;

  struct Page {
    components: Components,
    document: PlayedPage,
    list: NodeId,
    cells: Vec<NodeId>,
  }

  fn page() -> Page {
    let components = Components::default();
    let document = components.new_document(Viewport::new(393.0, 727.0), PageConfig::default());
    let mut document = PlayedPage::new(document);
    let list = child(&mut document, "list", "width: 100px; height: 200px");
    let cells = (0..40)
      .map(|_| element_under(&mut document, list, "list-item", "height: 50px"))
      .collect();
    document.layout_with_relevance();
    Page {
      components,
      document,
      list,
      cells,
    }
  }

  impl Page {
    fn invoke(&mut self, name: &str, params: &str) {
      let outcome = self
        .document
        .invoke_element_method(self.list, MethodCall { name, params });
      assert!(!matches!(outcome, MethodOutcome::Failed(_)), "{outcome:?}");
    }

    fn size(&mut self, cells: std::ops::Range<usize>, height: usize) {
      for cell in &self.cells[cells] {
        self
          .document
          .write_style(*cell, &format!("height: {height}px"));
      }
    }

    fn without_anchoring(mut self) -> Self {
      self.document.write_style(
        self.list,
        "width: 100px; height: 200px; overflow-anchor: none",
      );
      self.settle();
      self
    }

    fn settle(&mut self) -> bool {
      self.document.layout_with_relevance();
      let _ = self.document.take_content_visibility_changes();
      self.components.follow_list_targets(&mut self.document)
    }

    fn target(&self) -> f32 {
      let request = self.document.requested_scroll(self.list);
      request.expect("a scroll is asked for").0.y
    }

    fn arrive(&mut self) {
      let requested = self.document.requested_scroll(self.list);
      self.document.take_commands();
      self.document.confirm();
      if let Some((target, ScrollBehavior::Smooth)) = requested {
        self.document.comes_to_rest(self.list, target);
      }
      assert!(!self.document.is_scroll_moving(self.list));
    }

    fn assert_ended(&mut self) {
      self.size(0..3, 33);
      assert!(!self.settle(), "nothing follows the target any more");
    }
  }

  const SMOOTH: &str = r#"{"position":10,"smooth":true}"#;
  const INSTANT: &str = r#"{"position":10}"#;

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_smooth_call_is_re_aimed_at_its_cell_and_keeps_its_offset_and_alignment() {
    for (params, before, after) in [
      (SMOOTH, 500.0, 350.0),
      (
        r#"{"position":10,"smooth":true,"alignTo":"middle"}"#,
        425.0,
        275.0,
      ),
      (
        r#"{"position":10,"smooth":true,"alignTo":"bottom","offset":7}"#,
        357.0,
        207.0,
      ),
    ] {
      let mut page = page();
      page.invoke("scrollToPosition", params);
      assert_eq!(page.target(), before, "{params}");
      assert!(!page.settle(), "nothing moved");
      page.size(0..5, 20);
      assert!(page.settle());
      assert_eq!(page.target(), after, "{params}");
      assert!(page.document.is_scroll_moving(page.list), "still a glide");
      assert!(!page.settle(), "one re-aim for one move");
    }
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_target_ends_once_the_scroll_arrived_and_the_cell_stands_there() {
    for params in [SMOOTH, INSTANT] {
      let mut page = page();
      page.invoke("scrollToPosition", params);
      page.size(0..5, 20);
      assert!(page.settle());
      page.arrive();
      assert!(!page.settle());
      assert_eq!(page.document.scroll_offset(page.list).y, 350.0);
      page.assert_ended();
    }
  }

  #[test]
  fn a_target_waits_for_the_cells_the_arrival_has_yet_to_build() {
    let mut page = page().without_anchoring();
    page.invoke("scrollToPosition", INSTANT);
    page.arrive();
    page.document.layout_with_relevance();
    assert!(page.document.has_pending_content_visibility_changes());
    assert!(!page.components.follow_list_targets(&mut page.document));
    page.size(0..5, 20);
    assert!(page.settle(), "still followed when they are built");
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_cell_that_changes_size_after_the_arrival_is_followed() {
    for params in [SMOOTH, INSTANT] {
      let mut page = page().without_anchoring();
      page.invoke("scrollToPosition", params);
      page.arrive();
      page.size(0..5, 20);
      assert!(page.settle(), "{params}");
      page.arrive();
      assert!(!page.settle());
      assert_eq!(page.document.scroll_offset(page.list).y, 350.0);
      page.assert_ended();
    }
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn an_anchor_correction_that_moved_the_list_with_its_cell_is_no_move() {
    let mut page = page();
    page.invoke("scrollToPosition", INSTANT);
    assert!(!page.settle());
    page.arrive();
    page.size(0..5, 20);
    assert!(!page.settle());
    assert_eq!(page.document.scroll_anchor_shift(page.list).y, -150.0);
    assert_eq!(page.document.scroll_offset(page.list).y, 350.0);
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn an_instant_call_is_re_aimed_without_an_animation() {
    let mut page = page();
    page.invoke("scrollToPosition", INSTANT);
    page.size(0..5, 20);
    assert!(page.settle());
    assert_eq!(page.document.scroll_offset(page.list).y, 350.0);
    assert!(!page.document.is_scroll_moving(page.list));
  }

  #[test]
  fn the_user_moving_the_list_ends_it() {
    let mut page = page();
    page.invoke("scrollToPosition", SMOOTH);
    page.document.take_commands();
    let (list, at) = (page.list, Vector2D::new(0.0, 130.0));
    page.document.user_moves(list, at, ScrollState::default());
    page.assert_ended();
    page.invoke("scrollToPosition", SMOOTH);
    page.size(0..5, 20);
    assert!(page.settle(), "a call made after it is followed");
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn another_scroll_of_the_list_ends_it() {
    for (name, params) in [
      ("scrollBy", r#"{"offset":30}"#),
      ("autoScroll", r#"{"rate":"60px","start":true}"#),
    ] {
      let mut page = page();
      page.invoke("scrollToPosition", SMOOTH);
      page.invoke(name, params);
      page.assert_ended();
    }
    let mut page = page();
    page.invoke("scrollToPosition", SMOOTH);
    page.invoke("scrollToPosition", r#"{"position":20,"smooth":true}"#);
    page.size(0..5, 20);
    assert!(page.settle());
    assert_eq!(page.target(), 850.0);
  }

  #[test]
  fn the_target_or_the_list_going_away_ends_it() {
    let mut page = page();
    page.invoke("scrollToPosition", SMOOTH);
    for cell in page.cells.split_off(5) {
      page.document.remove_element(cell);
    }
    page.assert_ended();

    let mut page = self::page();
    page.invoke("scrollToPosition", SMOOTH);
    page.document.remove_element(page.list);
    assert!(!page.settle());
  }

  #[test]
  fn a_cell_built_for_the_target_takes_its_place() {
    for (old, new, followed) in [
      (None, None, true),
      (None, Some("a"), true),
      (Some("a"), None, true),
      (Some("a"), Some("a"), true),
      (Some("a"), Some("b"), false),
    ] {
      let mut page = page();
      let placeholder = page.cells[10];
      if let Some(old) = old {
        page.document.set_attribute(placeholder, "item-key", old);
      }
      page.invoke("scrollToPosition", SMOOTH);
      let built = page.document.create_element("list-item");
      page.document.write_style(built, "height: 70px");
      if let Some(new) = new {
        page.document.set_attribute(built, "item-key", new);
      }
      page
        .document
        .insert_before(page.list, built, Some(placeholder));
      page.document.remove_element(placeholder);
      page.size(0..5, 20);
      assert_eq!(page.settle(), followed, "{old:?} {new:?}");
    }
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn cells_that_change_size_at_every_layout_are_followed_until_they_stop() {
    let mut page = page();
    page.invoke("scrollToPosition", SMOOTH);
    for height in 1_u8..=40 {
      page.size(0..5, usize::from(height));
      assert!(page.settle());
      assert_eq!(page.target(), 250.0 + 5.0 * f32::from(height));
    }
    page.arrive();
    assert!(!page.settle());
    page.assert_ended();
  }

  #[test]
  fn cells_that_never_stop_are_let_go_after_the_most_re_aims() {
    let mut page = page();
    page.invoke("scrollToPosition", SMOOTH);
    let mut reaims = 0;
    for turn in 0..2 * MOST_REAIMS as usize {
      page.size(0..1, 10 + turn % 2 * 20);
      reaims += u32::from(page.settle());
    }
    assert_eq!(reaims, MOST_REAIMS);
    page.assert_ended();
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_target_under_a_wrapper_is_followed_and_found_again_at_its_place() {
    for built_in_place in [false, true] {
      let mut page = page();
      let wrapper = page.document.create_element("wrapper");
      page
        .document
        .insert_before(page.list, wrapper, Some(page.cells[2]));
      for cell in page.cells[2..].iter().copied() {
        page.document.append_child(wrapper, cell);
      }
      page.settle();
      page.invoke("scrollToPosition", SMOOTH);
      assert_eq!(page.target(), 500.0);
      if built_in_place {
        let placeholder = page.cells[10];
        let built = page.document.create_element("list-item");
        page.document.write_style(built, "height: 50px");
        page
          .document
          .insert_before(wrapper, built, Some(placeholder));
        page.document.remove_element(placeholder);
      }
      page.size(0..5, 20);
      assert!(page.settle(), "built_in_place={built_in_place}");
      assert_eq!(page.target(), 350.0, "built_in_place={built_in_place}");
    }
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_target_moved_to_another_list_is_no_longer_followed_there() {
    for wrapped in [false, true] {
      let mut page = page().without_anchoring();
      page.invoke("scrollToPosition", SMOOTH);
      let other = child(&mut page.document, "list", "width: 100px; height: 200px");
      for _ in 0..5 {
        element_under(&mut page.document, other, "list-item", "height: 50px");
      }
      let parent = if wrapped {
        element_under(&mut page.document, other, "wrapper", "")
      } else {
        other
      };
      page.document.append_child(parent, page.cells[10]);
      assert!(!page.settle(), "{wrapped}");
      assert_eq!(page.target(), 500.0, "{wrapped}");
      page.size(0..5, 20);
      assert!(page.settle(), "the cell now at the place is followed");
      assert_eq!(page.target(), 350.0, "{wrapped}");
    }
  }

  #[test]
  #[expect(clippy::float_cmp, reason = "the expected values are exact")]
  fn a_keyed_target_is_found_by_its_key_before_its_place() {
    for inserted in [None, Some("b")] {
      let mut page = page().without_anchoring();
      let placeholder = page.cells[10];
      page.document.set_attribute(placeholder, "item-key", "a");
      page.invoke("scrollToPosition", SMOOTH);
      for key in [inserted, Some("a")] {
        let cell = page.document.create_element("list-item");
        page.document.write_style(cell, "height: 50px");
        if let Some(key) = key {
          page.document.set_attribute(cell, "item-key", key);
        }
        page
          .document
          .insert_before(page.list, cell, Some(placeholder));
      }
      page.document.remove_element(placeholder);
      assert!(page.settle(), "{inserted:?}");
      assert_eq!(page.target(), 550.0, "{inserted:?}");
    }
  }
}

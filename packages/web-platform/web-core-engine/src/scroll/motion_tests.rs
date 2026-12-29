// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests of what a document makes of the motion of a scroll container: the
//! events of a report, the offset it holds, what it settles after a layout, and
//! the commands it gives. The page is played by hand ([`super::played_page`]).

use euclid::default::Vector2D;

use super::played_page::{FLUNG, PRESSED, PlayedPage, REQUESTED, RUNS, SETTLES};
use super::{
  AutoScrollState, ScrollAction, ScrollBehavior, ScrollCommand, ScrollReport, ScrollState,
};
use crate::style::engine::StylesheetOrigin;
use crate::tree::document::tests::device;
use crate::tree::document::{Document, NodeId};

const PAGED: &str = "scroll-snap-type: y mandatory";

struct Page {
  document: PlayedPage,
  scroller: NodeId,
  rows: Vec<NodeId>,
  moved: (f32, bool),
}

fn scroller(css: &str, rows: &[f32]) -> (Document, NodeId, Vec<NodeId>) {
  let mut document = Document::new(device(), "page");
  document.add_stylesheet(
    "page { display: flex; width: 400px; height: 400px; }
     .scroller { display: flex; flex-direction: column; overflow: scroll;
                 width: 100px; height: 100px; }
     .row { flex-shrink: 0; width: 100px; scroll-snap-align: start; }",
    StylesheetOrigin::Author,
  );
  let root = document.document_element().id();
  let scroller = document.create_element("view");
  document.add_class(scroller, "scroller");
  document.set_inline_style(scroller, css);
  document.append_child(root, scroller);
  let rows = rows
    .iter()
    .map(|height| {
      let row = document.create_element("view");
      document.add_class(row, "row");
      document.set_inline_style(row, &format!("height: {height}px"));
      document.append_child(scroller, row);
      row
    })
    .collect();
  document.layout();
  (document, scroller, rows)
}

fn page(css: &str, rows: &[f32]) -> Page {
  let (document, scroller, rows) = scroller(css, rows);
  Page {
    document: PlayedPage::new(document),
    scroller,
    rows,
    moved: (0.0, false),
  }
}

fn long() -> Page {
  page("", &[5000.0])
}

fn pager(css: &str) -> Page {
  page(&format!("{PAGED}; {css}"), &[100.0; 6])
}

fn down(y: f32) -> Vector2D<f32> {
  Vector2D::new(0.0, y)
}

impl Page {
  fn at(&self) -> Vector2D<f32> {
    self.document.scroll_offset(self.scroller)
  }

  fn user_moves(&mut self, y: f32, state: ScrollState) {
    self.document.user_moves(self.scroller, down(y), state);
  }

  fn moves_to(&mut self, y: f32, state: ScrollState) {
    self.document.moves(self.scroller, down(y), state);
  }

  fn comes_to_rest(&mut self, y: f32) {
    self.document.comes_to_rest(self.scroller, down(y));
  }

  fn early_report(&self, y: f32) -> ScrollReport<NodeId> {
    ScrollReport {
      id: self.scroller,
      offset: down(y),
      delta: down(y) - self.document.shown_offset(self.scroller),
      ended: false,
      user_moved: true,
      state: PRESSED,
    }
  }

  fn hand_over(&mut self) -> Vec<ScrollAction> {
    let commands = self.document.take_commands();
    self.document.confirm();
    let action = |command: ScrollCommand<NodeId>| {
      assert_eq!(command.id, self.scroller);
      command.action
    };
    commands.into_iter().map(action).collect()
  }

  fn report(&mut self) {
    let taken = self.document.take_scroll_moves();
    assert!(taken.len() <= 1, "one entry for one container");
    if let Some(moved) = taken.first() {
      self.moved.0 += moved.delta.y;
      self.moved.1 |= moved.ended;
    }
    self.document.layout();
  }

  fn ask(&mut self, y: f32, behavior: ScrollBehavior) {
    self
      .document
      .scroll_to_with(self.scroller, down(y), behavior);
    self.report();
  }

  fn resize_row(&mut self, row: usize, height: f32) {
    self
      .document
      .set_inline_style(self.rows[row], &format!("height: {height}px"));
    self.document.layout();
    self.report();
  }

  fn moves(&mut self) -> (f32, bool) {
    self.report();
    std::mem::take(&mut self.moved)
  }

  fn is_moving(&self) -> bool {
    self.document.is_scroll_moving(self.scroller)
  }

  fn assert_agrees_at(&self, y: f32) {
    let shown = self.document.shown_offset(self.scroller);
    assert_eq!(self.at(), down(y), "the document");
    assert_eq!(shown, down(y), "the page");
  }
}

#[test]
fn an_instant_request_on_a_snapping_container_settles_after_its_report() {
  let mut page = pager("");
  page.moves();
  page.ask(140.0, ScrollBehavior::Instant);
  assert_eq!(page.at(), down(100.0));
  assert_eq!(page.moves(), (100.0, true));
  page.hand_over();
  page.assert_agrees_at(100.0);
}

#[test]
fn a_request_that_yields_to_a_pointer_is_dropped_under_a_press_or_a_fling() {
  let mut page = pager("");
  let to = down(300.0);
  let smooth = ScrollBehavior::Smooth;
  for held in [PRESSED, FLUNG] {
    page.user_moves(12.0, held);
    assert!(!page.document.scroll_to_yielding(page.scroller, to, smooth));
    assert_eq!(page.hand_over(), []);
  }
  page.moves_to(6.0, SETTLES);
  page.comes_to_rest(0.0);
  assert!(page.document.scroll_to_yielding(page.scroller, to, smooth));
  let glide = ScrollAction::Glide {
    to,
    yields_to_pointer: true,
    keeps_speed: false,
  };
  assert_eq!(page.hand_over(), [glide]);
}

#[test]
fn travel_over_the_circular_seam_is_one_way_and_one_scrollend() {
  let mut page = pager("overscroll-behavior-y: circular");
  page.ask(500.0, ScrollBehavior::Instant);
  page.moves();
  page.hand_over();
  page.user_moves(560.0, PRESSED);
  page.moves_to(590.0, SETTLES);
  assert_eq!(page.at(), down(590.0));
  page.document.send(ScrollReport {
    id: page.scroller,
    offset: down(0.0),
    delta: down(10.0),
    ended: true,
    user_moved: false,
    state: ScrollState::default(),
  });
  assert_eq!(page.at(), down(0.0));
  page.report();
  assert_eq!(page.moves(), (100.0, true));
}

#[test]
fn the_scrollend_of_a_scroll_that_settles_follows_its_glide() {
  let mut page = pager("");
  page.moves();
  page.user_moves(20.0, SETTLES);
  assert_eq!(page.moves(), (20.0, false));
  page.moves_to(70.0, SETTLES);
  assert_eq!(page.moves(), (50.0, false));
  page.comes_to_rest(100.0);
  page.report();
  assert_eq!(page.moves(), (30.0, true));
  assert_eq!(page.moves(), (0.0, false), "one scrollend");
}

#[test]
fn a_container_rests_only_after_the_press_ended() {
  let mut page = long();
  page.user_moves(12.0, PRESSED);
  assert_eq!(page.moves(), (12.0, false));
  assert!(page.is_moving());
  page.document.confirm();
  assert_eq!(page.moves(), (0.0, false), "still held");
  page.document.lets_go(page.scroller);
  assert!(!page.is_moving());
  assert_eq!(page.moves(), (0.0, true));
}

#[test]
fn a_layout_leaves_a_container_on_its_area_without_an_event() {
  let mut page = pager("overflow-anchor: none");
  page.ask(200.0, ScrollBehavior::Instant);
  page.moves();
  page.hand_over();
  page.resize_row(0, 150.0);
  assert_eq!(page.at(), down(250.0));
  assert_eq!(page.moves(), (0.0, false));
  assert_eq!(page.hand_over(), [ScrollAction::Shift { by: down(50.0) }]);
  page.assert_agrees_at(250.0);
}

#[test]
fn a_layout_that_takes_the_area_away_settles_on_another_with_events() {
  let mut page = pager("overflow-anchor: none");
  page.ask(200.0, ScrollBehavior::Instant);
  page.moves();
  page.hand_over();
  page.document.remove_element(page.rows[2]);
  page.resize_row(0, 60.0);
  assert_eq!(page.at(), down(160.0));
  assert_eq!(page.moves(), (-40.0, true));
  page.hand_over();
  page.assert_agrees_at(160.0);
}

#[test]
fn a_proximity_container_follows_its_area_only_when_it_stood_on_one() {
  for (at, after) in [(200.0, 250.0), (150.0, 150.0)] {
    let mut page = page(
      "scroll-snap-type: y proximity; overflow-anchor: none",
      &[100.0; 6],
    );
    page.ask(at, ScrollBehavior::Instant);
    assert_eq!(page.at(), down(at));
    page.resize_row(0, 150.0);
    assert_eq!(page.at(), down(after));
  }
}

#[test]
fn a_layout_settles_no_container_that_something_moves() {
  let waits = ScrollState {
    auto_scroll: AutoScrollState::Waits,
    ..ScrollState::default()
  };
  for state in [PRESSED, FLUNG, SETTLES, REQUESTED, RUNS, waits] {
    let mut page = pager("overflow-anchor: none");
    page.moves_to(30.0, state);
    page.resize_row(5, 120.0);
    assert_eq!(page.at(), down(30.0), "{state:?}");
    assert_eq!(page.hand_over(), [], "{state:?}");
    page.document.lets_go(page.scroller);
    page.resize_row(5, 100.0);
    assert_eq!(page.at(), down(0.0), "{state:?}");
  }
}

#[test]
fn a_change_of_the_snap_type_alone_settles_the_container() {
  let mut page = page("", &[100.0; 6]);
  page.ask(140.0, ScrollBehavior::Instant);
  page.document.set_inline_style(page.scroller, PAGED);
  page.document.layout();
  assert_eq!(page.at(), down(100.0));
}

#[test]
fn an_anchoring_shift_moves_a_container_in_motion_without_an_event() {
  for state in [FLUNG, REQUESTED, PRESSED] {
    let mut page = page("", &[200.0, 4000.0]);
    page.ask(300.0, ScrollBehavior::Instant);
    page.hand_over();
    page.moves_to(312.0, state);
    page.moves();
    page.resize_row(0, 250.0);
    assert_eq!(page.at(), down(362.0), "{state:?}");
    assert_eq!(page.moves(), (0.0, false), "{state:?}");
    let shift = ScrollAction::Shift { by: down(50.0) };
    assert_eq!(page.hand_over(), [shift], "{state:?}");
    page.assert_agrees_at(362.0);
    page.moves_to(372.0, state);
    page.assert_agrees_at(372.0);
    assert_eq!(page.moves(), (10.0, false), "{state:?}");
  }
}

#[test]
fn a_range_that_shrinks_clamps_a_gliding_container_without_a_command_or_an_event() {
  let mut page = page("overflow-anchor: none", &[1000.0]);
  page.ask(900.0, ScrollBehavior::Smooth);
  page.hand_over();
  page.moves_to(500.0, REQUESTED);
  assert_eq!(page.moves(), (500.0, false));
  page.resize_row(0, 300.0);
  assert_eq!(page.at(), down(200.0));
  assert_eq!(page.moves(), (0.0, false));
  assert!(page.is_moving());
  assert_eq!(page.hand_over(), []);
  page.assert_agrees_at(200.0);
  page.comes_to_rest(200.0);
  assert_eq!(page.moves(), (0.0, true));
}

#[test]
fn a_container_removed_in_motion_moves_no_more_and_has_no_event() {
  for state in [FLUNG, PRESSED] {
    let mut page = long();
    page.user_moves(12.0, state);
    page.document.remove_element(page.scroller);
    page.document.layout();
    assert!(!page.is_moving(), "{state:?}");
    assert!(page.document.take_scroll_moves().is_empty(), "{state:?}");
  }
}

#[test]
fn a_report_made_before_a_shift_is_moved_by_it() {
  let mut page = long();
  let early = page.early_report(40.0);
  page.document.scroll_to(page.scroller, down(25.0));
  page.document.send(early);
  assert_eq!(
    page.at(),
    down(65.0),
    "the shift counts on top of the report"
  );
  assert_eq!(page.moves(), (40.0, false), "a shift is no travel");
  assert_eq!(page.hand_over(), [ScrollAction::Shift { by: down(25.0) }]);
  page.assert_agrees_at(65.0);
}

#[test]
fn a_report_made_before_a_place_does_not_move_the_container_back() {
  let mut page = long();
  let early = page.early_report(40.0);
  page
    .document
    .scroll_to_with(page.scroller, down(700.0), ScrollBehavior::Instant);
  page.document.send(early);
  assert_eq!(page.at(), down(700.0));
  assert!(page.is_moving(), "the press goes on");
  assert_eq!(page.moves(), (700.0, false), "the jump, once");
  page.hand_over();
  page.user_moves(710.0, PRESSED);
  page.assert_agrees_at(710.0);
  assert_eq!(page.moves(), (10.0, false));
}

#[test]
fn a_smooth_request_counts_as_moving_before_any_report() {
  let mut page = long();
  let (id, to) = (page.scroller, down(700.0));
  let prepared = |page: &Page| {
    let window = page.document.scroll_relevance_window(id);
    window.expect("a scroll container").1.y
  };
  let before = prepared(&page);
  page.document.scroll_to_with(id, to, ScrollBehavior::Smooth);
  assert!(page.is_moving());
  assert!(
    !page
      .document
      .scroll_to_yielding(id, to, ScrollBehavior::Smooth),
    "one that yields gives way to it"
  );
  assert!(prepared(&page) > before, "content is prepared ahead of it");
  page.document.take_commands();
  assert!(page.is_moving(), "sent, not confirmed");
  page.moves_to(0.0, REQUESTED);
  assert!(page.is_moving(), "confirmed and running");
  page.comes_to_rest(700.0);
  assert!(!page.is_moving());
}

#[test]
fn a_settle_is_owed_after_a_rest_and_not_while_the_page_moves_the_container() {
  let mut page = pager("");
  page.user_moves(30.0, SETTLES);
  assert!(page.is_moving());
  assert!(!page.document.owes_scroll_settle(), "the page moves it");
  page.ask(130.0, ScrollBehavior::Smooth);
  assert!(!page.document.owes_scroll_settle(), "it is asked for");
  page.hand_over();
  page.comes_to_rest(130.0);
  assert!(page.document.owes_scroll_settle(), "it came to rest");
  let mut page = pager("");
  let to = down(130.0);
  page
    .document
    .scroll_to_with(page.scroller, to, ScrollBehavior::Instant);
  assert!(page.document.owes_scroll_settle());
  page.report();
  assert!(!page.document.owes_scroll_settle(), "a layout settled it");
  assert_eq!(page.at(), down(100.0));
}

#[test]
fn an_auto_scroll_counts_as_moving_before_any_report() {
  let mut page = long();
  let id = page.scroller;
  page.document.auto_scroll(id, 60.0, false, false);
  assert!(page.is_moving());
  page.document.take_commands();
  page.moves_to(0.0, RUNS);
  assert!(page.is_moving());
  page.document.auto_scroll(id, 0.0, false, false);
  assert!(!page.is_moving());
}

#[test]
fn a_move_the_user_made_before_a_request_does_not_end_its_aim() {
  let mut page = long();
  let id = page.scroller;
  let early = page.early_report(40.0);
  page
    .document
    .scroll_to_with(id, down(700.0), ScrollBehavior::Instant);
  page.document.aim_scroll(id);
  page.document.send(early);
  assert!(page.document.is_scroll_aimed(id));
  page.hand_over();
  page.moves_to(705.0, PRESSED);
  assert!(page.document.is_scroll_aimed(id), "not the user's move");
  page.user_moves(710.0, PRESSED);
  assert!(!page.document.is_scroll_aimed(id));
}

#[test]
fn a_range_that_shrank_and_grew_before_the_page_heard_of_it_still_clamps() {
  let mut page = page("", &[600.0]);
  page.user_moves(400.0, PRESSED);
  page.assert_agrees_at(400.0);
  page.resize_row(0, 200.0);
  assert_eq!(page.at(), down(100.0));
  page.resize_row(0, 600.0);
  assert_eq!(page.hand_over(), [ScrollAction::Shift { by: down(-300.0) }]);
  page.assert_agrees_at(100.0);
}

#[test]
fn a_container_without_a_box_for_one_layout_starts_again_on_both_sides() {
  let mut page = long();
  let id = page.scroller;
  page.user_moves(40.0, PRESSED);
  page.document.auto_scroll(id, 60.0, false, false);
  page.document.set_inline_style(id, "display: none");
  page.document.layout();
  page.document.set_inline_style(id, "");
  page.document.layout();
  let stops = ScrollAction::AutoScroll {
    rate: 0.0,
    horizontal: false,
    stop_at_edge: false,
  };
  assert_eq!(
    page.hand_over(),
    [
      ScrollAction::Place { to: down(40.0) },
      stops,
      ScrollAction::Shift { by: down(-40.0) }
    ]
  );
  page.assert_agrees_at(0.0);
  assert!(!page.is_moving());
}

#[test]
fn a_container_that_is_none_for_one_layout_keeps_its_offset_on_both_sides() {
  let mut page = long();
  let id = page.scroller;
  page.user_moves(40.0, PRESSED);
  page.document.lets_go(id);
  page
    .document
    .scroll_to_with(id, down(700.0), ScrollBehavior::Smooth);
  page.document.take_commands();
  page.moves_to(40.0, REQUESTED);
  page.document.set_inline_style(id, "overflow: visible");
  page.document.layout();
  assert!(!page.is_moving());
  page.document.set_inline_style(id, "");
  page.document.layout();
  assert_eq!(page.hand_over(), [ScrollAction::Place { to: down(40.0) }]);
  page.assert_agrees_at(40.0);
  assert!(!page.is_moving(), "the glide is gone");
}

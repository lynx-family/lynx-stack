// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests of a document that drives its scrolls, on a clock each test sets:
//! pointer and wheel input, flings, glides, auto-scrolls, snapping, and what a
//! layout does to a motion.

use euclid::default::{Point2D, Vector2D};

use super::{PointerAnswer, ScrollBehavior, WheelAnswer, WheelUnit};
use crate::input::PointerKind;
use crate::style::engine::StylesheetOrigin;
use crate::tree::document::tests::device;
use crate::tree::document::{Document, NodeId};

const FRAME: f64 = 1.0 / 60.0;

const PAGED: &str = "scroll-snap-type: y mandatory";

struct Page {
  document: Document,
  scroller: NodeId,
  rows: Vec<NodeId>,
  now: f64,
  moved: (f32, bool),
}

fn page(css: &str, rows: &[f32]) -> Page {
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
  Page {
    document,
    scroller,
    rows,
    now: 10.0,
    moved: (0.0, false),
  }
}

fn long() -> Page {
  page("", &[5000.0])
}

fn pager(css: &str) -> Page {
  page(&format!("{PAGED}; {css}"), &[100.0; 6])
}

impl Page {
  fn y(&self) -> f32 {
    self.document.scroll_offset(self.scroller).y
  }

  fn touch(&mut self, y: f32) -> PointerAnswer {
    self.press(PointerKind::Touch, self.scroller, y)
  }

  fn press(&mut self, kind: PointerKind, target: NodeId, y: f32) -> PointerAnswer {
    let at = Point2D::new(50.0, y);
    self
      .document
      .pointer_down(target, 1, kind, at, self.now, false)
  }

  fn drag_to(&mut self, y: f32) -> PointerAnswer {
    self.now += FRAME;
    let at = Point2D::new(50.0, y);
    self.document.pointer_move(1, at, self.now, false)
  }

  fn release(&mut self) -> PointerAnswer {
    self.document.pointer_up(1, self.now)
  }

  fn rest_then_release(&mut self) -> PointerAnswer {
    self.now += 1.0;
    self.release()
  }

  fn drag_by(&mut self, travel: f32) {
    self.touch(500.0);
    self.drag_to(500.0 - travel - 8.0_f32.copysign(travel));
    self.rest_then_release();
  }

  fn flick(&mut self, step: f32) {
    self.touch(500.0);
    for index in 1_u8..=5 {
      self.drag_to(500.0 - step * f32::from(index));
    }
    self.release();
  }

  fn wheel(&mut self, y: f32) -> bool {
    self.document.scroll_wheel(
      self.scroller,
      Vector2D::new(0.0, y),
      WheelUnit::Pixel,
      self.now,
      false,
    ) == WheelAnswer::Moved
  }

  fn frame(&mut self) -> bool {
    self.now += FRAME;
    self.document.advance_scrolls(self.now);
    self.report();
    self.document.scrolls_move()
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

  fn run(&mut self) -> f32 {
    for _ in 0..1000 {
      if !self.frame() {
        return self.y();
      }
    }
    panic!("still moving at {}", self.y());
  }

  fn ask(&mut self, y: f32, behavior: ScrollBehavior) {
    self
      .document
      .scroll_to_with(self.scroller, Vector2D::new(0.0, y), behavior);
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
}

fn close(value: f32, expected: f32) {
  assert!((value - expected).abs() < 0.01, "{value} for {expected}");
}

const NOTHING: PointerAnswer = PointerAnswer {
  tracked: true,
  consumed: false,
  stopped: false,
};

const CONSUMED: PointerAnswer = PointerAnswer {
  tracked: true,
  consumed: true,
  stopped: false,
};

const STOPPED: PointerAnswer = PointerAnswer {
  tracked: true,
  consumed: false,
  stopped: true,
};

const fn ended(answer: PointerAnswer) -> PointerAnswer {
  PointerAnswer {
    tracked: false,
    ..answer
  }
}

#[test]
fn a_drag_starts_past_the_slop_and_then_follows_the_pointer() {
  let mut page = long();
  assert_eq!(page.touch(500.0), NOTHING);
  assert_eq!(page.drag_to(493.0), NOTHING);
  assert_eq!(page.drag_to(492.0), NOTHING);
  assert_eq!(page.drag_to(480.0), CONSUMED);
  close(page.y(), 12.0);
  page.drag_to(470.0);
  close(page.y(), 22.0);
  assert_eq!(page.drag_to(471.0), CONSUMED);
  close(page.y(), 21.0);
  assert_eq!(page.rest_then_release(), ended(CONSUMED));
  assert!(!page.frame());
}

#[test]
fn a_drag_that_moves_nothing_is_not_consumed() {
  let mut page = long();
  page.touch(500.0);
  assert_eq!(page.drag_to(600.0), NOTHING);
  assert_eq!(page.release(), ended(NOTHING));
  assert!(!page.frame());
  assert_eq!(page.moves(), (0.0, false));
}

#[test]
fn a_prevented_move_scrolls_nothing_and_the_next_starts_from_it() {
  let mut page = long();
  page.touch(500.0);
  page.drag_to(480.0);
  page.now += FRAME;
  let at = Point2D::new(50.0, 400.0);
  page.document.pointer_move(1, at, page.now, true);
  close(page.y(), 12.0);
  page.drag_to(390.0);
  close(page.y(), 22.0);
}

#[test]
fn a_prevented_down_starts_no_drag_and_a_prevented_wheel_scrolls_nothing() {
  let mut page = long();
  let at = Point2D::new(50.0, 500.0);
  page
    .document
    .pointer_down(page.scroller, 1, PointerKind::Touch, at, page.now, true);
  assert_eq!(page.drag_to(400.0), PointerAnswer::default());
  let delta = Vector2D::new(0.0, 40.0);
  assert_eq!(
    page
      .document
      .scroll_wheel(page.scroller, delta, WheelUnit::Pixel, page.now, true),
    WheelAnswer::NoContainer
  );
  close(page.y(), 0.0);
}

#[test]
fn a_mouse_drag_scrolls_only_when_the_setting_is_on() {
  for (kind, setting, scrolls) in [
    (PointerKind::Mouse, false, false),
    (PointerKind::Mouse, true, true),
    (PointerKind::Touch, false, true),
    (PointerKind::Pen, false, true),
  ] {
    let mut page = long();
    page.document.set_mouse_drag_scrolls(setting);
    page.press(kind, page.scroller, 500.0);
    assert_eq!(page.drag_to(400.0).consumed, scrolls, "{kind:?} {setting}");
    assert_eq!(page.y() > 0.0, scrolls);
  }
}

#[test]
fn a_flick_goes_on_after_its_release_and_comes_to_rest() {
  let mut page = long();
  page.flick(20.0);
  let released_at = page.y();
  close(released_at, 92.0);
  assert!(page.frame());
  let first = page.y() - released_at;
  page.frame();
  let second = page.y() - released_at - first;
  assert!(first > second && second > 0.0, "{first} then {second}");
  let rest = page.run();
  let travel = super::curves::fling_travel(20.0 / (1000.0 / 60.0));
  assert!((rest - released_at - travel).abs() < 1.5, "{rest}");
}

#[test]
fn a_fling_ends_at_the_same_place_whatever_the_frame_rate() {
  let landing = |interval: f64| {
    let mut page = long();
    page.flick(20.0);
    while page.document.advance_scrolls(page.now) {
      page.now += interval;
    }
    page.y()
  };
  let (slow, fast) = (landing(1.0 / 30.0), landing(1.0 / 240.0));
  assert!((slow - fast).abs() < 1.5, "{slow} and {fast}");
}

#[test]
fn a_pointer_that_rested_before_its_release_leaves_no_fling() {
  let mut page = long();
  page.touch(500.0);
  page.drag_to(480.0);
  page.drag_to(460.0);
  page.rest_then_release();
  assert!(!page.frame());
  close(page.y(), 32.0);
}

#[test]
fn a_fling_into_an_edge_stops_there() {
  let mut page = page("", &[250.0]);
  page.flick(20.0);
  close(page.run(), 150.0);
}

#[test]
fn a_down_on_a_flinging_scroller_stops_it_and_gives_no_tap() {
  let mut page = long();
  page.flick(20.0);
  page.frame();
  let at = page.y();
  assert_eq!(page.touch(300.0), STOPPED);
  assert!(page.document.is_scroll_moving(page.scroller));
  page.frame();
  close(page.y(), at);
  assert_eq!(page.release(), ended(STOPPED));
  assert!(!page.frame());
  close(page.y(), at);
}

#[test]
fn a_mouse_press_that_may_not_drag_stops_a_fling_too() {
  let mut page = long();
  page.flick(20.0);
  page.frame();
  assert_eq!(
    page.press(PointerKind::Mouse, page.scroller, 300.0),
    STOPPED
  );
  let at = page.y();
  assert_eq!(page.drag_to(200.0), STOPPED);
  close(page.y(), at);
}

#[test]
fn a_press_that_stops_a_settling_glide_gives_no_tap_and_settles_again_on_release() {
  let mut page = pager("");
  page.drag_by(60.0);
  page.frame();
  page.frame();
  page.frame();
  let at = page.y();
  assert!(at > 60.0 && at < 100.0, "{at}");
  assert_eq!(page.touch(300.0), STOPPED);
  page.frame();
  close(page.y(), at);
  assert_eq!(page.release(), ended(STOPPED));
  close(page.run(), 100.0);
}

#[test]
fn a_press_on_a_requested_glide_does_not_stop_it_and_the_tap_is_delivered() {
  let mut page = long();
  page.ask(400.0, ScrollBehavior::Smooth);
  page.frame();
  page.frame();
  assert_eq!(page.touch(300.0), NOTHING);
  page.frame();
  assert_eq!(page.release(), ended(NOTHING));
  close(page.run(), 400.0);
}

#[test]
fn the_first_step_of_a_drag_takes_a_requested_glide_over() {
  let mut page = long();
  page.ask(400.0, ScrollBehavior::Smooth);
  for _ in 0..6 {
    page.frame();
  }
  let at = page.y();
  page.touch(500.0);
  assert_eq!(page.drag_to(482.0), CONSUMED);
  close(page.y(), at + 10.0);
  page.rest_then_release();
  assert!(!page.frame());
  close(page.y(), at + 10.0);
}

#[test]
fn a_wheel_glide_is_stopped_by_a_press() {
  let mut page = pager("");
  page.wheel(20.0);
  for _ in 0..9 {
    page.frame();
  }
  assert!(page.y() > 20.0 && page.y() < 100.0);
  assert_eq!(page.touch(300.0), STOPPED);
}

#[test]
fn a_quiet_release_settles_on_the_nearest_position() {
  for (travel, landing) in [(40.0, 0.0), (60.0, 100.0), (140.0, 100.0), (180.0, 200.0)] {
    let mut page = pager("");
    page.drag_by(travel);
    close(page.y(), travel);
    page.frame();
    page.frame();
    assert!((page.y() - landing).abs() > 0.5, "a glide, not a jump");
    close(page.run(), landing);
  }
}

#[test]
fn a_flick_lands_on_a_position_and_passes_no_always_stop() {
  let mut free = pager("");
  free.flick(20.0);
  let landing = free.run();
  close(landing % 100.0, 0.0);
  assert!(landing > 200.0, "{landing}");

  let mut stopping = pager("");
  stopping.document.add_stylesheet(
    ".row { scroll-snap-stop: always; }",
    StylesheetOrigin::Author,
  );
  stopping.document.layout();
  stopping.flick(20.0);
  close(stopping.run(), 100.0);
}

#[test]
fn a_flick_on_a_pager_never_goes_past_its_landing() {
  let mut page = pager("");
  page.flick(8.0);
  let mut previous = page.y();
  while page.frame() {
    assert!(page.y() >= previous && page.y() <= 300.0);
    previous = page.y();
  }
  close(page.y(), 300.0);
}

#[test]
fn an_instant_request_ends_a_fling_and_during_a_drag_the_drag_goes_on_from_it() {
  let mut page = long();
  page.flick(20.0);
  page.frame();
  page.ask(1000.0, ScrollBehavior::Instant);
  close(page.y(), 1000.0);
  assert!(!page.frame());

  page.touch(500.0);
  page.drag_to(482.0);
  close(page.y(), 1010.0);
  page.ask(2000.0, ScrollBehavior::Instant);
  assert!(page.drag_to(472.0).consumed);
  close(page.y(), 2010.0);
}

#[test]
fn an_instant_request_on_a_snapping_container_settles_after_its_report() {
  let mut page = pager("");
  page.moves();
  page.ask(140.0, ScrollBehavior::Instant);
  close(page.y(), 100.0);
  assert_eq!(page.moves(), (100.0, true));
}

#[test]
fn a_smooth_request_glides_to_the_position_nearest_its_target() {
  let mut page = pager("");
  page.ask(260.0, ScrollBehavior::Smooth);
  close(page.y(), 0.0);
  assert!(page.frame());
  page.frame();
  assert!(page.y() > 0.0 && page.y() < 300.0);
  close(page.run(), 300.0);
}

#[test]
fn a_repeated_smooth_request_to_where_the_container_glides_keeps_the_glide() {
  let run = |again: bool| {
    let mut page = long();
    page.ask(400.0, ScrollBehavior::Smooth);
    for _ in 0..5 {
      page.frame();
      if again {
        page.ask(400.0, ScrollBehavior::Smooth);
      }
    }
    page.y()
  };
  close(run(true), run(false));
}

#[test]
fn a_request_that_yields_to_a_pointer_is_dropped_under_a_finger() {
  let mut page = pager("");
  let to = Vector2D::new(0.0, 300.0);
  page.touch(500.0);
  page.drag_to(480.0);
  let asked = page
    .document
    .scroll_to_yielding(page.scroller, to, ScrollBehavior::Smooth);
  assert!(!asked);
  page.rest_then_release();
  close(page.run(), 0.0);
  assert!(
    page
      .document
      .scroll_to_yielding(page.scroller, to, ScrollBehavior::Smooth)
  );
  close(page.run(), 300.0);
}

#[test]
fn a_glide_crosses_the_circular_seam() {
  let mut page = pager("overscroll-behavior-y: circular");
  page.ask(500.0, ScrollBehavior::Instant);
  page.moves();
  page.drag_by(60.0);
  close(page.y(), 560.0);
  let mut seen = Vec::new();
  while page.frame() {
    seen.push(page.y());
  }
  close(page.y(), 0.0);
  assert!(
    seen.iter().all(|at| *at >= 560.0 || *at < 1.0),
    "forward across the seam: {seen:?}"
  );
  let (delta, ended) = page.moves();
  close(delta, 100.0);
  assert!(ended);
}

#[test]
fn a_smooth_request_on_a_circular_axis_goes_the_shorter_way() {
  let mut page = pager("overscroll-behavior-y: circular");
  page.ask(500.0, ScrollBehavior::Smooth);
  page.frame();
  page.frame();
  assert!(page.y() > 500.0, "backward across the seam: {}", page.y());
  close(page.run(), 500.0);
  close(page.moves().0, -100.0);
}

#[test]
fn a_fling_on_a_circular_axis_runs_past_the_end() {
  let mut page = page("overscroll-behavior-y: circular", &[300.0]);
  page.flick(20.0);
  let mut travelled = page.moves().0;
  while page.frame() {
    travelled += page.moves().0;
  }
  assert!(travelled > 600.0, "{travelled}");
  assert!((travelled.rem_euclid(300.0) - page.y()).abs() < 0.1);
}

#[test]
fn a_drag_back_over_the_seam_settles_from_where_it_began() {
  let mut page = pager("overscroll-behavior-y: circular");
  page.drag_by(-60.0);
  close(page.y(), 540.0);
  close(page.run(), 500.0);
}

#[test]
fn a_wheel_sequence_of_small_steps_turns_one_page() {
  for (step, count, landing) in [(20.0, 1_u8, 100.0), (5.0, 6, 100.0), (-5.0, 3, 0.0)] {
    let mut page = pager("");
    if step < 0.0 {
      page.ask(100.0, ScrollBehavior::Instant);
    }
    let start = page.y();
    for index in 1..=count {
      page.wheel(step);
      close(page.y(), start + step * f32::from(index));
      page.now += 0.05;
      page.document.advance_scrolls(page.now);
    }
    close(page.run(), landing);
  }
}

#[test]
fn a_wheel_sequence_settles_nearest_to_where_it_ended() {
  for (total, landing) in [(230.0, 200.0), (270.0, 300.0), (900.0, 500.0)] {
    let mut page = pager("");
    for _ in 0..10 {
      page.wheel(total / 10.0);
      page.frame();
    }
    close(page.y(), total.min(500.0));
    close(page.run(), landing);
  }
}

#[test]
fn a_wheel_sequence_passes_no_always_stop() {
  let mut page = pager("");
  page.document.add_stylesheet(
    ".row { scroll-snap-stop: always; }",
    StylesheetOrigin::Author,
  );
  page.document.layout();
  page.wheel(270.0);
  close(page.run(), 100.0);
}

#[test]
fn a_wheel_on_a_proximity_container_out_of_range_stays_where_it_ended() {
  let mut page = page("scroll-snap-type: y proximity", &[100.0; 6]);
  page.wheel(50.0);
  close(page.run(), 50.0);
  page.wheel(20.0);
  close(page.run(), 100.0);
}

#[test]
fn a_wheel_ends_a_glide_where_the_wheel_puts_it() {
  let mut page = long();
  page.ask(1000.0, ScrollBehavior::Smooth);
  for _ in 0..5 {
    page.frame();
  }
  let at = page.y();
  page.wheel(30.0);
  close(page.y(), at + 30.0);
  close(page.run(), at + 30.0);
}

#[test]
fn the_scrollend_of_a_wheel_sequence_follows_its_settling_glide() {
  let mut page = pager("");
  page.moves();
  page.wheel(20.0);
  assert_eq!(page.moves(), (20.0, false));
  let quiet = page.now + 0.1;
  let mut ended = Vec::new();
  let mut total = 20.0;
  while page.frame() {
    let (delta, end) = page.moves();
    total += delta;
    assert!(!end);
    ended.push(page.now);
  }
  let (delta, end) = page.moves();
  assert!(end && page.now > quiet + 0.1);
  close(total + delta, 100.0);
  assert_eq!(page.moves(), (0.0, false), "one scrollend");
}

#[test]
fn a_container_rests_only_after_the_finger_left_and_the_motion_ended() {
  let mut page = long();
  page.touch(500.0);
  page.drag_to(480.0);
  assert_eq!(page.moves(), (12.0, false));
  page.now += 5.0;
  page.document.advance_scrolls(page.now);
  assert_eq!(page.moves(), (0.0, false), "still held");
  page.release();
  assert_eq!(page.moves(), (0.0, true));
}

#[test]
fn an_adopted_move_stops_the_motion() {
  let adopt = |page: &mut Page, y: f32, at_rest: bool| {
    page
      .document
      .place_adopted_scroll(page.scroller, Vector2D::new(0.0, y), at_rest);
  };
  let mut fling = long();
  fling.flick(20.0);
  fling.frame();
  let at = fling.y();
  adopt(&mut fling, at, true);
  assert!(fling.frame(), "an echo is no move");
  adopt(&mut fling, 700.0, true);
  assert!(!fling.frame());
  close(fling.y(), 700.0);

  let mut glide = pager("");
  glide.ask(500.0, ScrollBehavior::Smooth);
  glide.frame();
  adopt(&mut glide, 20.0, false);
  glide.document.advance_scrolls(glide.now);
  close(glide.y(), 20.0);
  adopt(&mut glide, 30.0, false);
  adopt(&mut glide, 30.0, true);
  close(glide.run(), 100.0);
}

#[test]
fn an_auto_scroll_moves_at_its_rate_and_ends_on_its_edge() {
  let mut page = page("", &[200.0]);
  page.document.auto_scroll(page.scroller, 60.0, false, true);
  page.frame();
  let start = page.now;
  for _ in 0..30 {
    page.frame();
  }
  #[expect(clippy::cast_possible_truncation, reason = "half a second")]
  let expected = ((page.now - start) * 60.0) as f32;
  assert!((page.y() - expected).abs() <= 1.1, "{}", page.y());
  close(page.run(), 100.0);
  assert!(page.moves().1);
}

#[test]
fn an_auto_scroll_that_does_not_stop_waits_at_its_edge_for_a_longer_range() {
  let mut page = page("", &[120.0]);
  page
    .document
    .auto_scroll(page.scroller, 600.0, false, false);
  close(page.run(), 20.0);
  page.resize_row(0, 200.0);
  assert!(page.document.scrolls_move());
  close(page.run(), 100.0);
}

#[test]
fn an_auto_scroll_yields_to_a_drag_and_goes_on_after_it() {
  let mut page = long();
  page.document.auto_scroll(page.scroller, 60.0, false, true);
  for _ in 0..10 {
    page.frame();
  }
  assert_eq!(page.touch(500.0), NOTHING, "a press does not stop it");
  page.drag_to(480.0);
  let at = page.y();
  for _ in 0..10 {
    page.frame();
  }
  close(page.y(), at);
  page.rest_then_release();
  for _ in 0..10 {
    page.frame();
  }
  assert!(page.y() > at);
  page.document.auto_scroll(page.scroller, 0.0, false, true);
  assert!(!page.frame());
}

#[test]
fn a_layout_leaves_a_container_on_its_area_without_an_event() {
  let mut page = pager("overflow-anchor: none");
  page.ask(200.0, ScrollBehavior::Instant);
  page.moves();
  page.resize_row(0, 150.0);
  close(page.y(), 250.0);
  assert_eq!(page.moves(), (0.0, false));
}

#[test]
fn a_layout_that_takes_the_area_away_settles_on_another_with_events() {
  let mut page = pager("overflow-anchor: none");
  page.ask(200.0, ScrollBehavior::Instant);
  page.moves();
  page.document.remove_element(page.rows[2]);
  page.resize_row(0, 60.0);
  close(page.y(), 160.0);
  assert_eq!(page.moves(), (-40.0, true));
}

#[test]
fn a_proximity_container_follows_its_area_only_when_it_stood_on_one() {
  for (at, after) in [(200.0, 250.0), (150.0, 150.0)] {
    let mut page = page(
      "scroll-snap-type: y proximity; overflow-anchor: none",
      &[100.0; 6],
    );
    page.ask(at, ScrollBehavior::Instant);
    close(page.y(), at);
    page.resize_row(0, 150.0);
    close(page.y(), after);
  }
}

#[test]
fn a_layout_settles_no_container_that_something_moves() {
  let mut page = pager("overflow-anchor: none");
  page.touch(500.0);
  page.drag_to(462.0);
  page.resize_row(5, 120.0);
  close(page.y(), 30.0);
  page.rest_then_release();
  page.frame();
  page.frame();
  let at = page.y();
  page.resize_row(5, 100.0);
  close(page.y(), at);
  close(page.run(), 0.0);

  page.document.auto_scroll(page.scroller, 60.0, false, true);
  for _ in 0..20 {
    page.frame();
  }
  let at = page.y();
  assert!(at > 0.0);
  page.resize_row(5, 120.0);
  close(page.y(), at);
}

#[test]
fn a_change_of_the_snap_type_alone_settles_the_container() {
  let mut page = page("", &[100.0; 6]);
  page.ask(140.0, ScrollBehavior::Instant);
  page.document.set_inline_style(page.scroller, PAGED);
  page.document.layout();
  close(page.y(), 100.0);
}

#[test]
fn an_anchoring_shift_moves_a_fling_and_a_glide_target() {
  let mut glide = page("", &[200.0, 2000.0]);
  glide.ask(300.0, ScrollBehavior::Instant);
  glide.ask(800.0, ScrollBehavior::Smooth);
  glide.frame();
  glide.frame();
  let at = glide.y();
  glide.moves();
  glide.resize_row(0, 250.0);
  close(glide.y(), at + 50.0);
  assert_eq!(glide.moves(), (0.0, false), "no event for the correction");
  close(glide.run(), 850.0);

  let landing = |shifts: bool| {
    let mut fling = page("", &[200.0, 4000.0]);
    fling.ask(300.0, ScrollBehavior::Instant);
    fling.flick(20.0);
    fling.frame();
    if shifts {
      fling.resize_row(0, 250.0);
    }
    fling.run()
  };
  close(landing(true), landing(false) + 50.0);
}

#[test]
fn a_drag_goes_on_from_an_anchoring_shift() {
  let mut page = page("", &[200.0, 2000.0]);
  page.ask(300.0, ScrollBehavior::Instant);
  page.touch(500.0);
  page.drag_to(480.0);
  close(page.y(), 312.0);
  page.resize_row(0, 250.0);
  close(page.y(), 362.0);
  page.drag_to(470.0);
  close(page.y(), 372.0);
}

struct Nested {
  document: Document,
  pager: NodeId,
  list: NodeId,
  now: f64,
}

fn list_in_a_pager(css: &str) -> Nested {
  let mut document = Document::new(device(), "page");
  document.add_stylesheet(
    &format!(
      "page {{ display: flex; width: 100px; height: 100px; }}
       .pager {{ display: flex; overflow: scroll; width: 100px; height: 100px;
                 scroll-snap-type: x mandatory; }}
       .list {{ display: flex; flex-direction: column; flex-shrink: 0; overflow: scroll;
                width: 100px; height: 100px; scroll-snap-align: start; scroll-snap-stop: always; }}
       .content {{ flex-shrink: 0; width: 100px; height: 900px; }}
       {css}"
    ),
    StylesheetOrigin::Author,
  );
  let root = document.document_element().id();
  let pager = document.create_element("view");
  document.add_class(pager, "pager");
  document.append_child(root, pager);
  for _ in 0..4 {
    let list = document.create_element("view");
    document.add_class(list, "list");
    document.append_child(pager, list);
    let content = document.create_element("view");
    document.add_class(content, "content");
    document.append_child(list, content);
  }
  document.layout();
  let list = document.get(pager).expect("the pager").child_ids()[0];
  Nested {
    document,
    pager,
    list,
    now: 1.0,
  }
}

impl Nested {
  fn drag(&mut self, to: &[(f32, f32)]) -> PointerAnswer {
    let from = Point2D::new(500.0, 500.0);
    self
      .document
      .pointer_down(self.list, 1, PointerKind::Touch, from, self.now, false);
    self.drag_on(to)
  }

  fn drag_on(&mut self, to: &[(f32, f32)]) -> PointerAnswer {
    let mut answer = NOTHING;
    for &(x, y) in to {
      self.now += FRAME;
      let at = Point2D::new(500.0 - x, 500.0 - y);
      answer = self.document.pointer_move(1, at, self.now, false);
    }
    answer
  }

  fn release(&mut self) {
    self.document.pointer_up(1, self.now);
  }

  fn frame(&mut self) -> bool {
    self.now += FRAME;
    self.document.advance_scrolls(self.now);
    self.document.take_scroll_moves();
    self.document.layout();
    self.document.scrolls_move()
  }

  fn offsets(&self) -> ((f32, f32), (f32, f32)) {
    (
      self.document.scroll_offset(self.pager).to_tuple(),
      self.document.scroll_offset(self.list).to_tuple(),
    )
  }
}

#[test]
fn the_container_that_took_the_drag_snaps_at_its_release() {
  let mut page = list_in_a_pager("");
  page.drag(&[(15.0, 0.0), (30.0, 0.0), (45.0, 0.0), (60.0, 0.0)]);
  page.release();
  while page.frame() {
    assert!(page.offsets().0.0 <= 100.0, "one page");
  }
  assert_eq!(page.offsets(), ((100.0, 0.0), (0.0, 0.0)));
}

#[test]
fn a_mostly_vertical_drag_on_a_list_in_a_pager_does_not_move_the_pager() {
  let mut page = list_in_a_pager("");
  assert_eq!(page.drag(&[(10.0, 20.0), (40.0, 60.0)]), CONSUMED);
  let (pager, list) = page.offsets();
  assert_eq!(pager, (0.0, 0.0));
  close(list.0, 0.0);
  assert!(list.1 > 50.0);
}

#[test]
fn a_mostly_horizontal_drag_on_a_list_in_a_pager_turns_the_pager_and_leaves_the_list() {
  let mut page = list_in_a_pager("");
  page.drag(&[(20.0, 10.0), (80.0, 40.0)]);
  page.now += 1.0;
  page.release();
  while page.frame() {}
  assert_eq!(page.offsets(), ((100.0, 0.0), (0.0, 0.0)));
}

#[test]
fn a_locked_drag_keeps_its_axis_when_the_finger_later_moves_along_the_other() {
  let mut page = list_in_a_pager("");
  page.drag(&[(0.0, 20.0)]);
  close(page.offsets().1.1, 12.0);
  page.drag_on(&[(60.0, 20.0), (90.0, 30.0)]);
  assert_eq!(page.offsets().0, (0.0, 0.0));
  close(page.offsets().1.1, 22.0);
}

#[test]
fn a_drag_with_equal_travel_on_both_axes_locks_to_the_vertical_one() {
  let mut page = list_in_a_pager("");
  page.drag(&[(20.0, 20.0)]);
  assert_eq!(page.offsets().0, (0.0, 0.0));
  assert!(page.offsets().1.1 > 0.0);
}

#[test]
fn a_container_that_scrolls_both_axes_is_dragged_freely() {
  let mut page = list_in_a_pager(".content { width: 900px; }");
  page.drag(&[(30.0, 40.0), (50.0, 50.0)]);
  let (pager, list) = page.offsets();
  assert_eq!(pager, (0.0, 0.0));
  close(list.0, 30.0 * 0.84 + 20.0);
  close(list.1, 40.0 * 0.84 + 10.0);
}

#[test]
fn a_diagonal_drag_where_only_one_axis_can_scroll_scrolls_that_axis() {
  let mut page = list_in_a_pager(".pager { overflow: hidden; }");
  assert_eq!(page.drag(&[(40.0, 30.0)]), CONSUMED);
  let (pager, list) = page.offsets();
  assert_eq!(pager, (0.0, 0.0));
  close(list.1, 30.0 * 0.84);

  let mut page = list_in_a_pager(".content { height: 50px; }");
  assert_eq!(page.drag(&[(30.0, 40.0)]), CONSUMED);
  close(page.offsets().0.0, 30.0 * 0.84);
}

#[test]
fn a_locked_release_flings_only_the_locked_axis() {
  let mut page = list_in_a_pager("");
  page.drag(&[(10.0, 20.0), (25.0, 40.0), (40.0, 60.0), (55.0, 80.0)]);
  let released_at = page.offsets().1.1;
  page.release();
  while page.frame() {
    assert_eq!(page.offsets().0, (0.0, 0.0));
  }
  assert!(page.offsets().1.1 > released_at + 100.0);
}

#[test]
fn a_diagonal_wheel_is_not_locked() {
  let mut page = list_in_a_pager("");
  let delta = Vector2D::new(20.0, 60.0);
  page
    .document
    .scroll_wheel(page.list, delta, WheelUnit::Pixel, page.now, false);
  assert_eq!(page.offsets(), ((20.0, 0.0), (0.0, 60.0)));
}

#[test]
fn a_range_that_shrinks_ends_a_glide_at_its_new_end() {
  let mut page = page("overflow-anchor: none", &[1000.0]);
  page.ask(900.0, ScrollBehavior::Smooth);
  page.frame();
  page.resize_row(0, 300.0);
  close(page.run(), 200.0);
}

#[test]
fn a_container_removed_during_a_drag_ends_its_motion() {
  let mut page = long();
  page.flick(20.0);
  page.document.remove_element(page.scroller);
  page.document.layout();
  assert!(!page.frame());

  let mut page = long();
  page.touch(500.0);
  page.drag_to(480.0);
  page.document.remove_element(page.scroller);
  page.document.layout();
  page.drag_to(460.0);
  page.release();
  assert!(!page.frame());
  assert!(page.document.take_scroll_moves().is_empty());
}

#[test]
fn a_down_whose_release_was_lost_ends_the_press_before_it() {
  let mut page = pager("");
  page.touch(500.0);
  page.drag_to(432.0);
  page.now += 1.0;
  assert_eq!(page.touch(500.0), STOPPED, "the glide of the lost release");
  page.release();
  close(page.run(), 100.0);
}

#[test]
fn input_that_is_no_number_changes_nothing() {
  let mut page = long();
  page.touch(500.0);
  page.drag_to(f32::NAN);
  assert!(!page.wheel(f32::INFINITY));
  page.drag_to(480.0);
  close(page.y(), 12.0);
}

#[test]
fn a_cancelled_drag_flings_nothing_and_settles() {
  let mut page = long();
  page.touch(500.0);
  for step in 1_u8..=5 {
    page.drag_to(500.0 - 20.0 * f32::from(step));
  }
  let answer = page.document.pointer_cancel(1, page.now);
  assert_eq!(answer, ended(CONSUMED));
  close(page.y(), 92.0);
  assert!(!page.document.scrolls_move());

  let mut page = pager("");
  page.touch(500.0);
  page.drag_to(422.0);
  close(page.y(), 70.0);
  page.document.pointer_cancel(1, page.now);
  page.run();
  close(page.y(), 100.0);
}

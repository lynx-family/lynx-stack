// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the document and the page say to each other of scrolling, as flat
//! arrays of numbers. The page's side is
//! `web-core-wasm/ts/scroll/machine/wire.ts`. `ops-v5.bin` and
//! `scroll-reports.json` in `web-core-wasm/tests/data/` are what the tests of
//! both sides compare with.
//!
//! A container's data and a command are 32-bit words, `f32` by its bits, since
//! they are operands of an op of a flush.
//!
//! A container, without its id:
//! 0, 1: offset x, y. 2, 3: scrollport width, height. 4, 5: size of the
//! scrolling area. 6: flags, 1 and 2 the axes x and y the user can scroll, 4
//! and 8 those that chain, 16 and 32 the circular ones, two bits from bit 6 and
//! two from bit 8 the capture of x and y (`ScrollCapture` in its order), 1024
//! and 2048 an x and a y snap table. Then those tables, each: the number of
//! points, flags (1 mandatory, 2 with a period), the period, and per point min,
//! max and 1 for `stop`.
//!
//! A command: 0 id, 1 number, 2 action, 3 and 4 two `f32`, 5 flags.
//! Action 0 shifts by (3, 4). Action 1 places at (3, 4). Action 2 glides to
//! (3, 4), flags 1 yields to the pointer and 2 keeps its speed. Action 3
//! scrolls by itself at the rate 3, flags 1 horizontally and 2 to stop at the
//! edge.
//!
//! The reports of one message are `f64`, which has room for an id and an offset
//! alike. The document keeps an offset as `f32`:
//! 0: the number of the last command applied. Then 8 fields for each report:
//! 0 id. 1, 2: offset x, y. 3, 4: delta x, y. 5: flags. 6, 7: reach x, y.
//! The flags: 1 ended, 2 the user moved it, 4 pressed, 8 flung, 16 it settles,
//! 32 it runs to a requested place, 64 an auto-scroll waits, 128 an auto-scroll
//! runs.

use euclid::default::Vector2D;

use super::data::{
  AutoScrollState, ScrollAction, ScrollCommand, ScrollContainer, ScrollData, ScrollReport,
  ScrollReports, ScrollRun, ScrollState,
};
use super::snap_table::SnapTable;

const COMMAND_WORDS: usize = 6;
const REPORT_FIELDS: usize = 8;

fn bits<const N: usize>(set: [bool; N]) -> u32 {
  set
    .into_iter()
    .enumerate()
    .fold(0, |bits, (at, set)| bits | u32::from(set) << at)
}

const fn has(bits: u32, at: u32) -> bool {
  bits >> at & 1 != 0
}

fn push_snap_table(words: &mut Vec<u32>, table: &SnapTable) {
  let count = u32::try_from(table.points.len()).expect("the snap points of one axis fit in u32");
  words.extend([
    count,
    bits([table.mandatory, table.period.is_some()]),
    table.period.unwrap_or_default().to_bits(),
  ]);
  for point in &table.points {
    words.extend([
      point.min.to_bits(),
      point.max.to_bits(),
      u32::from(point.stop),
    ]);
  }
}

impl ScrollContainer<u32> {
  pub fn encode(&self, words: &mut Vec<u32>) {
    let ScrollData { area, x, y } = &self.data;
    let (user, chains, circular) = (area.user_scrollable, area.chains, area.circular);
    let axes = bits([user.x, user.y, chains.x, chains.y, circular.x, circular.y]);
    let captures = (area.capture.x as u32) << 6 | (area.capture.y as u32) << 8;
    let tables = bits([x.is_some(), y.is_some()]) << 10;
    words.extend(
      [
        self.offset.x,
        self.offset.y,
        area.scrollport.width,
        area.scrollport.height,
        area.scroll_size.width,
        area.scroll_size.height,
      ]
      .map(f32::to_bits),
    );
    words.push(axes | captures | tables);
    for table in [x, y].into_iter().flatten() {
      push_snap_table(words, table);
    }
  }
}

impl ScrollCommand<u32> {
  #[must_use]
  pub fn encode(&self) -> [u32; COMMAND_WORDS] {
    let (action, to, flags) = match self.action {
      ScrollAction::Shift { by } => (0, by, 0),
      ScrollAction::Place { to } => (1, to, 0),
      ScrollAction::Glide {
        to,
        yields_to_pointer,
        keeps_speed,
      } => (2, to, bits([yields_to_pointer, keeps_speed])),
      ScrollAction::AutoScroll {
        rate,
        horizontal,
        stop_at_edge,
      } => (
        3,
        Vector2D::new(rate, 0.0),
        bits([horizontal, stop_at_edge]),
      ),
    };
    [
      self.id,
      self.number,
      action,
      to.x.to_bits(),
      to.y.to_bits(),
      flags,
    ]
  }
}

#[expect(
  clippy::cast_possible_truncation,
  clippy::cast_sign_loss,
  reason = "an id and the flags are u32, and the document keeps an offset as f32"
)]
fn decode_report(
  &[id, x, y, delta_x, delta_y, flags, reach_x, reach_y]: &[f64; REPORT_FIELDS],
) -> ScrollReport<u32> {
  let vector = |x: f64, y: f64| Vector2D::new(x as f32, y as f32);
  let flags = flags as u32;
  let run = match (has(flags, 4), has(flags, 5)) {
    (_, true) => ScrollRun::Requested,
    (true, false) => ScrollRun::Settles,
    (false, false) => ScrollRun::None,
  };
  let auto_scroll = match (has(flags, 6), has(flags, 7)) {
    (_, true) => AutoScrollState::Runs,
    (true, false) => AutoScrollState::Waits,
    (false, false) => AutoScrollState::Off,
  };
  ScrollReport {
    id: id as u32,
    offset: vector(x, y),
    delta: vector(delta_x, delta_y),
    ended: has(flags, 0),
    user_moved: has(flags, 1),
    state: ScrollState {
      pressed: has(flags, 2),
      flung: has(flags, 3),
      run,
      auto_scroll,
      reach: vector(reach_x, reach_y),
    },
  }
}

impl ScrollReports<u32> {
  #[must_use]
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the number of a command is a u32"
  )]
  pub fn decode(fields: &[f64]) -> Option<Self> {
    let (&applied, reports) = fields.split_first()?;
    let (reports, []) = reports.as_chunks() else {
      return None;
    };
    Some(Self {
      reports: reports.iter().map(decode_report).collect(),
      applied: applied as u32,
    })
  }
}

#[cfg(test)]
mod tests {
  use euclid::default::Size2D;

  use super::super::area::{CaptureAxes, ScrollArea, ScrollAxes, ScrollCapture};
  use super::super::snap_table::SnapPoint;
  use super::*;

  const X: ScrollAxes = ScrollAxes { x: true, y: false };
  const Y: ScrollAxes = ScrollAxes { x: false, y: true };

  fn encoded(area: ScrollArea, x: Option<SnapTable>, y: Option<SnapTable>) -> Vec<u32> {
    let container = ScrollContainer {
      id: 7,
      data: ScrollData { area, x, y },
      offset: Vector2D::new(0.1, 33.3),
    };
    let mut words = Vec::new();
    container.encode(&mut words);
    words
  }

  #[test]
  fn a_container_is_its_offset_its_sizes_and_its_flags() {
    let area = ScrollArea {
      scrollport: Size2D::new(100.25, 60.5),
      scroll_size: Size2D::new(300.0, 960.125),
      ..ScrollArea::default()
    };
    let numbers = [0.1, 33.3, 100.25, 60.5, 300.0, 960.125].map(f32::to_bits);
    let flags = |area| {
      let words = encoded(area, None, None);
      assert_eq!(words[..6], numbers);
      assert_eq!(words.len(), 7);
      words[6]
    };
    assert_eq!(flags(area), 0);
    for (axes, at) in [(X, 0), (Y, 1)] {
      let user_scrollable = ScrollArea {
        user_scrollable: axes,
        ..area
      };
      let chains = ScrollArea {
        chains: axes,
        ..area
      };
      let circular = ScrollArea {
        circular: axes,
        ..area
      };
      let set = [user_scrollable, chains, circular].map(flags);
      assert_eq!(set, [1 << at, 4 << at, 16 << at]);
    }
    let captures = [
      ScrollCapture::Auto,
      ScrollCapture::Nearest,
      ScrollCapture::NearestForward,
      ScrollCapture::NearestBackward,
    ];
    for (code, capture) in (0..).zip(captures) {
      let on = |x, y| ScrollArea {
        capture: CaptureAxes { x, y },
        ..area
      };
      assert_eq!(flags(on(capture, ScrollCapture::Auto)), code << 6);
      assert_eq!(flags(on(ScrollCapture::Auto, capture)), code << 8);
    }
  }

  #[test]
  fn the_snap_tables_follow_a_container_x_first() {
    let point = |min: f32, max: f32, stop| SnapPoint { min, max, stop };
    let x = SnapTable {
      points: vec![point(0.0, 0.0, false), point(100.1, 107.6, true)],
      period: None,
      mandatory: true,
    };
    let y = SnapTable {
      points: vec![point(50.0, 50.0, false)],
      period: Some(400.5),
      mandatory: false,
    };
    let x_words = [
      2,
      1,
      0,
      0,
      0,
      0,
      100.1_f32.to_bits(),
      107.6_f32.to_bits(),
      1,
    ];
    let y_words = [
      1,
      2,
      400.5_f32.to_bits(),
      50.0_f32.to_bits(),
      50.0_f32.to_bits(),
      0,
    ];
    let tables = |x, y| encoded(ScrollArea::default(), x, y)[6..].to_vec();
    let both = [&[3 << 10][..], &x_words, &y_words].concat();
    assert_eq!(tables(Some(x.clone()), Some(y.clone())), both);
    assert_eq!(tables(Some(x), None), [&[1 << 10][..], &x_words].concat());
    assert_eq!(tables(None, Some(y)), [&[2 << 10][..], &y_words].concat());
    let empty = SnapTable {
      mandatory: true,
      ..SnapTable::default()
    };
    assert_eq!(tables(Some(empty), None), [1 << 10, 0, 1, 0]);
  }

  #[test]
  fn a_command_is_six_words() {
    let to = Vector2D::new(-1.1_f32, 900.7_f32);
    let (x, y) = (to.x.to_bits(), to.y.to_bits());
    let encode = |action| {
      let command = ScrollCommand {
        number: u32::MAX,
        id: 3,
        action,
      };
      command.encode()
    };
    let shift = encode(ScrollAction::Shift { by: to });
    assert_eq!(shift, [3, u32::MAX, 0, x, y, 0]);
    let place = encode(ScrollAction::Place { to });
    assert_eq!(place, [3, u32::MAX, 1, x, y, 0]);
    let flags = [(false, false), (true, false), (false, true), (true, true)];
    for (bits, (first, second)) in (0..).zip(flags) {
      let glide = encode(ScrollAction::Glide {
        to,
        yields_to_pointer: first,
        keeps_speed: second,
      });
      assert_eq!(glide, [3, u32::MAX, 2, x, y, bits]);
      let run = encode(ScrollAction::AutoScroll {
        rate: -60.5,
        horizontal: first,
        stop_at_edge: second,
      });
      assert_eq!(run, [3, u32::MAX, 3, (-60.5_f32).to_bits(), 0, bits]);
    }
  }

  #[test]
  fn a_report_is_eight_fields_after_the_number_of_the_last_command() {
    let runs = [ScrollRun::None, ScrollRun::Settles, ScrollRun::Requested];
    let auto_scrolls = [
      AutoScrollState::Off,
      AutoScrollState::Waits,
      AutoScrollState::Runs,
    ];
    let (mut fields, mut reports) = (vec![f64::from(u32::MAX)], Vec::new());
    for (run_bits, run) in [0, 16, 32].into_iter().zip(runs) {
      for (auto_bits, auto_scroll) in [0, 64, 128].into_iter().zip(auto_scrolls) {
        for bits in 0..16 {
          let id = u32::MAX - bits;
          let flags = f64::from(run_bits | auto_bits | bits);
          fields.extend([f64::from(id), 0.1, 1234.567, -0.3, 40.0, flags, 12.7, -9.9]);
          reports.push(ScrollReport {
            id,
            offset: Vector2D::new(0.1, 1234.567),
            delta: Vector2D::new(-0.3, 40.0),
            ended: bits & 1 != 0,
            user_moved: bits & 2 != 0,
            state: ScrollState {
              pressed: bits & 4 != 0,
              flung: bits & 8 != 0,
              run,
              auto_scroll,
              reach: Vector2D::new(12.7, -9.9),
            },
          });
        }
      }
    }
    let applied = u32::MAX;
    let read = ScrollReports::decode(&fields);
    assert_eq!(read, Some(ScrollReports { reports, applied }));
    assert_eq!(ScrollReports::decode(&fields[..fields.len() - 1]), None);
    assert_eq!(ScrollReports::decode(&[]), None);
  }
}

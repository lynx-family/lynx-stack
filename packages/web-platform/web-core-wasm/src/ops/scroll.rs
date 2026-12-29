// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The ops of the scroll containers and the sticky boxes. They follow one
//! another in a flush as `docs/ui-ops.md` ("Scrolling") says, and
//! `ts/scroll/ops.ts` reads them.
//!
//! They are one enum of their own, which `Op::Scroll` carries, because they
//! are written, read, printed and applied by modules of their own: the rest
//! of the format only passes them on.
//!
//! What the page's scrolling takes, the data of a container and the commands of
//! the document, is in the flat form `web-core-engine` writes
//! (`ScrollContainer::encode` and `ScrollCommand::encode`) and
//! `ts/scroll/machine/wire.ts` reads. The operands of a `SetContainer` are the id, the
//! claimed axes (1 horizontal, 2 vertical), and that form; those of a `Command`
//! are that form alone.

#[cfg(test)]
use std::fmt;

#[cfg(test)]
use web_core_engine::link::Vector2D;
#[cfg(test)]
use web_core_engine::link::scroll::{
  CaptureAxes, ScrollAction, ScrollArea, ScrollCapture, ScrollData, SnapPoint, SnapTable,
};
use web_core_engine::link::scroll::{ScrollAxes, ScrollCommand, ScrollContainer};

use super::{NodeId, opcode};

#[cfg(test)]
const X: u32 = 1;
#[cfg(test)]
const Y: u32 = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Frame {
  pub(crate) x: f32,
  pub(crate) y: f32,
  pub(crate) width: f32,
  pub(crate) height: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Sticky {
  pub(crate) insets: [Option<f32>; 4],
  pub(crate) frame: Frame,
  pub(crate) containing: Frame,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ScrollOp {
  SetContainer {
    claimed: ScrollAxes,
    container: ScrollContainer<NodeId>,
  },
  Command(ScrollCommand<NodeId>),
  SetSticky {
    id: NodeId,
    sticky: Sticky,
  },
  ClearSticky {
    id: NodeId,
  },
}

const fn flags(first: bool, second: bool) -> u32 {
  first as u32 | (second as u32) << 1
}

impl ScrollOp {
  pub(super) fn encode(&self, mut record: impl FnMut(u8, &[u32])) {
    match *self {
      Self::SetContainer {
        claimed,
        ref container,
      } => {
        let mut words = vec![container.id, flags(claimed.x, claimed.y)];
        container.encode(&mut words);
        record(opcode::SET_SCROLL_CONTAINER, &words);
      }
      Self::Command(command) => record(opcode::SCROLL_COMMAND, &command.encode()),
      Self::SetSticky { id, sticky } => {
        let mut set = 0;
        let mut words = [0; 14];
        words[0] = id;
        for (at, inset) in sticky.insets.into_iter().enumerate() {
          if let Some(inset) = inset {
            set |= 1 << at;
            words[2 + at] = inset.to_bits();
          }
        }
        words[1] = set;
        for (at, frame) in [sticky.frame, sticky.containing].into_iter().enumerate() {
          let edges = [frame.x, frame.y, frame.width, frame.height];
          for (word, edge) in words[6 + at * 4..].iter_mut().zip(edges) {
            *word = edge.to_bits();
          }
        }
        record(opcode::SET_STICKY, &words);
      }
      Self::ClearSticky { id } => record(opcode::CLEAR_STICKY, &[id]),
    }
  }

  #[cfg(test)]
  pub(super) fn decode<E>(
    code: u8,
    operands: &[u32],
    malformed: impl Fn() -> E,
  ) -> Result<Option<Self>, E> {
    let word = |at: usize| operands.get(at).copied().ok_or_else(&malformed);
    let f32 = |at| word(at).map(f32::from_bits);
    let frame = |at| {
      Ok(Frame {
        x: f32(at)?,
        y: f32(at + 1)?,
        width: f32(at + 2)?,
        height: f32(at + 3)?,
      })
    };
    let set = |at, flag| word(at).map(|flags| flags & flag != 0);
    Ok(Some(match code {
      opcode::SET_SCROLL_CONTAINER => Self::SetContainer {
        claimed: ScrollAxes {
          x: set(1, X)?,
          y: set(1, Y)?,
        },
        container: decode_container(word(0)?, &operands[2..]).ok_or_else(malformed)?,
      },
      opcode::SCROLL_COMMAND => Self::Command(decode_command(operands).ok_or_else(malformed)?),
      opcode::SET_STICKY => {
        let mut insets = [None; 4];
        for (at, inset) in insets.iter_mut().enumerate() {
          if set(1, 1 << at)? {
            *inset = Some(f32(2 + at)?);
          }
        }
        Self::SetSticky {
          id: word(0)?,
          sticky: Sticky {
            insets,
            frame: frame(6)?,
            containing: frame(10)?,
          },
        }
      }
      opcode::CLEAR_STICKY => Self::ClearSticky { id: word(0)? },
      _ => return Ok(None),
    }))
  }
}

#[cfg(test)]
fn decode_container(id: NodeId, words: &[u32]) -> Option<ScrollContainer<NodeId>> {
  fn vector(words: &mut impl Iterator<Item = u32>) -> Option<Vector2D<f32>> {
    let (x, y) = (words.next()?, words.next()?);
    Some(Vector2D::new(f32::from_bits(x), f32::from_bits(y)))
  }
  fn table(words: &mut impl Iterator<Item = u32>) -> Option<SnapTable> {
    let (count, flags, period) = (words.next()?, words.next()?, words.next()?);
    let mut point = || {
      let range = vector(words)?;
      Some(SnapPoint {
        min: range.x,
        max: range.y,
        stop: words.next()? != 0,
      })
    };
    Some(SnapTable {
      points: (0..count).map(|_| point()).collect::<Option<_>>()?,
      period: (flags & 2 != 0).then(|| f32::from_bits(period)),
      mandatory: flags & 1 != 0,
    })
  }
  let words = &mut words.iter().copied();
  let offset = vector(words)?;
  let scrollport = vector(words)?.to_size();
  let scroll_size = vector(words)?.to_size();
  let flags = words.next()?;
  let axes = |at: u32| ScrollAxes {
    x: flags >> at & X != 0,
    y: flags >> at & Y != 0,
  };
  let capture = |at: u32| match flags >> at & 3 {
    0 => ScrollCapture::Auto,
    1 => ScrollCapture::Nearest,
    2 => ScrollCapture::NearestForward,
    _ => ScrollCapture::NearestBackward,
  };
  let area = ScrollArea {
    scrollport,
    scroll_size,
    user_scrollable: axes(0),
    chains: axes(2),
    circular: axes(4),
    capture: CaptureAxes {
      x: capture(6),
      y: capture(8),
    },
  };
  let mut snaps = |at: u32| match flags >> at & 1 {
    0 => Some(None),
    _ => table(words).map(Some),
  };
  let (x, y) = (snaps(10)?, snaps(11)?);
  let data = ScrollData { area, x, y };
  let ends = words.next().is_none();
  ends.then_some(ScrollContainer { id, data, offset })
}

#[cfg(test)]
fn decode_command(words: &[u32]) -> Option<ScrollCommand<NodeId>> {
  let &[id, number, action, x, y, flags] = words else {
    return None;
  };
  let to = Vector2D::new(f32::from_bits(x), f32::from_bits(y));
  let (first, second) = (flags & 1 != 0, flags & 2 != 0);
  let action = match action {
    0 => ScrollAction::Shift { by: to },
    1 => ScrollAction::Place { to },
    2 => ScrollAction::Glide {
      to,
      yields_to_pointer: first,
      keeps_speed: second,
    },
    3 => ScrollAction::AutoScroll {
      rate: to.x,
      horizontal: first,
      stop_at_edge: second,
    },
    _ => return None,
  };
  Some(ScrollCommand { number, id, action })
}

#[cfg(test)]
impl fmt::Display for Frame {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(f, "{},{},{},{}", self.x, self.y, self.width, self.height)
  }
}

#[cfg(test)]
fn write_axes(f: &mut fmt::Formatter<'_>, name: &str, axes: ScrollAxes) -> fmt::Result {
  match (axes.x, axes.y) {
    (false, false) => Ok(()),
    (true, false) => write!(f, " {name}=x"),
    (false, true) => write!(f, " {name}=y"),
    (true, true) => write!(f, " {name}=xy"),
  }
}

#[cfg(test)]
fn write_snap_table(f: &mut fmt::Formatter<'_>, name: &str, table: &SnapTable) -> fmt::Result {
  let kind = if table.mandatory {
    "mandatory"
  } else {
    "proximity"
  };
  write!(f, " snap-{name}={kind}")?;
  if let Some(period) = table.period {
    write!(f, "/{period}")?;
  }
  for point in &table.points {
    let stop = if point.stop { "!" } else { "" };
    write!(f, ",{}..{}{stop}", point.min, point.max)?;
  }
  Ok(())
}

#[cfg(test)]
fn write_container(f: &mut fmt::Formatter<'_>, container: &ScrollContainer<NodeId>) -> fmt::Result {
  let ScrollContainer { data, offset, .. } = container;
  let area = &data.area;
  let (port, size) = (area.scrollport, area.scroll_size);
  write!(
    f,
    " at={},{} port={},{} size={},{}",
    offset.x, offset.y, port.width, port.height, size.width, size.height
  )?;
  write_axes(f, "user", area.user_scrollable)?;
  write_axes(f, "chains", area.chains)?;
  write_axes(f, "circular", area.circular)?;
  if area.capture != CaptureAxes::default() {
    write!(f, " capture={:?},{:?}", area.capture.x, area.capture.y)?;
  }
  for (name, table) in [("x", &data.x), ("y", &data.y)] {
    if let Some(table) = table {
      write_snap_table(f, name, table)?;
    }
  }
  Ok(())
}

#[cfg(test)]
fn write_command(
  f: &mut fmt::Formatter<'_>,
  &ScrollCommand { number, id, action }: &ScrollCommand<NodeId>,
) -> fmt::Result {
  let word = |set: bool, word: &'static str| if set { word } else { "" };
  let mut write = |name: &str, to: Vector2D<f32>, flags: [&str; 2]| {
    let [first, second] = flags;
    write!(f, "{name} {id} #{number} {},{}{first}{second}", to.x, to.y)
  };
  match action {
    ScrollAction::Shift { by } => write("shift-scroll", by, [""; 2]),
    ScrollAction::Place { to } => write("place-scroll", to, [""; 2]),
    ScrollAction::Glide {
      to,
      yields_to_pointer,
      keeps_speed,
    } => {
      let flags = [
        word(yields_to_pointer, " yields"),
        word(keeps_speed, " keeps-speed"),
      ];
      write("glide-scroll", to, flags)
    }
    ScrollAction::AutoScroll {
      rate,
      horizontal,
      stop_at_edge,
    } => {
      let axis = if horizontal { "x" } else { "y" };
      let stop = word(stop_at_edge, " stop-at-edge");
      write!(f, "auto-scroll {id} #{number} {axis} {rate}{stop}")
    }
  }
}

#[cfg(test)]
impl fmt::Display for ScrollOp {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self {
      Self::SetContainer { claimed, container } => {
        write!(f, "set-scroll-container {}", container.id)?;
        write_axes(f, "claimed", *claimed)?;
        write_container(f, container)
      }
      Self::Command(command) => write_command(f, command),
      Self::SetSticky { id, sticky } => {
        write!(f, "set-sticky {id}")?;
        for (name, inset) in ["top", "right", "bottom", "left"].iter().zip(sticky.insets) {
          if let Some(inset) = inset {
            write!(f, " {name}={inset}")?;
          }
        }
        write!(f, " box={} in={}", sticky.frame, sticky.containing)
      }
      Self::ClearSticky { id } => write!(f, "clear-sticky {id}"),
    }
  }
}

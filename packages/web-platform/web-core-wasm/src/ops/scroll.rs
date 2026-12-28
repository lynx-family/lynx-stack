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

#[cfg(test)]
use std::fmt;

use super::{NodeId, opcode};

#[cfg(test)]
const X: u32 = 1;
#[cfg(test)]
const Y: u32 = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Point {
  pub(crate) x: f32,
  pub(crate) y: f32,
}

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

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum ScrollOp {
  Track {
    id: NodeId,
    x: bool,
    y: bool,
  },
  SetCircular {
    id: NodeId,
    horizontal: bool,
    period: Option<f32>,
  },
  SetOffset {
    id: NodeId,
    offset: Point,
    moving: bool,
  },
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
      Self::Track { id, x, y } => record(opcode::TRACK_SCROLLER, &[id, flags(x, y)]),
      Self::SetCircular {
        id,
        horizontal,
        period,
      } => record(
        opcode::SET_CIRCULAR,
        &[
          id,
          u32::from(horizontal),
          period.unwrap_or_default().to_bits(),
        ],
      ),
      Self::SetOffset { id, offset, moving } => record(
        opcode::SET_SCROLL_OFFSET,
        &[
          id,
          offset.x.to_bits(),
          offset.y.to_bits(),
          u32::from(moving),
        ],
      ),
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
    word: impl Fn(usize) -> Result<u32, E>,
  ) -> Result<Option<Self>, E> {
    let f32 = |at| word(at).map(f32::from_bits);
    let point = |at| {
      Ok(Point {
        x: f32(at)?,
        y: f32(at + 1)?,
      })
    };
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
      opcode::TRACK_SCROLLER => Self::Track {
        id: word(0)?,
        x: set(1, X)?,
        y: set(1, Y)?,
      },
      opcode::SET_CIRCULAR => Self::SetCircular {
        id: word(0)?,
        horizontal: set(1, X)?,
        period: Some(f32(2)?).filter(|period| *period > 0.0),
      },
      opcode::SET_SCROLL_OFFSET => Self::SetOffset {
        id: word(0)?,
        offset: point(1)?,
        moving: word(3)? != 0,
      },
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
impl fmt::Display for Point {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(f, "{},{}", self.x, self.y)
  }
}

#[cfg(test)]
impl fmt::Display for Frame {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(f, "{},{},{},{}", self.x, self.y, self.width, self.height)
  }
}

#[cfg(test)]
impl fmt::Display for ScrollOp {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    let word = |set: bool, word: &'static str| if set { word } else { "" };
    match *self {
      Self::Track { id, x, y } => {
        write!(f, "track-scroller {id}{}{}", word(x, " x"), word(y, " y"))
      }
      Self::SetCircular {
        id,
        horizontal,
        period,
      } => match period {
        Some(period) => {
          let axis = if horizontal { "x" } else { "y" };
          write!(f, "set-circular {id} {axis} {period}")
        }
        None => write!(f, "set-circular {id} none"),
      },
      Self::SetOffset { id, offset, moving } => {
        write!(
          f,
          "set-scroll-offset {id} {offset}{}",
          word(moving, " moving")
        )
      }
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

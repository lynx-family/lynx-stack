// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Reads a flush back as borrowed ops, checking every bound.
//!
//! The engine never reads its own flushes in production; this reader exists
//! so the format has a Rust oracle for the writer, the dump and the fixture
//! the TypeScript reader is checked against. It is therefore strict where
//! strictness finds writer bugs (every section length, every string index,
//! UTF-8, no trailing bytes) and lenient only where the format promises
//! forward compatibility: an unknown opcode is skipped by its operand count,
//! and a known op ignores operand words beyond the ones it reads.
//!
//! Strings are validated once, when the reader is built, and ops borrow them
//! from the reader, so iterating a flush twice decodes nothing twice. The
//! lines and runs of a `SetText` are checked when the op is read and then
//! walked lazily by `TextLines` and `TextRuns`, which never fail.

use core::ops::Range;
use std::fmt;

use super::{
  Edges, FieldBasis, HEADER_WORDS, Kind, LAYOUT_CONTAINED, LAYOUT_FIXED, LAYOUT_SCROLL_EXTENT,
  Layout, LineEnd, MAGIC, NONE, NodeId, PictureRequest, Placement, ScrollOp, VERSION, animation,
  opcode,
};
use crate::ops::animation::Effect;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Section {
  Header,
  Ops,
  StringIndex,
  Utf8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum DecodeError {
  BadMagic(u32),
  BadVersion(u32),
  Truncated(Section),
  TrailingBytes,
  StringBounds {
    index: u32,
  },
  InvalidUtf8 {
    index: u32,
  },
  TruncatedOp {
    offset: usize,
  },
  MalformedOp {
    opcode: u8,
    offset: usize,
  },
  StringOutOfRange {
    opcode: u8,
    offset: usize,
    index: u32,
  },
}

impl fmt::Display for DecodeError {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match self {
      Self::BadMagic(word) => write!(f, "bad magic {word:#010x}"),
      Self::BadVersion(version) => write!(f, "unsupported version {version}"),
      Self::Truncated(section) => write!(f, "truncated {section:?} section"),
      Self::TrailingBytes => f.write_str("bytes after the UTF-8 section"),
      Self::StringBounds { index } => {
        write!(f, "string {index} lies outside the UTF-8 section")
      }
      Self::InvalidUtf8 { index } => write!(f, "string {index} is not UTF-8"),
      Self::TruncatedOp { offset } => {
        write!(f, "op at word {offset} runs past the op section")
      }
      Self::MalformedOp { opcode, offset } => {
        write!(f, "op {opcode} at word {offset} has too few operands")
      }
      Self::StringOutOfRange {
        opcode,
        offset,
        index,
      } => write!(
        f,
        "op {opcode} at word {offset} names string {index}, which does not exist"
      ),
    }
  }
}

impl std::error::Error for DecodeError {}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Op<'r> {
  Create {
    id: NodeId,
    kind: Kind,
  },
  Insert {
    parent: NodeId,
    child: NodeId,
    before: Option<NodeId>,
  },
  Remove {
    parent: NodeId,
    child: NodeId,
  },
  Destroy {
    id: NodeId,
  },
  SetAttribute {
    id: NodeId,
    name: &'r str,
    value: &'r str,
  },
  RemoveAttribute {
    id: NodeId,
    name: &'r str,
  },
  SetStyle {
    id: NodeId,
    property: &'r str,
    value: &'r str,
  },
  RemoveStyle {
    id: NodeId,
    property: &'r str,
  },
  SetLayout {
    id: NodeId,
    layout: Layout,
    placement: Placement,
  },
  SetText {
    id: NodeId,
    lines: TextLines<'r>,
  },
  SetLooseText {
    id: NodeId,
    text: &'r str,
    ends: Vec<LineEnd>,
  },
  EnableEvent {
    id: NodeId,
    name: &'r str,
  },
  DisableEvent {
    id: NodeId,
    name: &'r str,
  },
  SetRoot {
    id: NodeId,
  },
  Finish {
    flags: u32,
  },
  SetInline {
    id: NodeId,
    parent: NodeId,
  },
  Scroll(ScrollOp),
  SetAnimations {
    id: NodeId,
    effects: Vec<Effect<'r>>,
  },
  LoadPicture {
    source: &'r str,
    request: PictureRequest<'r>,
  },
  ForgetPicture {
    source: &'r str,
  },
  SetPicture {
    id: NodeId,
    source: Option<&'r str>,
  },
  SetParameter {
    id: NodeId,
    name: &'r str,
    value: Option<&'r str>,
  },
  SetFieldValue {
    id: NodeId,
    basis: FieldBasis,
    value: &'r str,
    selection: Range<u32>,
  },
  SetFieldSelection {
    id: NodeId,
    basis: FieldBasis,
    selection: Range<u32>,
  },
  SetFieldFocus {
    id: NodeId,
    focused: bool,
  },
}

#[derive(Clone, Copy, Debug)]
struct Words<'r>(&'r [u8]);

impl Words<'_> {
  fn len(self) -> usize {
    self.0.len() / 4
  }

  fn get(self, index: usize) -> Option<u32> {
    let bytes = self.0.get(index * 4..index * 4 + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
  }

  fn f32(self, index: usize) -> Option<f32> {
    self.get(index).map(f32::from_bits)
  }
}

fn optional(id: u32) -> Option<NodeId> {
  (id != NONE).then_some(id)
}

#[derive(Debug)]
pub(crate) struct OpReader<'a> {
  sequence: u32,
  ops: Words<'a>,
  strings: Vec<&'a str>,
}

impl<'a> OpReader<'a> {
  pub(crate) fn new(buffer: &'a [u8]) -> Result<Self, DecodeError> {
    let all = Words(buffer);
    let header = |index| {
      all
        .get(index)
        .ok_or(DecodeError::Truncated(Section::Header))
    };
    let magic = header(0)?;
    if magic != MAGIC {
      return Err(DecodeError::BadMagic(magic));
    }
    let version = header(1)?;
    if version != VERSION {
      return Err(DecodeError::BadVersion(version));
    }
    let sequence = header(2)?;
    let op_words = header(3)? as usize;
    let string_count = header(4)? as usize;
    let string_bytes = header(5)? as usize;
    let ops_start = HEADER_WORDS * 4;
    let index_start = op_words
      .checked_mul(4)
      .and_then(|len| len.checked_add(ops_start))
      .filter(|&end| end <= buffer.len())
      .ok_or(DecodeError::Truncated(Section::Ops))?;
    let utf8_start = string_count
      .checked_mul(8)
      .and_then(|len| len.checked_add(index_start))
      .filter(|&end| end <= buffer.len())
      .ok_or(DecodeError::Truncated(Section::StringIndex))?;
    let end = string_bytes
      .checked_next_multiple_of(4)
      .and_then(|len| len.checked_add(utf8_start))
      .filter(|&end| end <= buffer.len())
      .ok_or(DecodeError::Truncated(Section::Utf8))?;
    if end != buffer.len() {
      return Err(DecodeError::TrailingBytes);
    }
    let index = Words(&buffer[index_start..utf8_start]);
    let utf8 = &buffer[utf8_start..utf8_start + string_bytes];
    let mut strings = Vec::with_capacity(string_count);
    for number in 0..string_count {
      let label = u32::try_from(number).unwrap_or(u32::MAX);
      let offset = index.get(number * 2).unwrap_or(0) as usize;
      let len = index.get(number * 2 + 1).unwrap_or(0) as usize;
      let bytes = offset
        .checked_add(len)
        .and_then(|end| utf8.get(offset..end))
        .ok_or(DecodeError::StringBounds { index: label })?;
      strings
        .push(std::str::from_utf8(bytes).map_err(|_| DecodeError::InvalidUtf8 { index: label })?);
    }
    Ok(Self {
      sequence,
      ops: Words(&buffer[ops_start..index_start]),
      strings,
    })
  }

  #[must_use]
  pub(crate) fn sequence(&self) -> u32 {
    self.sequence
  }

  #[must_use]
  pub(crate) fn strings(&self) -> &[&'a str] {
    &self.strings
  }

  #[must_use]
  pub(crate) fn ops(&self) -> Ops<'_> {
    Ops {
      words: self.ops,
      strings: &self.strings,
      at: 0,
    }
  }
}

#[derive(Clone, Debug)]
pub(crate) struct Ops<'r> {
  words: Words<'r>,
  strings: &'r [&'r str],
  at: usize,
}

struct Record<'r> {
  code: u8,
  offset: usize,
  operands: Words<'r>,
  strings: &'r [&'r str],
}

impl<'r> Record<'r> {
  fn malformed(&self) -> DecodeError {
    DecodeError::MalformedOp {
      opcode: self.code,
      offset: self.offset,
    }
  }

  fn word(&self, index: usize) -> Result<u32, DecodeError> {
    self.operands.get(index).ok_or_else(|| self.malformed())
  }

  fn f32(&self, index: usize) -> Result<f32, DecodeError> {
    self.word(index).map(f32::from_bits)
  }

  fn str(&self, index: usize) -> Result<&'r str, DecodeError> {
    let number = self.word(index)?;
    self
      .strings
      .get(number as usize)
      .copied()
      .ok_or(DecodeError::StringOutOfRange {
        opcode: self.code,
        offset: self.offset,
        index: number,
      })
  }

  fn optional_str(&self, index: usize) -> Result<Option<&'r str>, DecodeError> {
    if self.word(index)? == NONE {
      Ok(None)
    } else {
      self.str(index).map(Some)
    }
  }

  fn kind(&self, index: usize) -> Result<Kind, DecodeError> {
    let number = self.word(index)?;
    Kind::ALL
      .into_iter()
      .find(|kind| *kind as u32 == number)
      .ok_or_else(|| self.malformed())
  }

  fn edges(&self, first: usize) -> Result<Edges, DecodeError> {
    Ok(Edges {
      top: self.f32(first)?,
      right: self.f32(first + 1)?,
      bottom: self.f32(first + 2)?,
      left: self.f32(first + 3)?,
    })
  }

  fn basis(&self) -> Result<FieldBasis, DecodeError> {
    Ok(FieldBasis {
      version: self.word(1)?,
      seen: self.word(2)?,
    })
  }

  fn placement(&self) -> Result<Placement, DecodeError> {
    let flags = self.operands.get(13).unwrap_or(0);
    Ok(Placement {
      fixed: flags & LAYOUT_FIXED != 0,
      contained: flags & LAYOUT_CONTAINED != 0,
      scroll_extent: if flags & LAYOUT_SCROLL_EXTENT == 0 {
        None
      } else {
        Some((self.f32(14)?, self.f32(15)?))
      },
    })
  }

  fn text(&self) -> Result<Op<'r>, DecodeError> {
    let id = self.word(0)?;
    if self.code == opcode::SET_LOOSE_TEXT {
      return self.loose_text(id);
    }
    let count = self.word(1)?;
    let mut at = 2;
    let mut total = 0;
    for _ in 0..count {
      let runs = self.word(at + 1)? as usize;
      at += 2;
      total += runs;
      for _ in 0..runs {
        self.str(at + 2)?;
        self.str(at + 3)?;
        at += 4;
      }
    }
    let after = at + count as usize;
    let heights = (self.operands.len() >= after).then_some(at);
    let contents = (self.operands.len() >= after + total * 2).then_some(after);
    Ok(Op::SetText {
      id,
      lines: TextLines {
        words: self.operands,
        strings: self.strings,
        at: 2,
        heights,
        contents,
        remaining: count,
      },
    })
  }

  fn loose_text(&self, id: NodeId) -> Result<Op<'r>, DecodeError> {
    let count = self.word(2)? as usize;
    let ends = (0..count).map(|end| {
      let first = 3 + end * 3;
      Ok(LineEnd {
        at: self.word(first)?,
        held: self.word(first + 1)?,
        breaks: self.word(first + 2)? != 0,
      })
    });
    Ok(Op::SetLooseText {
      id,
      text: self.str(1)?,
      ends: ends.collect::<Result<_, _>>()?,
    })
  }

  fn decode(&self) -> Result<Option<Op<'r>>, DecodeError> {
    Ok(Some(match self.code {
      opcode::CREATE => Op::Create {
        id: self.word(0)?,
        kind: self.kind(1)?,
      },
      opcode::INSERT => Op::Insert {
        parent: self.word(0)?,
        child: self.word(1)?,
        before: optional(self.word(2)?),
      },
      opcode::REMOVE => Op::Remove {
        parent: self.word(0)?,
        child: self.word(1)?,
      },
      opcode::DESTROY => Op::Destroy { id: self.word(0)? },
      opcode::SET_ATTRIBUTE => Op::SetAttribute {
        id: self.word(0)?,
        name: self.str(1)?,
        value: self.str(2)?,
      },
      opcode::REMOVE_ATTRIBUTE => Op::RemoveAttribute {
        id: self.word(0)?,
        name: self.str(1)?,
      },
      opcode::SET_STYLE => Op::SetStyle {
        id: self.word(0)?,
        property: self.str(1)?,
        value: self.str(2)?,
      },
      opcode::REMOVE_STYLE => Op::RemoveStyle {
        id: self.word(0)?,
        property: self.str(1)?,
      },
      opcode::SET_LAYOUT => Op::SetLayout {
        id: self.word(0)?,
        layout: Layout {
          x: self.f32(1)?,
          y: self.f32(2)?,
          width: self.f32(3)?,
          height: self.f32(4)?,
          padding: self.edges(5)?,
          border: self.edges(9)?,
        },
        placement: self.placement()?,
      },
      opcode::SET_TEXT | opcode::SET_LOOSE_TEXT => self.text()?,
      opcode::ENABLE_EVENT => Op::EnableEvent {
        id: self.word(0)?,
        name: self.str(1)?,
      },
      opcode::DISABLE_EVENT => Op::DisableEvent {
        id: self.word(0)?,
        name: self.str(1)?,
      },
      opcode::SET_ROOT => Op::SetRoot { id: self.word(0)? },
      opcode::FINISH => Op::Finish {
        flags: self.word(0)?,
      },
      opcode::SET_INLINE => Op::SetInline {
        id: self.word(0)?,
        parent: self.word(1)?,
      },
      opcode::LOAD_PICTURE => Op::LoadPicture {
        source: self.str(0)?,
        request: PictureRequest {
          markup: self.optional_str(1)?,
          crossorigin: self.optional_str(2)?,
          referrerpolicy: self.optional_str(3)?,
        },
      },
      opcode::FORGET_PICTURE => Op::ForgetPicture {
        source: self.str(0)?,
      },
      opcode::SET_PICTURE => Op::SetPicture {
        id: self.word(0)?,
        source: self.optional_str(1)?,
      },
      opcode::SET_PARAMETER => Op::SetParameter {
        id: self.word(0)?,
        name: self.str(1)?,
        value: self.optional_str(2)?,
      },
      opcode::SET_FIELD_VALUE => Op::SetFieldValue {
        id: self.word(0)?,
        basis: self.basis()?,
        selection: self.word(3)?..self.word(4)?,
        value: self.str(5)?,
      },
      opcode::SET_FIELD_SELECTION => Op::SetFieldSelection {
        id: self.word(0)?,
        basis: self.basis()?,
        selection: self.word(3)?..self.word(4)?,
      },
      opcode::SET_FIELD_FOCUS => Op::SetFieldFocus {
        id: self.word(0)?,
        focused: self.word(1)? != 0,
      },
      opcode::SET_ANIMATIONS => self.animations()?,
      code => return self.scroll_op(code),
    }))
  }

  fn animations(&self) -> Result<Op<'r>, DecodeError> {
    let (id, effects) =
      animation::decode(|at| self.word(at), |at| self.str(at))?.ok_or_else(|| self.malformed())?;
    Ok(Op::SetAnimations { id, effects })
  }

  fn scroll_op(&self, code: u8) -> Result<Option<Op<'r>>, DecodeError> {
    let operands = (0..self.operands.len()).map(|at| self.word(at));
    let operands = operands.collect::<Result<Vec<u32>, _>>()?;
    Ok(ScrollOp::decode(code, &operands, || self.malformed())?.map(Op::Scroll))
  }
}

impl<'r> Iterator for Ops<'r> {
  type Item = Result<Op<'r>, DecodeError>;

  fn next(&mut self) -> Option<Self::Item> {
    let total = self.words.len();
    while self.at < total {
      let offset = self.at;
      let head = self.words.get(offset)?;
      let count = (head >> 8) as usize;
      let end = offset + 1 + count;
      if end > total {
        self.at = total;
        return Some(Err(DecodeError::TruncatedOp { offset }));
      }
      self.at = end;
      let record = Record {
        code: (head & 0xFF) as u8,
        offset,
        operands: Words(&self.words.0[(offset + 1) * 4..end * 4]),
        strings: self.strings,
      };
      match record.decode() {
        Ok(Some(op)) => return Some(Ok(op)),
        Ok(None) => {}
        Err(error) => {
          self.at = total;
          return Some(Err(error));
        }
      }
    }
    None
  }
}

#[derive(Clone, Debug)]
pub(crate) struct TextLines<'r> {
  words: Words<'r>,
  strings: &'r [&'r str],
  at: usize,
  heights: Option<usize>,
  contents: Option<usize>,
  remaining: u32,
}

impl TextLines<'_> {
  #[must_use]
  pub(crate) fn len(&self) -> u32 {
    self.remaining
  }

  #[must_use]
  pub(crate) fn is_empty(&self) -> bool {
    self.remaining == 0
  }
}

impl PartialEq for TextLines<'_> {
  fn eq(&self, other: &Self) -> bool {
    self.remaining == other.remaining && self.clone().zip(other.clone()).all(|(a, b)| a == b)
  }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TextLine<'r> {
  pub(crate) baseline: f32,
  pub(crate) height: Option<f32>,
  pub(crate) runs: TextRuns<'r>,
}

impl<'r> Iterator for TextLines<'r> {
  type Item = TextLine<'r>;

  fn next(&mut self) -> Option<Self::Item> {
    if self.remaining == 0 {
      return None;
    }
    let baseline = self.words.f32(self.at)?;
    let count = self.words.get(self.at + 1)?;
    let runs = TextRuns {
      words: self.words,
      strings: self.strings,
      at: self.at + 2,
      contents: self.contents,
      remaining: count,
    };
    self.contents = self.contents.map(|at| at + count as usize * 2);
    let height = match self.heights {
      Some(at) => {
        self.heights = Some(at + 1);
        Some(self.words.f32(at)?)
      }
      None => None,
    };
    self.remaining -= 1;
    self.at += 2 + count as usize * 4;
    Some(TextLine {
      baseline,
      height,
      runs,
    })
  }
}

#[derive(Clone, Debug)]
pub(crate) struct TextRuns<'r> {
  words: Words<'r>,
  strings: &'r [&'r str],
  at: usize,
  contents: Option<usize>,
  remaining: u32,
}

impl TextRuns<'_> {
  #[must_use]
  pub(crate) fn len(&self) -> u32 {
    self.remaining
  }

  #[must_use]
  pub(crate) fn is_empty(&self) -> bool {
    self.remaining == 0
  }
}

impl PartialEq for TextRuns<'_> {
  fn eq(&self, other: &Self) -> bool {
    self.remaining == other.remaining && self.clone().zip(other.clone()).all(|(a, b)| a == b)
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct TextRun<'r> {
  pub(crate) x: f32,
  pub(crate) width: f32,
  pub(crate) text: &'r str,
  pub(crate) style: &'r str,
  pub(crate) content_height: Option<f32>,
  pub(crate) inline: Option<NodeId>,
}

impl<'r> Iterator for TextRuns<'r> {
  type Item = TextRun<'r>;

  fn next(&mut self) -> Option<Self::Item> {
    if self.remaining == 0 {
      return None;
    }
    let at = self.at;
    let run = TextRun {
      x: self.words.f32(at)?,
      width: self.words.f32(at + 1)?,
      text: self.strings.get(self.words.get(at + 2)? as usize)?,
      style: self.strings.get(self.words.get(at + 3)? as usize)?,
      content_height: match self.contents {
        Some(at) => Some(self.words.f32(at)?),
        None => None,
      },
      inline: match self.contents {
        Some(at) => optional(self.words.get(at + 1)?),
        None => None,
      },
    };
    self.contents = self.contents.map(|at| at + 2);
    self.remaining -= 1;
    self.at += 4;
    Some(run)
  }
}

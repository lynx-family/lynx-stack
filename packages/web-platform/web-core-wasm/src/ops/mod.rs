// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! UI ops: the flush format the engine sends to the applier.
//!
//! A flush is a little-endian buffer of 32-bit words followed by a UTF-8
//! string section (`docs/ui-ops.md`). Words rather than a self-describing
//! encoding, because the reader in the page walks the buffer through
//! one `Uint32Array` and one `Float32Array` and decodes a string only when an
//! op needs it. Each record carries its operand count, so a reader built for
//! an older version skips an opcode it does not know instead of failing.
//! Strings are interned per flush: a tag, attribute or property name that
//! appears on many nodes is decoded once by the reader.
//!
//! The writer, the reader and the text dump live here together because they
//! are one definition of the format. The reader, which is the writer's test
//! oracle, and the dump, which snapshot tests of the op generator compare, are
//! compiled for tests only.
//!
//! `Create` names the kind of element the engine wants (`Kind`), not the
//! document's tag: which browser element draws a box is decided here, so the
//! main thread keeps no table of tags. `NONE` in the place of a node names the
//! view itself: as the parent of an `Insert`, the layer above the page, and
//! as the node of an event op, every event of the view.

pub(crate) mod animation;
#[cfg(test)]
mod dump;
#[cfg(test)]
mod reader;
pub(crate) mod scroll;
mod writer;

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) use dump::dump;
#[cfg(test)]
pub(crate) use reader::{DecodeError, Op, OpReader, Section, TextLines};
pub(crate) use scroll::ScrollOp;
pub(crate) use writer::OpWriter;

pub(crate) const MAGIC: u32 = 0x504F_554C;
pub(crate) const VERSION: u32 = 4;
pub(crate) const HEADER_WORDS: usize = 6;
pub(crate) const NONE: u32 = u32::MAX;
pub(crate) const FINISH_FIRST_SCREEN: u32 = 1;
pub(crate) const LAYOUT_FIXED: u32 = 1;
pub(crate) const LAYOUT_SCROLL_EXTENT: u32 = 2;
pub(crate) const LAYOUT_CONTAINED: u32 = 4;

pub(crate) mod opcode {
  pub(crate) const CREATE: u8 = 1;
  pub(crate) const INSERT: u8 = 2;
  pub(crate) const REMOVE: u8 = 3;
  pub(crate) const DESTROY: u8 = 4;
  pub(crate) const SET_ATTRIBUTE: u8 = 5;
  pub(crate) const REMOVE_ATTRIBUTE: u8 = 6;
  pub(crate) const SET_STYLE: u8 = 7;
  pub(crate) const REMOVE_STYLE: u8 = 8;
  pub(crate) const SET_LAYOUT: u8 = 9;
  pub(crate) const SET_TEXT: u8 = 10;
  pub(crate) const ENABLE_EVENT: u8 = 11;
  pub(crate) const DISABLE_EVENT: u8 = 12;
  pub(crate) const SET_ROOT: u8 = 13;
  pub(crate) const FINISH: u8 = 14;
  pub(crate) const SET_INLINE: u8 = 15;
  pub(crate) const TRACK_SCROLLER: u8 = 16;
  pub(crate) const SET_CIRCULAR: u8 = 17;
  pub(crate) const SET_SCROLL_OFFSET: u8 = 18;
  pub(crate) const SET_STICKY: u8 = 19;
  pub(crate) const CLEAR_STICKY: u8 = 20;
  pub(crate) const LOAD_PICTURE: u8 = 21;
  pub(crate) const FORGET_PICTURE: u8 = 22;
  pub(crate) const SET_PICTURE: u8 = 23;
  pub(crate) const SET_PARAMETER: u8 = 24;
  pub(crate) const SET_FIELD_VALUE: u8 = 25;
  pub(crate) const SET_FIELD_SELECTION: u8 = 26;
  pub(crate) const SET_FIELD_FOCUS: u8 = 27;
  pub(crate) const SET_ANIMATIONS: u8 = 28;
  pub(crate) const SET_LOOSE_TEXT: u8 = 29;
}

pub(crate) type NodeId = u32;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct PictureRequest<'a> {
  pub(crate) markup: Option<&'a str>,
  pub(crate) crossorigin: Option<&'a str>,
  pub(crate) referrerpolicy: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub(crate) enum Kind {
  Box = 0,
  Text = 1,
  Inline = 2,
  Picture = 3,
  LineControl = 4,
  AreaControl = 5,
  Video = 6,
  Frame = 7,
  WebView = 8,
  Audio = 9,
}

impl Kind {
  #[cfg(test)]
  pub(crate) const ALL: [Self; 10] = [
    Self::Box,
    Self::Text,
    Self::Inline,
    Self::Picture,
    Self::LineControl,
    Self::AreaControl,
    Self::Video,
    Self::Frame,
    Self::WebView,
    Self::Audio,
  ];

  #[must_use]
  pub(crate) const fn name(self) -> &'static str {
    match self {
      Self::Box => "box",
      Self::Text => "text",
      Self::Inline => "inline",
      Self::Picture => "picture",
      Self::LineControl => "line-control",
      Self::AreaControl => "area-control",
      Self::Video => "video",
      Self::Frame => "frame",
      Self::WebView => "web-view",
      Self::Audio => "audio",
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct LineEnd {
  pub(crate) at: u32,
  pub(crate) held: u32,
  pub(crate) breaks: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct FieldBasis {
  pub(crate) version: u32,
  pub(crate) seen: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Edges {
  pub(crate) top: f32,
  pub(crate) right: f32,
  pub(crate) bottom: f32,
  pub(crate) left: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Layout {
  pub(crate) x: f32,
  pub(crate) y: f32,
  pub(crate) width: f32,
  pub(crate) height: f32,
  pub(crate) padding: Edges,
  pub(crate) border: Edges,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Placement {
  pub(crate) fixed: bool,
  pub(crate) contained: bool,
  pub(crate) scroll_extent: Option<(f32, f32)>,
}

impl Placement {
  #[must_use]
  pub(crate) const fn flags(self) -> u32 {
    let mut flags = 0;
    if self.fixed {
      flags |= LAYOUT_FIXED;
    }
    if self.scroll_extent.is_some() {
      flags |= LAYOUT_SCROLL_EXTENT;
    }
    if self.contained {
      flags |= LAYOUT_CONTAINED;
    }
    flags
  }
}

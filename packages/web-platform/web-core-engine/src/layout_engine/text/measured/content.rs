// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a paragraph is laid out from: normalized text, the styles of its
//! stretches, its atomic boxes, its preserved tabs and its inline box edges.
//!
//! White-space processing has already happened
//! ([`super::super::paragraph::content`]); byte offsets here are offsets of
//! the normalized text. A truncated paragraph is laid out from the
//! [head](Content::head) of the content with a marker appended, so the text
//! before the marker keeps its styles, boxes and tabs.
//!
//! An inline box edge is the margin, border and padding a non-atomic inline
//! box has on one side. It is a thing on the line with a width, not text, so
//! it is kept beside the text, at the byte it sits before: it joins no letters
//! and cannot change what the line-break and bidi analyses see.
//!
//! An edge belongs to the content next to it. At one place in the text the
//! edges before the first start edge belong to the content before them and
//! the rest to the content after them, so an empty box, whose end edge
//! follows its start edge, goes whole with what follows it.
//! [`belongs_after`] is that rule, and a line that breaks at the place
//! breaks there.
//!
//! An atomic box is no character of the normalized text either, but bidi and
//! line breaking treat it as one, so the text a paragraph works on has a
//! [`OBJECT`] before each box's byte. [`Objects`] maps between the two.

use core::ops::Range;

use crate::layout_engine::text::paragraph::content::{
  InlineBoxSpec, InlineItem, NormalizedBlock, WhiteSpaceProcessing,
};
use crate::layout_engine::text::paragraph::{
  BreakStyle, Direction, RunBreaking, RunStyle, TextWrap, WhiteSpaceCollapse,
};

pub(in crate::layout_engine::text) const OBJECT: char = '\u{FFFC}';

pub(in crate::layout_engine::text) const OBJECT_LEN: u32 = 3;

#[derive(Debug, Default)]
pub(in crate::layout_engine::text) struct Objects {
  pub(in crate::layout_engine::text) at: Vec<u32>,
}

impl Objects {
  pub(in crate::layout_engine::text) fn text_byte(&self, byte: u32) -> u32 {
    let before = self.at.partition_point(|&at| at < byte);
    byte - OBJECT_LEN * small(before)
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text) enum EdgeSide {
  Start,
  End,
}

pub(super) fn belongs_after(edges: &[Edge]) -> usize {
  edges
    .iter()
    .position(|edge| edge.side == EdgeSide::Start)
    .unwrap_or(edges.len())
}

#[derive(Debug, Clone)]
pub(in crate::layout_engine::text) struct StyledRun {
  pub(in crate::layout_engine::text) style: RunStyle,
  pub(in crate::layout_engine::text) breaking: BreakStyle,
  pub(in crate::layout_engine::text) hanging: WhiteSpaceCollapse,
  pub(in crate::layout_engine::text) source: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::layout_engine::text) struct RunAt {
  pub(in crate::layout_engine::text) bytes: Range<u32>,
  pub(in crate::layout_engine::text) style: u32,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text) struct AtomAt {
  pub(in crate::layout_engine::text) byte: u32,
  pub(in crate::layout_engine::text) text_wrap: TextWrap,
  pub(in crate::layout_engine::text) spec: InlineBoxSpec,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text) struct Edge {
  pub(in crate::layout_engine::text) byte: u32,
  pub(in crate::layout_engine::text) atoms_before: u32,
  pub(in crate::layout_engine::text) side: EdgeSide,
  pub(in crate::layout_engine::text) direction: Direction,
  pub(in crate::layout_engine::text) width: f32,
  pub(in crate::layout_engine::text) span: u32,
}

#[derive(Debug, Clone, Default)]
pub(in crate::layout_engine::text) struct Content {
  pub(in crate::layout_engine::text) text: String,
  pub(in crate::layout_engine::text) styles: Vec<StyledRun>,
  pub(in crate::layout_engine::text) runs: Vec<RunAt>,
  pub(in crate::layout_engine::text) atoms: Vec<AtomAt>,
  pub(in crate::layout_engine::text) tabs: Vec<u32>,
  pub(in crate::layout_engine::text) edges: Vec<Edge>,
}

pub(in crate::layout_engine::text) fn small(value: usize) -> u32 {
  u32::try_from(value).expect("paragraph offsets fit u32")
}

impl Content {
  pub(in crate::layout_engine::text) fn of(
    block: &NormalizedBlock,
    items: &[InlineItem<'_>],
    processing: WhiteSpaceProcessing,
    breaking: RunBreaking<'_>,
  ) -> Self {
    let mut styles = Vec::new();
    let mut style_of = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
      style_of.push(small(styles.len()));
      if let InlineItem::Run(run) = item {
        let source = small(index);
        styles.push(StyledRun {
          style: run.style.clone(),
          breaking: breaking.of(source),
          hanging: match processing {
            WhiteSpaceProcessing::Verbatim { .. } => WhiteSpaceCollapse::Collapse,
            WhiteSpaceProcessing::Css => run.white_space,
          },
          source,
        });
      }
    }
    Self {
      text: block.text.clone(),
      styles,
      runs: block
        .ranges
        .iter()
        .map(|range| RunAt {
          bytes: range.bytes.clone(),
          style: style_of[range.item as usize],
        })
        .collect(),
      atoms: block
        .boxes
        .iter()
        .map(|entry| AtomAt {
          byte: entry.byte,
          text_wrap: breaking.of(entry.item).text_wrap,
          spec: match items[entry.item as usize] {
            InlineItem::Box(spec) => spec,
            _ => unreachable!("box slots only reference box items"),
          },
        })
        .collect(),
      tabs: block.tabs.clone(),
      edges: Vec::new(),
    }
  }

  pub(in crate::layout_engine::text) fn head(&self, byte: u32, atoms: usize) -> Self {
    let atoms_before = small(atoms);
    Self {
      text: self.text[..byte as usize].to_owned(),
      styles: self.styles.clone(),
      runs: self
        .runs
        .iter()
        .take_while(|run| run.bytes.start < byte)
        .map(|run| RunAt {
          bytes: run.bytes.start..run.bytes.end.min(byte),
          style: run.style,
        })
        .collect(),
      atoms: self.atoms[..atoms].to_vec(),
      tabs: self
        .tabs
        .iter()
        .copied()
        .take_while(|&tab| tab < byte)
        .collect(),
      edges: self
        .edges
        .iter()
        .copied()
        .filter(|edge| edge.byte <= byte && edge.atoms_before <= atoms_before)
        .collect(),
    }
  }

  pub(in crate::layout_engine::text) fn run_of(&self, source: u32) -> &StyledRun {
    let index = self
      .styles
      .binary_search_by_key(&source, |run| run.source)
      .expect("a styled range names a run item");
    &self.styles[index]
  }

  pub(in crate::layout_engine::text) fn push(&mut self, text: &str, style: StyledRun) {
    let start = small(self.text.len());
    self.text.push_str(text);
    self.runs.push(RunAt {
      bytes: start..small(self.text.len()),
      style: small(self.styles.len()),
    });
    self.styles.push(style);
  }

  pub(in crate::layout_engine::text) fn append(&mut self, tail: &Self) {
    let bytes = small(self.text.len());
    let styles = small(self.styles.len());
    let atoms = small(self.atoms.len());
    self.text.push_str(&tail.text);
    self.styles.extend_from_slice(&tail.styles);
    self.runs.extend(tail.runs.iter().map(|run| RunAt {
      bytes: run.bytes.start + bytes..run.bytes.end + bytes,
      style: run.style + styles,
    }));
    self.atoms.extend(tail.atoms.iter().map(|atom| AtomAt {
      byte: atom.byte + bytes,
      ..*atom
    }));
    self.tabs.extend(tail.tabs.iter().map(|tab| tab + bytes));
    self.edges.extend(tail.edges.iter().map(|edge| Edge {
      byte: edge.byte + bytes,
      atoms_before: edge.atoms_before + atoms,
      ..*edge
    }));
  }
}

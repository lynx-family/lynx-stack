// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Cut computation for `text-maxline` / `text-maxlength` truncation.
//!
//! The algorithm is the web reference implementation's slow path
//! (`XTextTruncation.ts`), verified against its source, including which marker
//! shows. All cut arithmetic runs against the line's *visible* end, matching
//! the web's rect-derived line ranges. Retreat works at grapheme granularity
//! rather than the web's raw UTF-16 stepping, so a cut never splits a surrogate
//! pair or grapheme, which deviates from the web.
//!
//! `text-maxlength` follows native Lynx instead: the text is cut, and its dots
//! appended, before the paragraph is analysed, so every cut here is one of that
//! text. The web counts the lines of the uncut text.

use super::style::TextOverflow;
use crate::layout_engine::text::measured::{LaidOut, NaturalLine, small};
use crate::layout_engine::text::paragraph::content::{NormalizedBlock, StyledRange};

const ELLIPSIS_UNITS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text::block) struct OverflowCut {
  pub(in crate::layout_engine::text::block) unit: u32,
  pub(in crate::layout_engine::text::block) truncation_visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text::block) struct CutPlan {
  pub(in crate::layout_engine::text::block) cut_byte: u32,
  pub(in crate::layout_engine::text::block) cut_unit: u32,
  pub(in crate::layout_engine::text::block) cut_line: u32,
  pub(in crate::layout_engine::text::block) tail: Tail,
  pub(in crate::layout_engine::text::block) truncation_visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::layout_engine::text::block) enum Tail {
  None,
  Dots { count: u32, item: u32 },
  Truncation,
}

pub(in crate::layout_engine::text::block) struct Broken<'a> {
  pub(in crate::layout_engine::text::block) view: LaidOut<'a>,
  pub(in crate::layout_engine::text::block) block: &'a NormalizedBlock,
  pub(in crate::layout_engine::text::block) lines: &'a [NaturalLine],
  pub(in crate::layout_engine::text::block) content_end: u32,
  pub(in crate::layout_engine::text::block) more_content: bool,
}

#[derive(Debug, Clone, Copy)]
pub(in crate::layout_engine::text::block) struct Marker {
  pub(in crate::layout_engine::text::block) present: bool,
  pub(in crate::layout_engine::text::block) width: Option<f32>,
}

pub(in crate::layout_engine::text::block) fn plan(
  broken: &Broken<'_>,
  overflow: TextOverflow,
  marker: Marker,
  overflow_cut: Option<OverflowCut>,
  width: Option<f32>,
) -> Option<CutPlan> {
  let &Broken {
    view,
    block,
    lines: natural_lines,
    content_end,
    more_content,
  } = broken;
  let last = *natural_lines.last()?;
  let dots_on_last = last
    .end_byte
    .saturating_sub(content_end.max(last.start_byte));

  let mut truncation_visible = false;
  let mut maxline_dots = None;
  let maxline_cut = if more_content {
    let line_index = natural_lines.len() - 1;
    Some(if let Some(truncation_width) = marker.width {
      if width.is_some_and(|container| truncation_width >= container) {
        last.start_unit
      } else {
        truncation_visible = true;
        view.retreat_for_width(block, line_index, &last, truncation_width)
      }
    } else if overflow == TextOverflow::Ellipsis {
      let units = last.end_unit - last.start_unit + dots_on_last;
      if units < ELLIPSIS_UNITS {
        maxline_dots = Some(units);
        last.start_unit
      } else {
        maxline_dots = Some(ELLIPSIS_UNITS);
        last.end_unit + dots_on_last - ELLIPSIS_UNITS
      }
    } else {
      last.end_unit
    })
  } else {
    None
  };

  let overflow_cut = overflow_cut.map(|cut| {
    truncation_visible |= cut.truncation_visible;
    cut.unit
  });

  let cut_unit = [maxline_cut, overflow_cut].into_iter().flatten().min()?;

  let cut_byte = block
    .map
    .unit_to_byte(&block.text, cut_unit)
    .unwrap_or_else(|| content_end.max(last.start_byte));

  let tail = if truncation_visible {
    Tail::Truncation
  } else if marker.present {
    Tail::None
  } else if overflow == TextOverflow::Ellipsis {
    let count = maxline_dots.unwrap_or(ELLIPSIS_UNITS);
    match (count, dots_item(&block.ranges, cut_byte)) {
      (0, _) | (_, None) => Tail::None,
      (count, Some(item)) => Tail::Dots { count, item },
    }
  } else {
    Tail::None
  };

  let cut_line = natural_lines
    .iter()
    .position(|line| line.consumed_end > cut_unit)
    .unwrap_or(natural_lines.len() - 1);

  Some(CutPlan {
    cut_byte,
    cut_unit,
    cut_line: small(cut_line),
    tail,
    truncation_visible,
  })
}

pub(in crate::layout_engine::text::block) fn dots_item(
  ranges: &[StyledRange],
  cut_byte: u32,
) -> Option<u32> {
  if cut_byte > 0
    && let Some(range) = ranges
      .iter()
      .find(|range| range.bytes.start < cut_byte && cut_byte <= range.bytes.end)
  {
    return Some(range.item);
  }
  ranges.first().map(|range| range.item)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_dots_inherit_the_style_of_the_run_containing_the_cut() {
    let ranges = [
      StyledRange {
        bytes: 0..4,
        item: 0,
      },
      StyledRange {
        bytes: 4..9,
        item: 2,
      },
    ];
    assert_eq!(dots_item(&ranges, 3), Some(0));
    assert_eq!(dots_item(&ranges, 4), Some(0));
    assert_eq!(dots_item(&ranges, 5), Some(2));
    assert_eq!(
      dots_item(&ranges, 0),
      Some(0),
      "cut at start falls back to the first run"
    );
    assert_eq!(
      dots_item(&[], 0),
      None,
      "a paragraph without runs has no dots style"
    );
  }
}

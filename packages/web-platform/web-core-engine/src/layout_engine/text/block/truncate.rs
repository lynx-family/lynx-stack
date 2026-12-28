// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Cut computation for `text-maxline` / `text-maxlength` truncation.
//!
//! The algorithm is the web reference implementation's slow path
//! (`XTextTruncation.ts`), verified against its source, including how the
//! maxline and maxlength candidates combine and which marker shows. All cut
//! arithmetic runs against the line's *visible* end, matching the web's
//! rect-derived line ranges. Retreat works at cluster granularity rather than
//! the web's raw UTF-16 stepping, so a cut never splits a surrogate pair or
//! grapheme, which deviates from the web.

use parley::Layout;

use super::style::{BlockStyle, TextOverflow};
use crate::layout_engine::style::TextBrush;
use crate::layout_engine::text::paragraph::content::{BoxAt, SourceMap, StyledRange};
use crate::layout_engine::text::paragraph::shape::{self, NaturalLine, Objects};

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

#[allow(clippy::too_many_arguments, reason = "one decision reads both spaces")]
pub(in crate::layout_engine::text::block) fn plan(
  natural: &Layout<TextBrush>,
  natural_lines: &[NaturalLine],
  text: &str,
  map: &SourceMap,
  ranges: &[StyledRange],
  slots: &[BoxAt],
  style: &BlockStyle,
  maxline_overflow: bool,
  has_truncation: bool,
  truncation_width: Option<f32>,
  overflow_cut: Option<OverflowCut>,
  width: Option<f32>,
) -> Option<CutPlan> {
  let last = *natural_lines.last()?;
  let consumed_end = last.consumed_end;

  let mut truncation_visible = false;
  let mut maxline_dots = None;
  let maxline_cut = if maxline_overflow {
    let line_index = natural_lines.len() - 1;
    Some(if let Some(truncation_width) = truncation_width {
      if width.is_some_and(|container| truncation_width >= container) {
        last.start_unit
      } else {
        truncation_visible = true;
        retreat_for_width(
          natural,
          line_index,
          last,
          text,
          map,
          slots,
          truncation_width,
        )
      }
    } else if style.overflow == TextOverflow::Ellipsis {
      let units = last.end_unit - last.start_unit;
      if units < ELLIPSIS_UNITS {
        maxline_dots = Some(units);
        last.start_unit
      } else {
        maxline_dots = Some(ELLIPSIS_UNITS);
        last.end_unit - ELLIPSIS_UNITS
      }
    } else {
      last.end_unit
    })
  } else {
    None
  };

  let maxchars_cut = style
    .max_chars
    .filter(|&max_chars| max_chars < consumed_end);

  let overflow_cut = overflow_cut.map(|cut| {
    truncation_visible |= cut.truncation_visible;
    cut.unit
  });

  let cut_unit = [maxline_cut, maxchars_cut, overflow_cut]
    .into_iter()
    .flatten()
    .min()?;

  let cut_byte = map
    .unit_to_byte(text, cut_unit)
    .unwrap_or_else(|| u32::try_from(text.len()).expect("text fits u32"));

  let tail = if truncation_visible {
    Tail::Truncation
  } else if has_truncation {
    Tail::None
  } else if style.overflow == TextOverflow::Ellipsis {
    let count = maxline_dots.unwrap_or(ELLIPSIS_UNITS);
    match (count, dots_item(ranges, cut_byte)) {
      (0, _) | (_, None) => Tail::None,
      (count, Some(item)) => Tail::Dots { count, item },
    }
  } else {
    Tail::None
  };

  let cut_line = natural_lines
    .iter()
    .position(|line| {
      if tail == Tail::None && maxchars_cut == Some(cut_unit) {
        line.consumed_end >= cut_unit
      } else {
        line.consumed_end > cut_unit
      }
    })
    .unwrap_or(natural_lines.len() - 1);

  Some(CutPlan {
    cut_byte,
    cut_unit,
    cut_line: u32::try_from(cut_line).expect("line count fits u32"),
    tail,
    truncation_visible,
  })
}

pub(in crate::layout_engine::text::block) fn retreat_for_width(
  natural: &Layout<TextBrush>,
  line_index: usize,
  line: NaturalLine,
  text: &str,
  map: &SourceMap,
  slots: &[BoxAt],
  needed: f32,
) -> u32 {
  let atoms = line_atoms(natural, line_index, line, text, map, slots);

  let mut freed = 0.0;
  let mut cut = line.start_unit;
  for (removed, &(unit, advance)) in atoms.iter().rev().enumerate() {
    freed += advance;
    cut = unit;
    if removed >= 1 && freed >= needed {
      break;
    }
  }
  cut
}

fn line_atoms(
  natural: &Layout<TextBrush>,
  line_index: usize,
  line: NaturalLine,
  text: &str,
  map: &SourceMap,
  slots: &[BoxAt],
) -> Vec<(u32, f32)> {
  let parley_line = natural.get(line_index).expect("the cut line is committed");
  let objects = Objects::of(natural);
  let mut atoms = Vec::new();
  for run in parley_line.runs() {
    for cluster in run.clusters() {
      let start = cluster.text_range().start;
      if objects.slot_at(start).is_some() {
        continue;
      }
      let unit = map.byte_to_unit(text, objects.text_byte(start));
      if unit < line.end_unit {
        atoms.push((unit, cluster.advance()));
      }
    }
  }
  let mut line_boxes = shape::line_boxes(natural);
  for earlier in natural.lines().take(line_index) {
    let _ = line_boxes.on(&earlier);
  }
  for inline_box in line_boxes.on(&parley_line) {
    let slot = usize::try_from(inline_box.id).expect("slot ids are table indexes");
    let unit = slots[slot].unit;
    if unit < line.end_unit {
      atoms.push((unit, inline_box.width));
    }
  }
  atoms.sort_unstable_by_key(|atom| atom.0);
  atoms
}

pub(in crate::layout_engine::text::block) fn clip_boundary(
  natural: &Layout<TextBrush>,
  line_index: usize,
  line: NaturalLine,
  text: &str,
  map: &SourceMap,
  slots: &[BoxAt],
  limit: f32,
) -> u32 {
  let atoms = line_atoms(natural, line_index, line, text, map, slots);
  let mut advance = 0.0;
  for &(unit, atom) in &atoms {
    advance += atom;
    if advance > limit {
      return unit;
    }
  }
  line.end_unit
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

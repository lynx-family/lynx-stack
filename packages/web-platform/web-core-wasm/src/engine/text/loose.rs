// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The loose form of a laid-out text: its characters in the host element,
//! which the browser sets by itself, where that gives the lines the engine
//! laid out.
//!
//! The strict form (`text.rs`) has one positioned element a run. Most texts of
//! a card are one or several lines of one style, and for those the
//! browser needs only the characters, a break where the engine broke a
//! line, `white-space: pre`, the line height and `text-align`. `loose_lines`
//! decides from the laid-out lines whether that holds: only left-to-right
//! runs, no box, no element inside the text and no gradient, every
//! line one line height below the one before it, its runs without gaps, and
//! its start where `text-align` puts a line of that width. Whatever moves a
//! line otherwise (an indent) fails the last test, so it needs none of its
//! own. A preserved tab does: it is a space in the run's text and its width is
//! known only from its advance.
//!
//! That all runs have one style, which the host then has, is `loose_style`'s
//! test (`text.rs`).
//!
//! The browser centres the ascent and the descent of the host's font in the line
//! height, with the half above rounded down to a whole pixel, as the engine does.
//! Something that moves a line's baseline (a strut of another font) makes the
//! two differ, so the first line's baseline is compared with that sum.
//!
//! The tolerance is 1/64 px, the browser's layout unit. The engine aligns a
//! line in the unrounded box and the browser in the rounded one, whose width
//! differs by up to a pixel, so a centred or end-aligned line may start as
//! much further off as its alignment takes from that width. The line height
//! is sent as a whole number of units, and a text of so many lines that the
//! last would be half a pixel off is strict.
//!
//! The characters are the text's source: one text of the host without an
//! element of a `raw-text`, since none is the target of an event
//! (`docs/lynx-view-compat.md`). Nothing is added to them where the engine broke
//! a line: a `LineEnd` names the place, and the browser breaks there at an
//! element of generated content. A line that ends with a line feed of the source
//! has it as a character. The two are told apart by the source offsets: a line
//! feed is in no run, so it is missing between the lines it separates.
//!
//! White space hanging at the end of a line has no part in the engine's
//! alignment, and the browser counts it under `white-space: pre`. In a line that
//! is not start-aligned, unless it fills its box and then starts at the edge in
//! both, the `LineEnd` holds it and gives it no width.

use web_core_engine::link::NodeId;
use web_core_engine::link::layout::{Direction, LaidOutItem, LaidOutRun, LaidOutText, RunRole};
use web_core_engine::link::stylo::computed_values::direction;
use web_core_engine::link::stylo::values::computed::TextAlign;
use web_core_engine::lynx::LynxDocument;

use super::inline_chain;
use crate::ops::LineEnd;

const LAYOUT_UNIT: f32 = 1.0 / 64.0;

const MOST_DRIFT: f32 = 0.5;

const HANGING: [char; 2] = [' ', '\u{3000}'];

#[derive(Debug)]
pub(super) struct LooseLine<'t> {
  runs: Vec<LaidOutRun<'t>>,
  shown: usize,
}

#[derive(Debug)]
pub(super) struct LooseLines<'t> {
  pub(super) align: &'static str,
  pub(super) height: f32,
  pub(super) lines: Vec<LooseLine<'t>>,
}

#[derive(Debug, Default, PartialEq, Eq, Hash)]
pub(super) struct LooseText {
  pub(super) characters: String,
  pub(super) ends: Vec<LineEnd>,
}

fn units(text: &str) -> u32 {
  u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

fn near(left: f32, right: f32) -> bool {
  (left - right).abs() <= LAYOUT_UNIT
}

fn alignment(document: &LynxDocument, host: NodeId) -> Option<(&'static str, f32)> {
  let style = document.get(host)?.computed_style()?;
  let (left, center, right) = (("left", 0.0), ("center", 0.5), ("right", 1.0));
  let rtl = style.get_inherited_box().direction == direction::T::Rtl;
  let value = match style.get_inherited_text().text_align {
    TextAlign::Left => left,
    TextAlign::Center => center,
    TextAlign::Right => right,
    TextAlign::Start => {
      if rtl {
        right
      } else {
        left
      }
    }
    TextAlign::End => {
      if rtl {
        left
      } else {
        right
      }
    }
  };
  Some(value)
}

pub(super) fn loose_lines<'t>(
  document: &LynxDocument,
  host: NodeId,
  text: &'t LaidOutText<'t>,
) -> Option<LooseLines<'t>> {
  if text.has_tabs() {
    return None;
  }
  let origin = text.content_origin();
  let mut lines: Vec<LooseLine<'t>> = Vec::new();
  let mut spans = Vec::new();
  let mut first: Option<(f32, f32)> = None;
  let mut top = origin.y;
  for line in text.lines() {
    let (height, ascent) =
      *first.get_or_insert((line.bottom() - line.top(), line.baseline() - line.top()));
    if !near(line.top(), top)
      || !near(line.bottom(), top + height)
      || !near(line.baseline(), top + ascent)
    {
      return None;
    }
    top += height;
    let mut runs: Vec<LaidOutRun<'t>> = Vec::new();
    let mut pen = None;
    for item in line.items() {
      let LaidOutItem::Run(run) = item else {
        return None;
      };
      if run.direction != Direction::Ltr
        || !near(run.baseline, line.baseline())
        || pen.is_some_and(|pen| !near(pen, run.x))
        || text.gradient_box(&run).is_some()
        || !inline_chain(document, run.node, host).is_empty()
      {
        return None;
      }
      pen = Some(run.x + run.advance);
      runs.push(run);
    }
    let begin = runs.first().map(|run| run.x);
    spans.push((begin, pen, line.hanging_advance()));
    let shown = runs.iter().map(|run| run.text.len()).sum();
    lines.push(LooseLine { runs, shown });
  }
  let (laid_out, ascent) = first?;
  let height = (laid_out / LAYOUT_UNIT).round() * LAYOUT_UNIT;
  let run = lines.iter().flat_map(|line| &line.runs).next()?;
  let half_leading = ((height - run.ascent - run.descent) / 2.0).floor();
  if !near(ascent, run.ascent + half_leading) {
    return None;
  }
  let layout = document.rounded_layout(host)?;
  let room = layout.size.width - layout.border.horizontal_sum() - layout.padding.horizontal_sum();
  let (align, share) = alignment(document, host)?;
  for (LooseLine { runs, shown }, span) in lines.iter_mut().zip(spans) {
    if let (Some(begin), Some(end), hanging) = span {
      let free = (room - (end - begin - hanging)).max(0.0);
      if (begin - origin.x - free * share).abs() > LAYOUT_UNIT + share {
        return None;
      }
      if share > 0.0 && hanging > 0.0 && free > 0.0 {
        for run in runs.iter().rev() {
          let kept = run.text.trim_end_matches(HANGING).len();
          *shown -= run.text.len() - kept;
          if kept > 0 {
            break;
          }
        }
      }
    }
  }
  let count = u16::try_from(lines.len()).ok()?;
  if (laid_out - height).abs() * f32::from(count) > MOST_DRIFT {
    return None;
  }
  Some(LooseLines {
    align,
    height,
    lines,
  })
}

impl<'t> LooseLines<'t> {
  pub(super) fn runs(&self) -> impl Iterator<Item = &LaidOutRun<'t>> {
    self.lines.iter().flat_map(|line| &line.runs)
  }

  pub(super) fn text(&self, text: &LaidOutText<'_>) -> LooseText {
    let mut loose = LooseText::default();
    let (mut counted, mut at) = (0, 0);
    let (mut reached, mut breaks, mut held) = (0, 0, 0);
    let mut end = |loose: &mut LooseText, held: &mut u32, breaks: bool| {
      at += units(&loose.characters[counted..]);
      counted = loose.characters.len();
      let held = std::mem::take(held);
      let at = at - held;
      loose.ends.push(LineEnd { at, held, breaks });
    };
    for line in &self.lines {
      if let (Some(first), Some(last)) = (line.runs.first(), line.runs.last()) {
        let fed = breaks.min(text.source_unit(first, 0).saturating_sub(reached));
        if held > 0 && fed > 0 {
          end(&mut loose, &mut held, false);
        }
        for _ in 0..fed {
          loose.characters.push('\n');
        }
        for _ in fed..breaks {
          end(&mut loose, &mut held, true);
        }
        breaks = 0;
        let start = loose.characters.len();
        for run in &line.runs {
          loose.characters.push_str(run.text);
        }
        held = units(&loose.characters[start + line.shown..]);
        reached = text.source_unit(last, u32::MAX);
      }
      breaks += 1;
    }
    if held > 0 {
      end(&mut loose, &mut held, false);
    }
    for _ in 1..breaks {
      loose.characters.push('\n');
    }
    loose
  }

  pub(super) fn source_unit(&self, text: &LaidOutText<'_>, offset: u32) -> u32 {
    let mut content = 0;
    for run in self.runs() {
      if run.role != RunRole::Content && offset > content {
        return text.source_unit(run, 0);
      }
      content = text.source_unit(run, u32::MAX);
    }
    offset
  }
}

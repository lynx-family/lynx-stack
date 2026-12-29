// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Paragraph-wide parameters of one Lynx text block.
//!
//! The run-level vocabulary is the paragraph core's
//! ([`crate::layout_engine::text::paragraph`]); what is added here is what only a Lynx
//! `<text>` has: the `text-maxline` and `text-maxlength` limits, which arrive
//! through [`LynxTextStyle`](crate::layout_engine::style::LynxTextStyle), the `text-overflow` value
//! the truncation marker is gated on, and the `overflow-wrap` the block always
//! breaks with. Custom inline-truncation is content, not a parameter.

use core::num::NonZeroU32;

use crate::layout_engine::text::paragraph::content::WhiteSpaceProcessing;
use crate::layout_engine::text::paragraph::{
  BreakStyle, Direction, IndentKeywords, OverflowWrap, RunStyle, TextAlign, TextWrap, WordBreak,
};

#[derive(Debug, Clone, PartialEq, Default)]
pub struct BlockStyle {
  pub text_align: TextAlign,
  pub direction: Direction,
  pub text_wrap: TextWrap,
  pub word_break: WordBreak,
  pub overflow: TextOverflow,
  pub max_lines: Option<NonZeroU32>,
  pub max_chars: Option<u32>,
  pub strut: Option<RunStyle>,
  pub strut_line_when_empty: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextOverflow {
  #[default]
  Clip,
  Ellipsis,
}

impl BlockStyle {
  pub(in crate::layout_engine::text) fn processing(&self, content: bool) -> WhiteSpaceProcessing {
    WhiteSpaceProcessing::Verbatim {
      first_line_only: content && self.text_wrap == TextWrap::NoWrap,
    }
  }

  pub(in crate::layout_engine::text) const INDENT_KEYWORDS: IndentKeywords = IndentKeywords {
    each_line: true,
    hanging: false,
  };

  pub(in crate::layout_engine::text) const fn breaking(&self) -> BreakStyle {
    BreakStyle {
      word_break: self.word_break,
      text_wrap: self.text_wrap,
      overflow_wrap: OverflowWrap::BreakWord,
    }
  }

  pub(in crate::layout_engine::text) fn shapes_as(
    &self,
    built: &Self,
    built_strut: Option<&RunStyle>,
  ) -> bool {
    self.text_wrap == built.text_wrap
      && self.max_chars == built.max_chars
      && (self.max_chars.is_none() || self.overflow == built.overflow)
      && self.word_break == built.word_break
      && self.strut_line_when_empty == built.strut_line_when_empty
      && match &self.strut {
        Some(strut) => built_strut == Some(strut),
        None if self.strut_line_when_empty => {
          built_strut.is_some_and(|strut| *strut == RunStyle::default())
        }
        None => built_strut.is_none(),
      }
  }
}

impl BlockStyle {
  #[must_use]
  pub fn from_container_style<
    S: crate::layout_engine::style::LynxTextStyle,
    R: crate::layout_engine::style::TextRunStyle,
  >(
    style: &S,
    own_font: &R,
  ) -> Self {
    use stylo::values::specified::text::TextOverflowSide;

    Self {
      text_align: style.text_align().into(),
      direction: style.direction().into(),
      text_wrap: wrap_mode(style.text_wrap_mode(), style.white_space_collapse()),
      word_break: style.word_break().into(),
      overflow: match style.text_overflow().second {
        TextOverflowSide::Clip => TextOverflow::Clip,
        TextOverflowSide::Ellipsis => TextOverflow::Ellipsis,
      },
      max_lines: style.text_maxline(),
      max_chars: style.text_maxlength(),
      strut: Some(RunStyle::from_run_style(own_font)),
      strut_line_when_empty: false,
    }
  }
}

fn wrap_mode(
  mode: stylo::computed_values::text_wrap_mode::T,
  collapse: stylo::computed_values::white_space_collapse::T,
) -> TextWrap {
  use stylo::computed_values::white_space_collapse::T as Collapse;

  let wrap = TextWrap::from(mode);
  if wrap == TextWrap::NoWrap && collapse != Collapse::Collapse {
    TextWrap::Wrap
  } else {
    wrap
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use stylo::values::computed::font::{GenericFontFamily, SingleFontFamily};
  use stylo::values::computed::{FontStyle, FontWeight};

  use super::*;
  use crate::layout_engine::text::paragraph::{LineHeight, RunStyle, VerticalAlign};

  #[test]
  fn a_block_wraps_unless_white_space_is_nowrap() {
    use stylo::computed_values::text_wrap_mode::T as Mode;
    use stylo::computed_values::white_space_collapse::T as Collapse;

    for (keyword, mode, collapse, expected) in [
      ("normal", Mode::Wrap, Collapse::Collapse, TextWrap::Wrap),
      ("nowrap", Mode::Nowrap, Collapse::Collapse, TextWrap::NoWrap),
      ("pre", Mode::Nowrap, Collapse::Preserve, TextWrap::Wrap),
      ("pre-wrap", Mode::Wrap, Collapse::Preserve, TextWrap::Wrap),
      (
        "pre-line",
        Mode::Wrap,
        Collapse::PreserveBreaks,
        TextWrap::Wrap,
      ),
      (
        "break-spaces",
        Mode::Wrap,
        Collapse::BreakSpaces,
        TextWrap::Wrap,
      ),
    ] {
      assert_eq!(wrap_mode(mode, collapse), expected, "{keyword}");
    }
  }

  #[test]
  fn block_defaults_are_the_lynx_initial_values() {
    let style = BlockStyle::default();
    assert_eq!(style.text_align, TextAlign::Start);
    assert_eq!(style.direction, Direction::Ltr);
    assert_eq!(style.text_wrap, TextWrap::Wrap);
    assert_eq!(style.word_break, WordBreak::Normal);
    assert_eq!(style.overflow, TextOverflow::Clip);
    assert_eq!(style.max_lines, None);
    assert_eq!(style.max_chars, None);
    assert!(!style.strut_line_when_empty);
    assert_eq!(
      style.breaking(),
      BreakStyle {
        word_break: WordBreak::Normal,
        text_wrap: TextWrap::Wrap,
        overflow_wrap: OverflowWrap::BreakWord,
      },
    );

    let run = RunStyle::default();
    assert_eq!(run.font_size, 16.0);
    assert_eq!(run.font_weight, FontWeight::NORMAL);
    assert_eq!(run.font_style, FontStyle::NORMAL);
    assert_eq!(run.letter_spacing, 0.0);
    assert_eq!(run.line_height, LineHeight::Normal);
    assert!(matches!(
      run.font_family.families.list.first(),
      Some(SingleFontFamily::Generic(GenericFontFamily::SansSerif))
    ));
    assert_eq!(VerticalAlign::default(), VerticalAlign::Baseline);
  }
}

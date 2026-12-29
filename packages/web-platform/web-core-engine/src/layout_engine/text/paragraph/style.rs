// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Run-level parameter vocabulary of a paragraph.
//!
//! Plain resolved-value structs instead of the box-protocol wire format or a
//! trait over `ComputedValues`: the Lynx grammar is narrower than stylo's, so
//! small enums make the unsupported states unrepresentable instead of mapped
//! and ignored. Font values stay stylo types: they are already public API of
//! `layout_engine` and cheap to own.

use stylo::values::computed::font::GenericFontFamily;
use stylo::values::computed::{
  FontFamily, FontFeatureSettings, FontStyle, FontVariationSettings, FontWeight, FontWidth,
};

#[derive(Debug, Clone, PartialEq)]
pub struct RunStyle {
  pub font_family: FontFamily,
  pub font_size: f32,
  pub font_weight: FontWeight,
  pub font_style: FontStyle,
  pub font_width: FontWidth,
  pub font_features: FontFeatureSettings,
  pub font_variations: FontVariationSettings,
  pub letter_spacing: f32,
  pub line_height: LineHeight,
}

impl Default for RunStyle {
  fn default() -> Self {
    Self {
      font_family: FontFamily::generic(GenericFontFamily::SansSerif).clone(),
      font_size: 16.0,
      font_weight: FontWeight::NORMAL,
      font_style: FontStyle::NORMAL,
      font_width: FontWidth::NORMAL,
      font_features: FontFeatureSettings::normal(),
      font_variations: FontVariationSettings::normal(),
      letter_spacing: 0.0,
      line_height: LineHeight::Normal,
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum LineHeight {
  #[default]
  Normal,
  Number(f32),
  Px(f32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextAlign {
  #[default]
  Start,
  End,
  Left,
  Right,
  Center,
  Justify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Direction {
  #[default]
  Ltr,
  Rtl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TextWrap {
  #[default]
  Wrap,
  NoWrap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum WhiteSpaceCollapse {
  #[default]
  Collapse,
  PreserveBreaks,
  Preserve,
  BreakSpaces,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum TextSecurity {
  #[default]
  None,
  Circle,
  Disc,
  Square,
}

impl TextSecurity {
  pub(in crate::layout_engine::text) const fn mask(self) -> Option<char> {
    match self {
      Self::None => None,
      Self::Circle => Some('\u{25E6}'),
      Self::Disc => Some('\u{2022}'),
      Self::Square => Some('\u{25A0}'),
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WordBreak {
  #[default]
  Normal,
  BreakAll,
  KeepAll,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OverflowWrap {
  #[default]
  Normal,
  Anywhere,
  BreakWord,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BreakStyle {
  pub word_break: WordBreak,
  pub text_wrap: TextWrap,
  pub overflow_wrap: OverflowWrap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct IndentKeywords {
  pub(crate) each_line: bool,
  pub(crate) hanging: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum VerticalAlign {
  #[default]
  Baseline,
  Sub,
  Super,
  Top,
  TextTop,
  Middle,
  Bottom,
  TextBottom,
  Length(f32),
  Percent(f32),
  Center,
}

impl TextAlign {
  pub(in crate::layout_engine::text) const fn is_left(self, direction: Direction) -> bool {
    matches!(
      (self, direction),
      (Self::Left, _) | (Self::Start, Direction::Ltr) | (Self::End, Direction::Rtl)
    )
  }
}

impl From<stylo::values::computed::TextAlign> for TextAlign {
  fn from(value: stylo::values::computed::TextAlign) -> Self {
    use stylo::values::computed::TextAlign as StyloAlign;

    match value {
      StyloAlign::Start => Self::Start,
      StyloAlign::End => Self::End,
      StyloAlign::Left => Self::Left,
      StyloAlign::Right => Self::Right,
      StyloAlign::Center => Self::Center,
    }
  }
}

impl From<stylo::computed_values::direction::T> for Direction {
  fn from(value: stylo::computed_values::direction::T) -> Self {
    use stylo::computed_values::direction;

    match value {
      direction::T::Rtl => Self::Rtl,
      direction::T::Ltr => Self::Ltr,
    }
  }
}

impl From<stylo::computed_values::text_wrap_mode::T> for TextWrap {
  fn from(value: stylo::computed_values::text_wrap_mode::T) -> Self {
    use stylo::computed_values::text_wrap_mode::T as WrapMode;

    match value {
      WrapMode::Wrap => Self::Wrap,
      WrapMode::Nowrap => Self::NoWrap,
    }
  }
}

impl From<stylo::values::computed::WordBreak> for WordBreak {
  fn from(value: stylo::values::computed::WordBreak) -> Self {
    match value {
      stylo::values::computed::WordBreak::BreakAll => Self::BreakAll,
      stylo::values::computed::WordBreak::KeepAll => Self::KeepAll,
      stylo::values::computed::WordBreak::Normal => Self::Normal,
    }
  }
}

impl RunStyle {
  #[must_use]
  pub fn from_run_style<S: crate::layout_engine::style::TextRunStyle>(style: &S) -> Self {
    use stylo::values::computed::LineHeight as StyloLineHeight;

    Self {
      font_family: style.font_family(),
      font_size: style.font_size(),
      font_weight: style.font_weight(),
      font_style: style.font_style(),
      font_width: style.font_width(),
      font_features: style.font_feature_settings(),
      font_variations: style.font_variation_settings(),
      letter_spacing: style
        .letter_spacing()
        .0
        .resolve(stylo::values::computed::Length::new(0.0))
        .px(),
      line_height: match style.line_height() {
        StyloLineHeight::Normal => LineHeight::Normal,
        StyloLineHeight::Number(factor) => LineHeight::Number(factor.0),
        StyloLineHeight::Length(length) => LineHeight::Px(length.0.px()),
      },
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn left_alignment_is_resolved_against_the_declared_direction() {
    let left = [
      TextAlign::Left,
      TextAlign::Start,
      TextAlign::End,
      TextAlign::Right,
      TextAlign::Center,
      TextAlign::Justify,
    ]
    .map(|align| (align.is_left(Direction::Ltr), align.is_left(Direction::Rtl)));
    let expected = [
      (true, true),
      (true, false),
      (false, true),
      (false, false),
      (false, false),
      (false, false),
    ];
    assert_eq!(left, expected);
  }
}

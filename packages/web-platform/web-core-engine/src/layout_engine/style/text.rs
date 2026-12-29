// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Text style protocol: the CSS a paragraph container and a text run read,
//! and the Lynx `<text>` inputs a text block reads on top.

use core::num::NonZeroU32;
use std::sync::LazyLock;

use stylo::computed_values::{text_wrap_mode, white_space_collapse};
use stylo::custom_properties::Name;
use stylo::properties::ComputedValues;
use stylo::properties_and_values::value::ComputedValueComponent;
use stylo::values::computed::{
  FontFamily, FontFeatureSettings, FontStyle, FontVariationSettings, FontWeight, FontWidth,
  LetterSpacing, LineHeight, TextAlign, TextIndent, TextOverflow, WordBreak,
};
use stylo_traits::ToCss;

use crate::layout_engine::style::{CoreStyle, initial_values};

static TEXT_MAXLINE: LazyLock<Name> = LazyLock::new(|| Name::from("lynx-text-maxline"));
static TEXT_MAXLENGTH: LazyLock<Name> = LazyLock::new(|| Name::from("lynx-text-maxlength"));
static TAIL_COLOR_CONVERT: LazyLock<Name> = LazyLock::new(|| Name::from("lynx-tail-color-convert"));
static INLINE_TRUNCATION: LazyLock<Name> = LazyLock::new(|| Name::from("lynx-inline-truncation"));

fn paragraph_limit(style: &ComputedValues, name: &Name) -> Option<u32> {
  let value = style.custom_properties().non_inherited.get(name)?;
  let integer = match value.as_component() {
    Some(ComputedValueComponent::Integer(integer)) => *integer,
    _ => value.to_css_string().parse::<i32>().ok()?,
  };
  u32::try_from(integer).ok()
}

style_protocol! {
    pub trait TextContainerStyle: CoreStyle {
        defaults(style) {
            text_align -> TextAlign =
                *style.inherited_values().get_inherited_text().get_text_align(),
            text_wrap_mode -> text_wrap_mode::T =
                *style.inherited_values().get_inherited_text().get_text_wrap_mode(),
            white_space_collapse -> white_space_collapse::T =
                *style.inherited_values().get_inherited_text().get_white_space_collapse(),
            word_break -> WordBreak =
                *style.inherited_values().get_inherited_text().get_word_break(),
            text_indent -> TextIndent =
                style.inherited_values().get_inherited_text().slow_clone_text_indent(),
            text_overflow -> TextOverflow =
                style.inherited_values().get_text().slow_clone_text_overflow(),
        }
    }
}

style_protocol! {
    pub trait LynxTextStyle: TextContainerStyle {
        defaults(style) {
            text_maxline -> Option<NonZeroU32> =
                paragraph_limit(style.computed_values(), &TEXT_MAXLINE).and_then(NonZeroU32::new),
            text_maxlength -> Option<u32> =
                paragraph_limit(style.computed_values(), &TEXT_MAXLENGTH),
            tail_color_convert -> bool =
                paragraph_limit(style.computed_values(), &TAIL_COLOR_CONVERT)
                    .is_some_and(|value| value != 0),
            is_inline_truncation -> bool =
                paragraph_limit(style.computed_values(), &INLINE_TRUNCATION)
                    .is_some_and(|value| value != 0),
        }
    }
}

style_protocol! {
    pub trait TextRunStyle: Sized {
        defaults(style) {
            computed_text_values -> Option<&ComputedValues> = None,
            font_family -> FontFamily = style
                .computed_text_values()
                .map_or_else(
                    || initial_values().get_font().slow_clone_font_family(),
                    |values| values.get_font().slow_clone_font_family(),
                ),
            font_size -> f32 = style.computed_text_values().map_or(16.0, |values| {
                values.get_font().slow_clone_font_size().computed_size().px()
            }),
            font_weight -> FontWeight = style
                .computed_text_values()
                .map_or(FontWeight::NORMAL, |values| *values.get_font().get_font_weight()),
            font_style -> FontStyle = style
                .computed_text_values()
                .map_or(FontStyle::NORMAL, |values| *values.get_font().get_font_style()),
            font_width -> FontWidth = style
                .computed_text_values()
                .map_or(FontWidth::NORMAL, |values| *values.get_font().get_font_width()),
            letter_spacing -> LetterSpacing = style.computed_text_values().map_or_else(
                LetterSpacing::normal,
                |values| values.get_inherited_text().slow_clone_letter_spacing(),
            ),
            line_height -> LineHeight = style.computed_text_values().map_or_else(
                LineHeight::normal,
                |values| *values.get_font().get_line_height(),
            ),
            font_feature_settings -> FontFeatureSettings =
                style.computed_text_values().map_or_else(
                    FontFeatureSettings::normal,
                    |values| values.get_font().slow_clone_font_feature_settings(),
                ),
            font_variation_settings -> FontVariationSettings =
                style.computed_text_values().map_or_else(
                    FontVariationSettings::normal,
                    |values| values.get_font().slow_clone_font_variation_settings(),
                ),
        }
    }
}

pub type TextBrush = ();

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use stylo::Zero;
  use stylo::values::computed::Display;
  use stylo::values::computed::font::{GenericFontFamily, SingleFontFamily};

  use super::*;

  #[derive(Debug)]
  struct Defaults;

  impl CoreStyle for Defaults {
    fn display(&self) -> Display {
      Display::Flex
    }
  }
  impl TextContainerStyle for Defaults {}
  impl LynxTextStyle for Defaults {}

  impl TextRunStyle for Defaults {
    fn font_family(&self) -> FontFamily {
      FontFamily::generic(GenericFontFamily::SansSerif).clone()
    }
  }

  #[test]
  fn text_defaults_match_fork_initial_values() {
    let style = Defaults;

    assert_eq!(style.text_align(), TextAlign::Start);
    assert_eq!(style.text_wrap_mode(), text_wrap_mode::T::Wrap);
    assert_eq!(
      style.white_space_collapse(),
      white_space_collapse::T::Collapse
    );
    assert_eq!(style.word_break(), WordBreak::Normal);
    assert!(style.text_indent().length.is_zero());
    assert_eq!(style.text_maxline(), None);
    assert_eq!(style.text_maxlength(), None);
    assert!(!style.tail_color_convert());
    assert!(!style.is_inline_truncation());
    let block = crate::layout_engine::text::block::BlockStyle::from_container_style(&style, &style);
    assert_eq!(block.max_lines, None);
    assert_eq!(block.max_chars, None);
    assert_eq!(style.font_size(), 16.0);
    assert_eq!(style.font_weight(), FontWeight::NORMAL);
    assert_eq!(style.font_style(), FontStyle::NORMAL);
    assert_eq!(style.letter_spacing(), LetterSpacing::normal());
    assert_eq!(style.line_height(), LineHeight::normal());
    assert_eq!(style.font_feature_settings(), FontFeatureSettings::normal());
    assert_eq!(
      style.font_variation_settings(),
      FontVariationSettings::normal()
    );
  }

  #[test]
  fn reference_forwarding_preserves_run_values() {
    let style = Defaults;
    let view = &style;
    assert_eq!(TextRunStyle::font_size(&view), 16.0);
    assert!(matches!(
      TextRunStyle::font_family(&view).families.list.first(),
      Some(SingleFontFamily::Generic(GenericFontFamily::SansSerif))
    ));
    assert_eq!(
      TextContainerStyle::text_wrap_mode(&view),
      text_wrap_mode::T::Wrap
    );
    assert_eq!(TextContainerStyle::text_align(&view), TextAlign::Start);
    assert_eq!(TextContainerStyle::word_break(&view), WordBreak::Normal);
    assert!(TextContainerStyle::text_indent(&view).length.is_zero());
    assert_eq!(TextRunStyle::font_weight(&view), FontWeight::NORMAL);
    assert_eq!(TextRunStyle::font_style(&view), FontStyle::NORMAL);
    assert_eq!(TextRunStyle::letter_spacing(&view), LetterSpacing::normal());
    assert_eq!(TextRunStyle::line_height(&view), LineHeight::normal());
    assert_eq!(
      TextRunStyle::font_feature_settings(&view),
      FontFeatureSettings::normal()
    );
    assert_eq!(
      TextRunStyle::font_variation_settings(&view),
      FontVariationSettings::normal()
    );
  }
}

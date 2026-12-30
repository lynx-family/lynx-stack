// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What text layout asks of its host: how wide a string is in a font, how far
//! the font reaches above and below its baseline, and how high its "x" is.
//!
//! The engine holds no font data. The host has a text measurer (a canvas, in
//! a browser) and [`TextMeasurer`] is the whole of what the engine uses of it.
//! A [`FontDescription`] is a plain value with the state such a measurer
//! takes, and nothing about which font files answer it.
//!
//! [`TextMeasurer::advances`] takes one font and many strings because that is
//! the shape both sides want: a canvas sets its font once and then measures
//! string after string, and one crossing of the boundary between the engine
//! and the host serves all of them. The answers go into a slice of the
//! caller's, one place per string, so an answer cannot be missing.
//!
//! The direction is part of the description because the measurer needs it to
//! shape a string of neutral characters. `font-feature-settings` and
//! `font-variation-settings` are not in it: a canvas takes neither.

use core::fmt::Debug;
use core::hash::{Hash, Hasher};

use stylo::Atom;
use stylo::values::computed::FontStyle;
use stylo::values::computed::font::{FontFamily, SingleFontFamily};

use crate::layout_engine::text::paragraph::{Direction, RunStyle};

pub trait TextMeasurer: Debug {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]);

  fn metrics(&self, font: &FontDescription) -> FontMetrics;
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FontMetrics {
  pub ascent: f32,
  pub descent: f32,
  pub x_height: f32,
}

#[derive(Debug, Clone, Copy)]
pub enum FontSlant {
  Normal,
  Italic,
  Oblique { degrees: f32 },
}

#[derive(Debug, Clone)]
pub struct FontDescription {
  pub family: FontFamily,
  pub size: f32,
  pub weight: f32,
  pub slant: FontSlant,
  pub stretch: f32,
  pub letter_spacing: f32,
  pub direction: Direction,
}

impl FontDescription {
  #[must_use]
  pub fn of(style: &RunStyle, direction: Direction) -> Self {
    Self {
      family: style.font_family.clone(),
      size: style.font_size,
      weight: style.font_weight.value(),
      slant: if style.font_style == FontStyle::NORMAL {
        FontSlant::Normal
      } else if style.font_style == FontStyle::ITALIC {
        FontSlant::Italic
      } else {
        FontSlant::Oblique {
          degrees: style.font_style.oblique_degrees(),
        }
      },
      stretch: style.font_width.0.to_float(),
      letter_spacing: style.letter_spacing,
      direction,
    }
  }

  fn numbers(&self) -> [u32; 6] {
    let (slant, degrees) = match self.slant {
      FontSlant::Normal => (0, 0.0),
      FontSlant::Italic => (1, 0.0),
      FontSlant::Oblique { degrees } => (2, degrees),
    };
    [
      self.size.to_bits(),
      self.weight.to_bits(),
      self.stretch.to_bits(),
      self.letter_spacing.to_bits(),
      degrees.to_bits(),
      slant << 1 | u32::from(self.direction == Direction::Rtl),
    ]
  }
}

impl PartialEq for FontDescription {
  fn eq(&self, other: &Self) -> bool {
    self.numbers() == other.numbers() && self.family == other.family
  }
}

impl Eq for FontDescription {}

impl Hash for FontDescription {
  fn hash<H: Hasher>(&self, state: &mut H) {
    self.numbers().hash(state);
    self.family.hash(state);
  }
}

pub(crate) fn family_names(family: &FontFamily) -> impl Iterator<Item = &Atom> {
  family.families.iter().filter_map(|single| match single {
    SingleFontFamily::FamilyName(named) => Some(&named.name),
    SingleFontFamily::Generic(_) => None,
  })
}

pub(crate) fn names_any(family: &FontFamily, families: &[&str]) -> bool {
  family_names(family).any(|named| {
    let named: &str = named;
    families.iter().any(|name| named.eq_ignore_ascii_case(name))
  })
}

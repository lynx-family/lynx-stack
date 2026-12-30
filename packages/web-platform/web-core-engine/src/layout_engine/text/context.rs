// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What the paragraphs of one document share: the host's text measurer and
//! what it has answered.
//!
//! A context is made from a [`TextMeasurer`], so text cannot be laid out
//! without one. The engine asks for no font. When the host has loaded or
//! dropped one, it names the families
//! ([`fonts_changed`](TextContext::fonts_changed)), the answers for them are
//! forgotten, and each paragraph that names one of them drops the lines it
//! kept (`fonts_changed` of the two paragraph kinds).

use std::rc::Rc;

use icu_properties::props::{DefaultIgnorableCodePoint, GeneralCategory, WhiteSpace};
use icu_properties::{CodePointMapData, CodePointSetData};

use super::measured::{Measures, TextMeasurer};

#[derive(Debug)]
pub struct TextContext {
  measures: Rc<Measures>,
}

impl TextContext {
  #[must_use]
  pub fn new(measurer: Box<dyn TextMeasurer>) -> Self {
    Self {
      measures: Rc::new(Measures::new(measurer)),
    }
  }

  pub(super) const fn measures(&self) -> &Rc<Measures> {
    &self.measures
  }

  pub fn fonts_changed(&self, families: &[&str]) {
    self.measures.forget_fonts(families);
  }
}

pub(crate) fn needs_no_glyph(ch: char) -> bool {
  CodePointSetData::new::<WhiteSpace>().contains(ch)
    || CodePointSetData::new::<DefaultIgnorableCodePoint>().contains(ch)
    || CodePointMapData::<GeneralCategory>::new().get(ch) == GeneralCategory::Control
}

pub(crate) fn has_no_place(ch: char) -> bool {
  needs_no_glyph(ch)
    && ch != '\t'
    && CodePointMapData::<GeneralCategory>::new().get(ch) != GeneralCategory::SpaceSeparator
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `@font-face` faces a document's sheets declare, as data for its host.
//!
//! The engine matches no face and loads no file: the host's text measurer
//! answers for a font family, whatever it is made of. A mounted sheet's rules
//! are therefore reported and otherwise unused. The host makes the faces
//! known to whatever it measures and paints with, and names their families in
//! `Document::fonts_changed` when one of them is ready, has failed or is gone.
//!
//! A face is reported once, in document order, by the first
//! `Document::take_font_face_changes` after its sheet was mounted, and its
//! number is reported again when the sheet is removed or replaced. A face
//! whose sheet came and went between two calls is in neither list. Nothing
//! is laid out again for either: until the host names the family, what it
//! answered for the family holds.
//!
//! Each descriptor is the text stylo serializes for it, the form the
//! `FontFace` constructor of the CSS Font Loading API reads; one the rule
//! leaves out is absent, and the constructor's default is the descriptor's
//! initial value. The family and a `local()` name are names, not CSS text.

use stylo::font_face::{FontFaceRule, Source, SourceList, UrlSource};
use stylo::servo_arc::Arc;
use stylo::shared_lock::Locked;
use stylo_traits::ToCss;

use crate::tree::document::Document;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FontFaceId(u32);

impl FontFaceId {
  #[must_use]
  pub const fn number(self) -> u32 {
    self.0
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeclaredFontFace {
  pub id: FontFaceId,
  pub family: String,
  pub sources: Vec<FontFaceSource>,
  pub weight: Option<String>,
  pub style: Option<String>,
  pub stretch: Option<String>,
  pub unicode_range: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FontFaceSource {
  Url {
    url: String,
    format: Option<String>,
    tech: Option<String>,
  },
  Local(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FontFaceChanges {
  pub declared: Vec<DeclaredFontFace>,
  pub removed: Vec<FontFaceId>,
}

pub(crate) type DeclaredRule = Arc<Locked<FontFaceRule>>;

#[derive(Debug, Default)]
pub(crate) struct FontFaces {
  pub(crate) dirty: bool,
  known: Vec<(DeclaredRule, Option<FontFaceId>)>,
  removed: Vec<FontFaceId>,
  next: u32,
}

impl FontFaces {
  pub(crate) fn forget(&mut self, rule: &DeclaredRule) {
    let gone = self
      .known
      .extract_if(.., |(known, _)| Arc::ptr_eq(known, rule));
    self.removed.extend(gone.filter_map(|(_, id)| id));
  }

  pub(crate) fn declare(
    &mut self,
    rule: &DeclaredRule,
    read: &FontFaceRule,
  ) -> Option<DeclaredFontFace> {
    if self.known.iter().any(|(known, _)| Arc::ptr_eq(known, rule)) {
      return None;
    }
    let face = declaration(FontFaceId(self.next), read);
    if face.is_some() {
      self.next += 1;
    }
    self
      .known
      .push((rule.clone(), face.as_ref().map(|face| face.id)));
    face
  }

  pub(crate) fn take_removed(&mut self) -> Vec<FontFaceId> {
    std::mem::take(&mut self.removed)
  }
}

fn declaration(id: FontFaceId, rule: &FontFaceRule) -> Option<DeclaredFontFace> {
  let descriptors = &rule.descriptors;
  let family = descriptors.font_family.as_ref()?;
  let sources = sources_of(descriptors.src.as_ref()?);
  if sources.is_empty() {
    return None;
  }
  Some(DeclaredFontFace {
    id,
    family: family.name.to_string(),
    sources,
    weight: css_text(descriptors.font_weight.as_ref()),
    style: css_text(descriptors.font_style.as_ref()),
    stretch: css_text(descriptors.font_width.as_ref()),
    unicode_range: descriptors.unicode_range.as_ref().map(|ranges| {
      let ranges: Vec<String> = ranges.iter().map(ToCss::to_css_string).collect();
      ranges.join(", ")
    }),
  })
}

fn css_text(value: Option<&impl ToCss>) -> Option<String> {
  value.map(ToCss::to_css_string)
}

fn sources_of(list: &SourceList) -> Vec<FontFaceSource> {
  list
    .0
    .iter()
    .filter_map(|source| match source {
      Source::Url(source) => url_source(source),
      Source::Local(name) => Some(FontFaceSource::Local(name.name.to_string())),
    })
    .collect()
}

fn url_source(source: &UrlSource) -> Option<FontFaceSource> {
  let url = source.url.as_str();
  (!url.is_empty()).then(|| FontFaceSource::Url {
    url: url.to_owned(),
    format: css_text(source.format_hint.as_ref()),
    tech: (!source.tech_flags.is_empty()).then(|| source.tech_flags.to_css_string()),
  })
}

impl Document {
  pub fn take_font_face_changes(&mut self) -> FontFaceChanges {
    self.style_engine_mut().take_font_face_changes()
  }
}

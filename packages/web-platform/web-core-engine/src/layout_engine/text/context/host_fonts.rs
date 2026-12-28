// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a host names whose fonts are only the ones it registers.
//!
//! The metrics of a line come from the first available font of its style, and
//! for a style that names no known family parley has none and takes a made-up
//! one (ascent 0.8, descent 0.2), which moves the baseline. Such a host names
//! one of its families as the last family of every style (`set_last_family`).
//!
//! `register_covering_fallback_fonts` adds script fallbacks that count as
//! covering at every weight, and for emoji, so that what they have is never
//! asked for.
//!
//! `register_last_resort_font` gives a font for what no other font has, so
//! that a missing font shows. It is no answer: a miss asks and waits as without
//! it. It stays last in the list fontique consults last for every segment, the
//! language-less Han one. parley gives a cluster to the font with the most of
//! its characters, so this one is registered without the combining marks, or it
//! would take an `e` from its font for a mark that font lacks.
//!
//! The shaping path reads all of it through [`HostFonts`] and [`LastFamily`].

use std::borrow::Cow;
use std::sync::Arc;

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use parley::fontique::{
  Blob, CharmapIndex, Collection, FamilyId, FontInfoOverride, UnicodeRangeSet,
};
use parley::{FontFamily, FontFamilyName};

use super::{FONTIQUE_EVERY_SEGMENT_SCRIPT, TextContext, is_edge_family};
use crate::layout_engine::text::FontBlob;

const LAST_RESORT_FAMILY: &str = "web-core-engine last resort";

fn every_character_but_marks() -> UnicodeRangeSet {
  let marks =
    CodePointMapData::<GeneralCategory>::new().iter_ranges_for_group(GeneralCategoryGroup::Mark);
  let mut ranges = Vec::new();
  let mut next = 0;
  for mark in marks {
    if next < *mark.start() {
      ranges.push(next..=*mark.start() - 1);
    }
    next = *mark.end() + 1;
  }
  ranges.push(next..=u32::from(char::MAX));
  UnicodeRangeSet::new(ranges)
}

#[derive(Clone, Default)]
pub(in crate::layout_engine::text) struct LastFamily(Option<Arc<str>>);

impl LastFamily {
  pub(in crate::layout_engine::text) fn added_to<'a>(
    &'a self,
    own: FontFamily<'a>,
  ) -> FontFamily<'a> {
    let Some(name) = self.0.as_deref().filter(|_| !is_edge_family(&own)) else {
      return own;
    };
    let mut names = match own {
      FontFamily::Single(single) => vec![single],
      FontFamily::List(several) => several.into_owned(),
      source @ FontFamily::Source(_) => return source,
    };
    names.push(FontFamilyName::Named(Cow::Borrowed(name)));
    FontFamily::List(Cow::Owned(names))
  }
}

#[derive(Default)]
pub(super) struct HostFonts {
  covering: Vec<(Blob<u8>, Vec<CharmapIndex>)>,
  last_family: LastFamily,
  last_resort: Option<FamilyId>,
}

impl HostFonts {
  pub(super) fn covering(&self) -> &[(Blob<u8>, Vec<CharmapIndex>)] {
    &self.covering
  }

  pub(super) fn last_family(&self) -> LastFamily {
    self.last_family.clone()
  }

  pub(super) fn is_last_resort(family: &str) -> bool {
    family == LAST_RESORT_FAMILY
  }

  pub(super) fn file_last_resort(&self, collection: &mut Collection) {
    let Some(last) = self.last_resort else {
      return;
    };
    let mut families: Vec<FamilyId> = collection
      .fallback_families(FONTIQUE_EVERY_SEGMENT_SCRIPT)
      .filter(|family| *family != last)
      .collect();
    families.push(last);
    collection.set_fallbacks(FONTIQUE_EVERY_SEGMENT_SCRIPT, families.into_iter());
  }
}

impl TextContext {
  pub fn register_fonts_as(&mut self, data: FontBlob, family: &str) -> usize {
    let count: usize = self
      .font
      .collection
      .register_fonts(
        data.into_inner(),
        Some(FontInfoOverride {
          family_name: Some(family),
          ..FontInfoOverride::default()
        }),
      )
      .into_iter()
      .map(|(_, fonts)| fonts.len())
      .sum();
    if count != 0 {
      self.generation = self.generation.wrapping_add(1);
    }
    count
  }

  pub fn set_last_family(&mut self, family: &str) -> bool {
    if self.font.collection.family_id(family).is_none() {
      return false;
    }
    self.host_fonts.last_family = LastFamily(Some(Arc::from(family)));
    self.generation = self.generation.wrapping_add(1);
    true
  }

  pub fn register_covering_fallback_fonts(&mut self, data: FontBlob) -> usize {
    let blob = data.into_inner();
    let charmaps = self.add_fallback_fonts(blob.clone());
    let count = charmaps.len();
    if count != 0 {
      self.host_fonts.covering.push((blob, charmaps));
    }
    count
  }

  pub fn register_last_resort_font(&mut self, data: FontBlob) -> usize {
    let every = every_character_but_marks();
    let registered = self.font.collection.register_fonts(
      data.into_inner(),
      Some(FontInfoOverride {
        family_name: Some(LAST_RESORT_FAMILY),
        unicode_range: Some(&every),
        ..FontInfoOverride::default()
      }),
    );
    let Some((family, fonts)) = registered.first() else {
      return 0;
    };
    self.host_fonts.last_resort = Some(*family);
    self.host_fonts.file_last_resort(&mut self.font.collection);
    self.generation = self.generation.wrapping_add(1);
    fonts.len()
  }
}

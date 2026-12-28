// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Reusable Parley font and layout contexts.
//!
//! A character that no family of its run covers is set in a fallback family,
//! found one of two ways. Natively the platform is asked for the script's
//! list, once per (script, language) for the process. A host without
//! platform fonts, such as a browser page that reads system fonts through
//! the Local Font Access API, may instead answer the misses itself: the
//! context then raises one request per (script, bold) the first time a
//! shaping misses a character of that script, and records a wait for every
//! shaping that missed one while the request is unanswered. The shaping goes
//! ahead with the fonts registered (the first frame
//! does not wait for a pending font), and the host relayouts only the text
//! that waited when the answer arrives. A request answered once, with fonts
//! or with none, is never raised again, so a host that cannot provide a
//! script answers it empty. Bold is a weight of 600 or more, the weights a
//! bold face serves.
//!
//! An answer's fonts join every script's fallback list, so a character is a
//! miss only when neither the run's own families nor the fonts already
//! answered for its weight class, nor those of
//! `register_covering_fallback_fonts`, have its glyph: once a face is answered
//! for Han, regular kana it also covers asks nothing, while bold text, which a
//! bold face would serve, still asks once. The scripts a miss wants follow the
//! platform path's `Script_Extensions` rule, without fontique's language-less
//! Han key, which would only ask a host for Han fonts on behalf of a `★`.
//!
//! Such a host is asked for emoji apart from scripts. parley sets an emoji
//! cluster in its run's families and then the `emoji` generic family, which
//! it consults for no other cluster, so an emoji answer joins that family and
//! no script's list, and a color emoji font never sets other text. Emoji are
//! asked per character, whatever the weight, and all wait under one key that
//! every emoji answer wakes, empty or not. The answer's characters are final,
//! and every other character still pending returns to unasked, so the
//! relayout asks again only for what the answer left uncovered. `covered` holds
//! what was found covered.
//!
//! `host_fonts` holds what a host names whose fonts are only the ones it
//! registers.

mod host_fonts;

use core::fmt;
use core::ops::Range;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use icu_properties::props::{
  BinaryProperty, DefaultIgnorableCodePoint, Emoji as EmojiProperty, EmojiModifier,
  EmojiModifierBase, EmojiPresentation, ExtendedPictographic, GeneralCategory, RegionalIndicator,
  Script as UnicodeScript, WhiteSpace,
};
use icu_properties::script::ScriptWithExtensions;
use icu_properties::{CodePointMapData, CodePointSetData, PropertyNamesShort};
use icu_segmenter::GraphemeClusterSegmenter;
use parley::fontique::{
  Attributes, Blob, Charmap, CharmapIndex, Collection, CollectionOptions, FallbackKey, FamilyId,
  FontInfo, FontInfoOverride, GenericFamily, Language, QueryFamily, QueryFont, QueryStatus, Script,
  ScriptExt, SourceCache,
};
use parley::{FontContext, FontFamily, FontFamilyName, Layout, LayoutContext};
use parley_emoji::{EmojiDFA, EmojiSegmentationCategory};

use self::host_fonts::HostFonts;
pub(super) use self::host_fonts::LastFamily;
use super::FontBlob;
use super::covered::Covered;
use super::faces::{DeclaredFaces, FontFaceDescriptor, FontFaceId, FontRequest};
use super::inline::edge_font;
use crate::layout_engine::style::TextBrush;

fn system_font_template() -> &'static FontContext {
  static TEMPLATE: OnceLock<FontContext> = OnceLock::new();

  TEMPLATE.get_or_init(|| {
    let mut template = FontContext::new();
    register_edge_font(&mut template.collection);
    template
  })
}

fn register_edge_font(collection: &mut Collection) {
  collection.register_fonts(
    edge_font::blob(),
    Some(FontInfoOverride {
      family_name: Some(edge_font::FAMILY),
      ..FontInfoOverride::default()
    }),
  );
}

const FONTIQUE_EVERY_SEGMENT_SCRIPT: Script = Script::from_bytes(*b"Hani");

type PlatformKey = (Script, Option<Language>);

fn platform_fallbacks() -> &'static Mutex<HashMap<PlatformKey, Arc<[FamilyId]>>> {
  static FALLBACKS: OnceLock<Mutex<HashMap<PlatformKey, Arc<[FamilyId]>>>> = OnceLock::new();

  FALLBACKS.get_or_init(Mutex::default)
}

fn platform_key(script: Script, locale: &Language) -> PlatformKey {
  (script, FallbackKey::new(script, Some(locale)).locale())
}

fn platform_fallback(script: Script, locale: &Language) -> Arc<[FamilyId]> {
  let key = platform_key(script, locale);
  let known = platform_fallbacks()
    .lock()
    .unwrap_or_else(PoisonError::into_inner)
    .get(&key)
    .cloned();
  if let Some(families) = known {
    return families;
  }
  let families: Arc<[FamilyId]> = system_font_template()
    .clone()
    .collection
    .fallback_families(FallbackKey::new(script, key.1.as_ref()))
    .collect();
  platform_fallbacks()
    .lock()
    .unwrap_or_else(PoisonError::into_inner)
    .entry(key)
    .or_insert(families)
    .clone()
}

fn fontique_script(unicode: UnicodeScript) -> Option<Script> {
  if matches!(
    unicode,
    UnicodeScript::Common | UnicodeScript::Inherited | UnicodeScript::Unknown
  ) {
    return None;
  }
  let code = PropertyNamesShort::<UnicodeScript>::new().get(unicode)?;
  let bytes = <[u8; 4]>::try_from(code.as_bytes()).ok()?;
  Some(Script::from_bytes(bytes))
}

fn scripts_in(text: &str) -> Vec<Script> {
  let map = CodePointMapData::<UnicodeScript>::new();
  let mut scripts = Vec::new();
  for script in text.chars().filter_map(|ch| fontique_script(map.get(ch))) {
    if !scripts.contains(&script) {
      scripts.push(script);
    }
  }
  scripts
}

fn scripts_of(ch: char, span_scripts: &[Script], scripts: &mut Vec<Script>) {
  let push = |script: Script, scripts: &mut Vec<Script>| {
    if !scripts.contains(&script) {
      scripts.push(script);
    }
  };
  if let Some(script) = fontique_script(CodePointMapData::<UnicodeScript>::new().get(ch)) {
    push(script, scripts);
    return;
  }
  for unicode in ScriptWithExtensions::new()
    .get_script_extensions_val(ch)
    .iter()
  {
    if let Some(script) = fontique_script(unicode)
      && span_scripts.contains(&script)
    {
      push(script, scripts);
    }
  }
}

pub(super) fn each_family_name(family: &FontFamily<'_>, mut each: impl FnMut(&FontFamilyName<'_>)) {
  match family {
    FontFamily::Source(source) => {
      for name in FontFamilyName::parse_css_list(source).map_while(Result::ok) {
        each(&name);
      }
    }
    FontFamily::Single(name) => each(name),
    FontFamily::List(names) => names.iter().for_each(each),
  }
}

pub(super) fn resolve_family(
  collection: &mut Collection,
  name: &FontFamilyName<'_>,
  families: &mut Vec<FamilyId>,
) {
  match name {
    FontFamilyName::Named(name) => families.extend(collection.family_id(name)),
    FontFamilyName::Generic(generic) => {
      families.extend(collection.generic_families(*generic));
    }
  }
}

fn resolve_families(
  collection: &mut Collection,
  family: &FontFamily<'_>,
  families: &mut Vec<FamilyId>,
) {
  each_family_name(family, |name| resolve_family(collection, name, families));
}

pub(super) fn query_fonts(
  font: &mut FontContext,
  families: &[FamilyId],
  attributes: Attributes,
  fonts: &mut Vec<QueryFont>,
) {
  fonts.clear();
  let mut query = font.collection.query(&mut font.source_cache);
  query.set_families(families.iter().copied().map(QueryFamily::Id));
  query.set_attributes(attributes);
  query.matches_with(|found| {
    fonts.push(found.clone());
    QueryStatus::Continue
  });
}

pub(super) fn has_glyph(charmap: &Charmap<'_>, ch: char) -> bool {
  charmap.map(ch).is_some_and(|glyph| glyph != 0)
}

fn is_edge_family(family: &FontFamily<'_>) -> bool {
  matches!(family, FontFamily::Single(FontFamilyName::Named(name)) if name == edge_font::FAMILY)
}

pub(super) fn needs_no_glyph(ch: char) -> bool {
  CodePointSetData::new::<WhiteSpace>().contains(ch)
    || CodePointSetData::new::<DefaultIgnorableCodePoint>().contains(ch)
    || CodePointSetData::new::<EmojiPresentation>().contains(ch)
    || CodePointMapData::<GeneralCategory>::new().get(ch) == GeneralCategory::Control
}

fn has<P: BinaryProperty>(ch: char) -> bool {
  CodePointSetData::new::<P>().contains(ch)
}

fn is_emoji_or_pictograph(ch: char) -> bool {
  has::<EmojiProperty>(ch) || has::<ExtendedPictographic>(ch)
}

fn may_present_emoji(ch: char) -> bool {
  !ch.is_ascii() && (is_emoji_or_pictograph(ch) || ch == '\u{FE0F}' || ch == '\u{20E3}')
}

fn contributes_to_shaping(ch: char) -> bool {
  match CodePointMapData::<GeneralCategory>::new().get(ch) {
    GeneralCategory::Control
    | GeneralCategory::LineSeparator
    | GeneralCategory::ParagraphSeparator => false,
    GeneralCategory::Format => {
      CodePointMapData::<UnicodeScript>::new().get(ch) == UnicodeScript::Inherited
    }
    _ => true,
  }
}

fn each_emoji_cluster(span: &str, mut each: impl FnMut(&[char])) {
  let mut chars: Vec<(char, bool)> = Vec::new();
  let mut counted: Vec<char> = Vec::new();
  let mut start = 0;
  for end in GraphemeClusterSegmenter::new().segment_str(span).skip(1) {
    let Some(grapheme) = span.get(start..end) else {
      break;
    };
    start = end;
    let mut emoji = false;
    let mut leading_presentation = false;
    let mut sequence = EmojiDFA::new();
    chars.clear();
    for (index, ch) in grapheme.chars().enumerate() {
      emoji |= is_emoji_or_pictograph(ch);
      let mut selector = false;
      if emoji {
        let presentation = has::<EmojiPresentation>(ch);
        if index == 0 {
          leading_presentation = presentation;
        }
        let category = EmojiSegmentationCategory::from_codepoint(
          u32::from(ch),
          has::<EmojiProperty>(ch),
          presentation,
          has::<EmojiModifier>(ch),
          has::<EmojiModifierBase>(ch),
          has::<RegionalIndicator>(ch),
        );
        selector = category.is_presentation_selector();
        sequence.step_record(category);
      }
      chars.push((ch, selector));
    }
    if emoji && sequence.presentation_style(leading_presentation).is_emoji() {
      counted.clear();
      counted.extend(
        chars
          .iter()
          .filter(|&&(ch, selector)| !selector && contributes_to_shaping(ch))
          .map(|&(ch, _)| ch),
      );
      each(&counted);
    }
  }
}

const SCRATCH_KEEP_BYTES: usize = 16 * 1024;

const BOLD_WEIGHT: f32 = 600.0;

pub struct TextContext {
  font: FontContext,
  layout: LayoutContext<TextBrush>,
  scratch: Layout<TextBrush>,
  locale: Option<Language>,
  fallback_families: Vec<FamilyId>,
  system_fonts: bool,
  fallback_on_miss: bool,
  answered_scripts: Vec<Script>,
  requests_fallbacks: bool,
  fallback_asks: Vec<(FontRequest, bool)>,
  answered_fonts: [Vec<(Blob<u8>, Vec<CharmapIndex>)>; 2],
  host_fonts: HostFonts,
  fallback_requests: Vec<(Script, bool)>,
  emoji_asks: HashMap<char, bool>,
  emoji_requests: String,
  emoji_fonts: Vec<(Blob<u8>, Vec<CharmapIndex>)>,
  generation: u64,
  covered: Covered,
  faces: DeclaredFaces,
  font_requests: Vec<FontRequest>,
  font_waits: Vec<FontRequest>,
  #[cfg(test)]
  shape_count: usize,
}

impl TextContext {
  #[must_use]
  pub fn new() -> Self {
    if cfg!(miri) {
      return Self::without_system_fonts();
    }
    Self {
      font: system_font_template().clone(),
      layout: LayoutContext::new(),
      scratch: Layout::default(),
      locale: None,
      fallback_families: Vec::new(),
      system_fonts: true,
      fallback_on_miss: false,
      answered_scripts: Vec::new(),
      requests_fallbacks: false,
      fallback_asks: Vec::new(),
      answered_fonts: [Vec::new(), Vec::new()],
      host_fonts: HostFonts::default(),
      fallback_requests: Vec::new(),
      emoji_asks: HashMap::new(),
      emoji_requests: String::new(),
      emoji_fonts: Vec::new(),
      generation: 1,
      covered: Covered::default(),
      faces: DeclaredFaces::default(),
      font_requests: Vec::new(),
      font_waits: Vec::new(),
      #[cfg(test)]
      shape_count: 0,
    }
  }

  #[must_use]
  pub fn without_system_fonts() -> Self {
    let mut collection = Collection::new(CollectionOptions {
      shared: false,
      system_fonts: false,
    });
    register_edge_font(&mut collection);
    Self {
      font: FontContext {
        collection,
        source_cache: SourceCache::default(),
      },
      layout: LayoutContext::new(),
      scratch: Layout::default(),
      locale: None,
      fallback_families: Vec::new(),
      system_fonts: false,
      fallback_on_miss: false,
      answered_scripts: Vec::new(),
      requests_fallbacks: false,
      fallback_asks: Vec::new(),
      answered_fonts: [Vec::new(), Vec::new()],
      host_fonts: HostFonts::default(),
      fallback_requests: Vec::new(),
      emoji_asks: HashMap::new(),
      emoji_requests: String::new(),
      emoji_fonts: Vec::new(),
      generation: 1,
      covered: Covered::default(),
      faces: DeclaredFaces::default(),
      font_requests: Vec::new(),
      font_waits: Vec::new(),
      #[cfg(test)]
      shape_count: 0,
    }
  }

  #[must_use]
  pub const fn generation(&self) -> u64 {
    self.generation
  }

  pub fn register_fonts(&mut self, data: FontBlob) -> usize {
    let count: usize = self
      .font
      .collection
      .register_fonts(data.into_inner(), None)
      .into_iter()
      .map(|(_, fonts)| fonts.len())
      .sum();
    if count != 0 {
      self.generation = self.generation.wrapping_add(1);
    }
    count
  }

  pub fn declare_font_face(&mut self, face: FontFaceDescriptor) -> FontFaceId {
    self.faces.declare(face)
  }

  pub fn register_font_face(&mut self, face: FontFaceId, data: FontBlob) -> usize {
    let count = self.faces.register(&mut self.font, face, data.into_inner());
    if count != 0 {
      self.generation = self.generation.wrapping_add(1);
    }
    count
  }

  pub fn fail_font_face(&mut self, face: FontFaceId) {
    self.faces.fail(face);
  }

  pub fn take_font_requests(&mut self) -> Vec<FontRequest> {
    std::mem::take(&mut self.font_requests)
  }

  pub fn take_fallback_requests(&mut self) -> Vec<(Script, bool)> {
    std::mem::take(&mut self.fallback_requests)
  }

  pub fn take_emoji_requests(&mut self) -> String {
    std::mem::take(&mut self.emoji_requests)
  }

  pub fn take_font_waits(&mut self) -> Vec<FontRequest> {
    std::mem::take(&mut self.font_waits)
  }

  pub fn set_default_font_family(&mut self, family: &str) -> bool {
    let Some(family) = self.font.collection.family_id(family) else {
      return false;
    };
    for generic in [
      GenericFamily::SystemUi,
      GenericFamily::SansSerif,
      GenericFamily::Serif,
    ] {
      self
        .font
        .collection
        .set_generic_families(generic, std::iter::once(family));
    }
    self.generation = self.generation.wrapping_add(1);
    true
  }

  pub(super) fn last_family(&self) -> LastFamily {
    self.host_fonts.last_family()
  }

  fn add_fallback_fonts(&mut self, blob: Blob<u8>) -> Vec<CharmapIndex> {
    let registered = self.font.collection.register_fonts(blob, None);
    let families: Vec<FamilyId> = registered.iter().map(|(family, _)| *family).collect();
    for &(script, _) in Script::all_samples() {
      self
        .font
        .collection
        .append_fallbacks(script, families.iter().copied());
    }
    if let Some(locale) = self.locale {
      self.append_locale_fallbacks(&families, &locale);
    }
    self.fallback_families.extend(families);
    self.host_fonts.file_last_resort(&mut self.font.collection);
    let charmaps: Vec<CharmapIndex> = registered
      .iter()
      .flat_map(|(_, fonts)| fonts.iter().map(FontInfo::charmap_index))
      .collect();
    if !charmaps.is_empty() {
      self.generation = self.generation.wrapping_add(1);
    }
    charmaps
  }

  fn append_locale_fallbacks(&mut self, families: &[FamilyId], locale: &Language) {
    for &(script, _) in Script::all_samples() {
      let key = FallbackKey::new(script, Some(locale));
      if !key.is_default() {
        self
          .font
          .collection
          .append_fallbacks(key, families.iter().copied());
      }
    }
  }

  pub fn set_locale(&mut self, tag: &str) -> bool {
    let Ok(locale) = Language::parse(tag) else {
      return false;
    };
    self.locale = Some(locale);
    let fallback_families = std::mem::take(&mut self.fallback_families);
    self.append_locale_fallbacks(&fallback_families, &locale);
    self.fallback_families = fallback_families;
    self.answered_scripts.clear();
    self.file_fallbacks_empty();
    self.generation = self.generation.wrapping_add(1);
    true
  }

  pub fn request_fallbacks(&mut self) {
    self.requests_fallbacks = true;
    self.answered_scripts.clear();
    self.file_fallbacks_empty();
    self.generation = self.generation.wrapping_add(1);
  }

  pub fn answer_emoji(
    &mut self,
    characters: &str,
    fonts: impl IntoIterator<Item = FontBlob>,
  ) -> usize {
    let mut open = false;
    for ch in characters.chars() {
      open |= self.emoji_asks.insert(ch, true) != Some(true);
    }
    self.emoji_asks.retain(|_, answered| *answered);
    self.emoji_requests.clear();
    if !open {
      return 0;
    }
    let mut count = 0;
    for font in fonts {
      let blob = font.into_inner();
      let registered = self.font.collection.register_fonts(blob.clone(), None);
      self.font.collection.append_generic_families(
        GenericFamily::Emoji,
        registered.iter().map(|(family, _)| *family),
      );
      let charmaps: Vec<CharmapIndex> = registered
        .iter()
        .flat_map(|(_, fonts)| fonts.iter().map(FontInfo::charmap_index))
        .collect();
      if !charmaps.is_empty() {
        count += charmaps.len();
        self.emoji_fonts.push((blob, charmaps));
        self.generation = self.generation.wrapping_add(1);
      }
    }
    count
  }

  pub fn answer_fallback(
    &mut self,
    scripts: &[Script],
    bold: bool,
    fonts: impl IntoIterator<Item = FontBlob>,
  ) -> usize {
    let mut open = false;
    for &script in scripts {
      let request = FontRequest::Fallback { script, bold };
      match self
        .fallback_asks
        .iter_mut()
        .find(|(asked, _)| *asked == request)
      {
        Some((_, true)) => {}
        Some((_, answered)) => {
          *answered = true;
          open = true;
        }
        None => {
          self.fallback_asks.push((request, true));
          open = true;
        }
      }
    }
    if !open {
      return 0;
    }
    let mut count = 0;
    for font in fonts {
      let blob = font.into_inner();
      let charmaps = self.add_fallback_fonts(blob.clone());
      count += charmaps.len();
      if !charmaps.is_empty() {
        self.answered_fonts[usize::from(bold)].push((blob, charmaps));
      }
    }
    count
  }

  fn file_fallbacks_empty(&mut self) {
    let empty = self.fallback_families.is_empty() && (self.system_fonts || self.requests_fallbacks);
    self.fallback_on_miss = empty && !self.requests_fallbacks;
    if !empty {
      return;
    }
    for &(script, _) in Script::all_samples() {
      if let Some(locale) = self.locale {
        let key = FallbackKey::new(script, Some(&locale));
        if key.locale().is_some() {
          self.font.collection.set_fallbacks(key, core::iter::empty());
        }
      }
      self
        .font
        .collection
        .set_fallbacks(script, core::iter::empty());
    }
    self.host_fonts.file_last_resort(&mut self.font.collection);
  }

  fn ask_fallback(&mut self, script: Script, bold: bool) {
    let request = FontRequest::Fallback { script, bold };
    match self
      .fallback_asks
      .iter()
      .find_map(|&(asked, answered)| (asked == request).then_some(answered))
    {
      Some(true) => return,
      Some(false) => {}
      None => {
        self.fallback_asks.push((request, false));
        self.fallback_requests.push((script, bold));
      }
    }
    if !self.font_waits.contains(&request) {
      self.font_waits.push(request);
    }
  }

  fn want_emoji(&mut self, span: &str, charmaps: &[Charmap<'_>]) {
    let mut missed = String::new();
    let answered: Vec<Charmap<'_>> = self
      .emoji_fonts
      .iter()
      .chain(self.host_fonts.covering())
      .flat_map(|(blob, indexes)| {
        indexes
          .iter()
          .filter_map(|index| index.charmap(blob.as_ref()))
      })
      .collect();
    each_emoji_cluster(span, |counted| {
      let covered = charmaps
        .iter()
        .chain(&answered)
        .any(|charmap| counted.iter().all(|&ch| has_glyph(charmap, ch)));
      if !covered {
        for &ch in counted {
          if !missed.contains(ch) {
            missed.push(ch);
          }
        }
      }
    });
    drop(answered);
    let mut waits = false;
    for ch in missed.chars() {
      match self.emoji_asks.get(&ch) {
        Some(true) => {}
        Some(false) => waits = true,
        None => {
          self.emoji_asks.insert(ch, false);
          self.emoji_requests.push(ch);
          waits = true;
        }
      }
    }
    if waits && !self.font_waits.contains(&FontRequest::Emoji) {
      self.font_waits.push(FontRequest::Emoji);
    }
  }

  pub(in crate::layout_engine::text) fn cover<'span, 'family: 'span>(
    &mut self,
    text: &str,
    spans: impl IntoIterator<Item = (Range<usize>, &'span FontFamily<'family>, Attributes)>,
  ) {
    let declared = !self.faces.is_empty();
    let misses = self.fallback_on_miss || self.requests_fallbacks;
    if !misses && !declared {
      return;
    }
    let mut wanted: Vec<Script> = Vec::new();
    let mut span_wanted: Vec<Script> = Vec::new();
    let mut families: Vec<FamilyId> = Vec::new();
    let mut fonts: Vec<QueryFont> = Vec::new();
    for (bytes, family, attributes) in spans {
      let Some(span) = text.get(bytes) else {
        continue;
      };
      if is_edge_family(family) {
        continue;
      }
      let covered = self
        .covered
        .holds(self.generation, family, attributes, span);
      let glyphless = !covered && span.chars().all(needs_no_glyph);
      let emoji = !covered && self.requests_fallbacks && span.chars().any(may_present_emoji);
      if glyphless && !emoji {
        continue;
      }
      if declared && !glyphless {
        self.faces.want(
          &mut self.font,
          span,
          family,
          attributes,
          &mut self.font_requests,
          &mut self.font_waits,
        );
      }
      if !misses || covered {
        continue;
      }
      families.clear();
      resolve_families(&mut self.font.collection, family, &mut families);
      query_fonts(&mut self.font, &families, attributes, &mut fonts);
      let charmaps: Vec<_> = fonts.iter().filter_map(QueryFont::charmap).collect();
      if emoji {
        self.want_emoji(span, &charmaps);
      }
      if glyphless {
        continue;
      }
      let bold = attributes.weight.value() >= BOLD_WEIGHT;
      let answered: Vec<Charmap<'_>> = if self.requests_fallbacks {
        self.answered_fonts[usize::from(bold)]
          .iter()
          .chain(self.host_fonts.covering())
          .flat_map(|(blob, indexes)| {
            indexes
              .iter()
              .filter_map(|index| index.charmap(blob.as_ref()))
          })
          .collect()
      } else {
        Vec::new()
      };
      let mut span_scripts = None;
      let scripts = if self.requests_fallbacks {
        span_wanted.clear();
        &mut span_wanted
      } else {
        &mut wanted
      };
      let list = self.covered.list(family, attributes);
      for ch in span.chars() {
        if needs_no_glyph(ch)
          || charmaps
            .iter()
            .chain(&answered)
            .any(|charmap| has_glyph(charmap, ch))
        {
          if !may_present_emoji(ch) {
            self.covered.note(list, ch);
          }
          continue;
        }
        let span_scripts = span_scripts.get_or_insert_with(|| scripts_in(span));
        scripts_of(ch, span_scripts, scripts);
        if !self.requests_fallbacks && !scripts.contains(&FONTIQUE_EVERY_SEGMENT_SCRIPT) {
          scripts.push(FONTIQUE_EVERY_SEGMENT_SCRIPT);
        }
      }
      if self.requests_fallbacks {
        for &script in &span_wanted {
          self.ask_fallback(script, bold);
        }
      }
    }
    self.fill_platform_fallbacks(wanted);
  }

  fn fill_platform_fallbacks(&mut self, wanted: Vec<Script>) {
    let Some(locale) = self.locale else {
      return;
    };
    for script in wanted {
      if self.answered_scripts.contains(&script) {
        continue;
      }
      let answer = platform_fallback(script, &locale);
      let key = FallbackKey::new(script, Some(&locale));
      if key.locale().is_some() {
        self
          .font
          .collection
          .set_fallbacks(key, answer.iter().copied());
      }
      self
        .font
        .collection
        .set_fallbacks(script, answer.iter().copied());
      self.answered_scripts.push(script);
    }
    self.host_fonts.file_last_resort(&mut self.font.collection);
  }

  #[must_use]
  pub fn locale(&self) -> Option<Language> {
    self.locale
  }

  pub(super) fn last_resort_family(&mut self) -> Option<String> {
    let collection = &mut self.font.collection;
    if collection
      .generic_families(GenericFamily::SansSerif)
      .next()
      .is_some()
    {
      return None;
    }
    collection
      .family_names()
      .find(|name| *name != edge_font::FAMILY && !HostFonts::is_last_resort(name))
      .map(str::to_owned)
  }

  pub(super) fn shaping_parts(
    &mut self,
  ) -> (
    &mut FontContext,
    &mut LayoutContext<TextBrush>,
    &mut Layout<TextBrush>,
  ) {
    (&mut self.font, &mut self.layout, &mut self.scratch)
  }

  pub(super) fn trim_scratch(&mut self, text_len: usize) {
    if text_len > SCRATCH_KEEP_BYTES {
      self.scratch = Layout::default();
    }
  }

  #[cfg(test)]
  pub(super) fn record_shape(&mut self) {
    self.shape_count += 1;
  }

  #[cfg(test)]
  pub(super) const fn shape_count(&self) -> usize {
    self.shape_count
  }
}

impl Default for TextContext {
  fn default() -> Self {
    Self::new()
  }
}

impl fmt::Debug for TextContext {
  fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
    formatter
      .debug_struct("TextContext")
      .finish_non_exhaustive()
  }
}

#[cfg(test)]
mod tests {
  use parley::{GlyphRun, PositionedLayoutItem};
  use stylo::values::computed::FontWeight;
  use stylo::values::computed::font::{
    FamilyName, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
  };

  use super::*;
  use crate::layout_engine::text::block::{
    BlockConstraint, BlockStyle, InlineItem, RunStyle, TextBlock, TextRunItem, TextSecurity,
    WhiteSpaceCollapse,
  };

  const AHEM: &[u8] = include_bytes!("../../../tests/fixtures/Ahem.ttf");

  impl TextContext {
    fn add_fallback_container(&mut self, data: FontBlob) -> usize {
      self.add_fallback_fonts(data.into_inner()).len()
    }
  }

  fn one_run(context: &mut TextContext, family: &str, weight: f32, text: &str) -> TextBlock {
    let families = [SingleFontFamily::FamilyName(FamilyName {
      name: family.into(),
      syntax: FontFamilyNameSyntax::Quoted,
    })];
    let style = RunStyle {
      font_family: stylo::values::computed::FontFamily {
        families: FontFamilyList {
          list: stylo::ArcSlice::from_iter(families.into_iter()),
        },
        is_system_font: false,
        is_initial: false,
      },
      font_weight: FontWeight::from_float(weight),
      ..RunStyle::default()
    };
    let run = InlineItem::Run(TextRunItem {
      text,
      style: &style,
      white_space: WhiteSpaceCollapse::Collapse,
      text_security: TextSecurity::None,
    });
    let mut block = TextBlock::new(context, BlockStyle::default(), &[run], None);
    block.commit(context, BlockConstraint::new(None, 0.0));
    block
  }

  fn glyph_runs(block: &TextBlock) -> impl Iterator<Item = GlyphRun<'_, TextBrush>> {
    let items = block.display().lines().flat_map(|line| line.items());
    items.filter_map(|item| match item {
      PositionedLayoutItem::GlyphRun(run) => Some(run),
      PositionedLayoutItem::InlineBox(_) => None,
    })
  }

  #[test]
  fn deterministic_context_registers_embedded_fonts() {
    let mut context = TextContext::without_system_fonts();
    assert!(
      context
        .font
        .collection
        .family_names()
        .eq([edge_font::FAMILY])
    );
    assert_eq!(
      context.register_fonts(FontBlob::from_static(b"not a font")),
      0
    );
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    assert!(context.font.collection.family_id("Ahem").is_some());
  }

  #[test]
  fn a_declared_family_files_the_face_under_the_declared_name() {
    let mut context = TextContext::without_system_fonts();
    let face = context.declare_font_face(declared("DeclaredAhem"));
    assert!(context.font.collection.family_id("DeclaredAhem").is_none());

    assert_eq!(
      context.register_font_face(face, FontBlob::from_static(AHEM)),
      1
    );

    assert!(context.font.collection.family_id("DeclaredAhem").is_some());
    assert!(
      context.font.collection.family_id("Ahem").is_none(),
      "the declared family replaces the name inside the font file"
    );
    assert_eq!(
      context.register_font_face(face, FontBlob::from_static(AHEM)),
      0,
      "a face registers once"
    );
  }

  fn declared(family: &str) -> FontFaceDescriptor {
    FontFaceDescriptor {
      family: family.to_owned(),
      ..FontFaceDescriptor::default()
    }
  }

  fn weighted(family: &str, weight: f32) -> FontFaceDescriptor {
    let weight = stylo::values::computed::FontWeight::from_float(weight);
    FontFaceDescriptor {
      weight: Some(stylo::font_face::ComputedFontWeightRange(weight, weight)),
      ..declared(family)
    }
  }

  fn named(names: &[&'static str]) -> FontFamily<'static> {
    FontFamily::List(
      names
        .iter()
        .map(|name| FontFamilyName::Named((*name).into()))
        .collect(),
    )
  }

  fn cover_in(context: &mut TextContext, names: &[&'static str], weight: f32, text: &str) {
    let family = named(names);
    let attributes = Attributes {
      weight: parley::FontWeight::new(weight),
      ..Attributes::default()
    };
    context.cover(text, [(0..text.len(), &family, attributes)]);
  }

  fn ahem_with_faces(faces: &[FontFaceDescriptor]) -> (TextContext, Vec<FontFaceId>) {
    let mut context = TextContext::without_system_fonts();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    let ids = faces
      .iter()
      .map(|face| context.declare_font_face(face.clone()))
      .collect();
    (context, ids)
  }

  #[test]
  fn only_a_family_the_run_names_is_requested() {
    let (mut context, faces) = ahem_with_faces(&[declared("Unused"), declared("Used")]);
    cover_in(&mut context, &["Ahem"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), []);
    assert_eq!(context.take_font_waits(), []);

    cover_in(&mut context, &["Used"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[1])]);
    assert_eq!(context.take_font_waits(), [FontRequest::Face(faces[1])]);
  }

  #[test]
  fn a_face_is_requested_once_and_waited_on_by_every_shaping() {
    let (mut context, faces) = ahem_with_faces(&[declared("Used")]);
    cover_in(&mut context, &["Used"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[0])]);
    assert_eq!(context.take_font_waits(), [FontRequest::Face(faces[0])]);

    cover_in(&mut context, &["used"], 400.0, "def");
    assert_eq!(context.take_font_requests(), []);
    assert_eq!(context.take_font_waits(), [FontRequest::Face(faces[0])]);

    cover_in(&mut context, &["Used"], 400.0, " \n\t");
    assert_eq!(
      context.take_font_waits(),
      [],
      "white space asks for no face"
    );
  }

  #[test]
  fn a_face_whose_unicode_range_misses_the_text_is_not_requested() {
    let (mut context, faces) = ahem_with_faces(&[FontFaceDescriptor {
      unicode_range: Some(std::iter::once(0x400..=0x4ff).collect()),
      ..declared("Cyrillic")
    }]);
    cover_in(&mut context, &["Cyrillic"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), []);

    cover_in(&mut context, &["Cyrillic"], 400.0, "ab\u{0431}");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[0])]);
  }

  #[test]
  fn bold_text_requests_only_the_bold_face() {
    let (mut context, faces) =
      ahem_with_faces(&[weighted("Family", 400.0), weighted("Family", 700.0)]);
    cover_in(&mut context, &["Family"], 700.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[1])]);

    cover_in(&mut context, &["Family"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[0])]);
  }

  #[test]
  fn an_earlier_family_that_covers_a_character_keeps_a_later_face_unrequested() {
    let (mut context, faces) = ahem_with_faces(&[declared("Later")]);
    cover_in(&mut context, &["Ahem", "Later"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), []);

    cover_in(&mut context, &["Ahem", "Later"], 400.0, "a\u{0e01}");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[0])]);
  }

  #[test]
  fn a_loaded_face_without_the_glyph_passes_the_character_to_the_next_family() {
    let (mut context, faces) = ahem_with_faces(&[declared("First"), declared("Second")]);
    cover_in(&mut context, &["First", "Second"], 400.0, "a\u{0e01}");
    assert_eq!(
      context.take_font_requests(),
      [FontRequest::Face(faces[0])],
      "a face not loaded yet claims every character its range holds"
    );

    assert_eq!(
      context.register_font_face(faces[0], FontBlob::from_static(AHEM)),
      1
    );
    let _ = context.take_font_waits();
    cover_in(&mut context, &["First", "Second"], 400.0, "a\u{0e01}");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[1])]);
    assert_eq!(context.take_font_waits(), [FontRequest::Face(faces[1])]);
  }

  #[test]
  fn a_failed_face_is_not_requested_again_and_its_family_matches_nothing() {
    let (mut context, faces) = ahem_with_faces(&[declared("Broken"), declared("Next")]);
    cover_in(&mut context, &["Broken", "Next"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[0])]);

    context.fail_font_face(faces[0]);
    let _ = context.take_font_waits();
    cover_in(&mut context, &["Broken"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), []);
    assert_eq!(context.take_font_waits(), []);

    cover_in(&mut context, &["Broken", "Next"], 400.0, "abc");
    assert_eq!(context.take_font_requests(), [FontRequest::Face(faces[1])]);

    assert_eq!(
      context.register_font_face(faces[1], FontBlob::from_static(b"not a font")),
      0
    );
    cover_in(&mut context, &["Next"], 400.0, "abc");
    assert_eq!(
      context.take_font_requests(),
      [],
      "a face whose data registers nothing has failed"
    );
  }

  #[test]
  fn registered_descriptors_drive_matching_after_the_load() {
    let bold_run = |context: &mut TextContext| {
      let block = one_run(context, "Family", 700.0, "abc");
      let glyph_run = glyph_runs(&block).next().expect("Ahem shapes the run");
      glyph_run.run().synthesis()
    };
    let (mut context, faces) =
      ahem_with_faces(&[weighted("Family", 400.0), weighted("Family", 700.0)]);
    assert_eq!(
      context.register_font_face(faces[0], FontBlob::from_static(AHEM)),
      1
    );
    assert!(
      bold_run(&mut context).embolden(),
      "the regular face alone is emboldened for bold text"
    );

    assert_eq!(
      context.register_font_face(faces[1], FontBlob::from_static(AHEM)),
      1
    );
    assert!(
      !bold_run(&mut context).embolden(),
      "the face declared bold is the bold face, whatever the file says"
    );
  }

  #[test]
  fn registration_retains_the_original_shared_blob() {
    let mut context = TextContext::without_system_fonts();
    let data = FontBlob::from_static(AHEM);
    let original_id = data.id();

    assert_eq!(context.register_fonts(data), 1);

    let family = context
      .font
      .collection
      .family_by_name("Ahem")
      .expect("the registered family is available");
    let font = family.default_font().expect("Ahem contains one face");
    let parley::fontique::SourceKind::Memory(retained) = font.source().kind() else {
      panic!("an in-memory font must retain an in-memory source");
    };
    assert_eq!(retained.id(), original_id);
  }

  #[test]
  fn embedder_default_populates_the_css_default_generic_families() {
    let mut context = TextContext::without_system_fonts();
    assert!(!context.set_default_font_family("Ahem"));
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    let ahem = context
      .font
      .collection
      .family_id("Ahem")
      .expect("registered family");

    assert!(context.set_default_font_family("Ahem"));

    for generic in [
      GenericFamily::SystemUi,
      GenericFamily::SansSerif,
      GenericFamily::Serif,
    ] {
      assert_eq!(
        context
          .font
          .collection
          .generic_families(generic)
          .collect::<Vec<_>>(),
        vec![ahem]
      );
    }
    assert!(
      context
        .font
        .collection
        .generic_families(GenericFamily::Monospace)
        .next()
        .is_none()
    );
  }

  #[test]
  fn a_fallback_container_serves_every_script() {
    let mut context = TextContext::without_system_fonts();
    let han = Script::from_bytes(*b"Hani");
    assert_eq!(
      context.add_fallback_container(FontBlob::from_static(b"not a font")),
      0
    );
    assert!(
      context
        .font
        .collection
        .fallback_families(han)
        .next()
        .is_none()
    );

    assert_eq!(
      context.add_fallback_container(FontBlob::from_static(AHEM)),
      1
    );

    let ahem = context
      .font
      .collection
      .family_id("Ahem")
      .expect("registered family");
    for script in [han, Script::from_bytes(*b"Latn")] {
      assert_eq!(
        context
          .font
          .collection
          .fallback_families(script)
          .collect::<Vec<_>>(),
        vec![ahem]
      );
    }
    assert!(
      context
        .font
        .collection
        .generic_families(GenericFamily::SansSerif)
        .next()
        .is_none(),
      "a fallback family is not a generic family"
    );
  }

  #[test]
  fn a_locale_must_be_a_language_tag() {
    let mut context = TextContext::without_system_fonts();
    assert!(context.locale().is_none());
    assert!(!context.set_locale("not a tag"));
    assert!(context.locale().is_none());
    assert!(context.set_locale("zh-Hant"));
    assert_eq!(
      context.locale().map(|locale| locale.as_str().to_owned()),
      Some("zh-Hant".to_owned())
    );
  }

  #[test]
  fn fallback_containers_serve_the_locale_in_either_order() {
    let han = Script::from_bytes(*b"Hani");
    let japanese = Language::parse("ja").expect("a tag");
    let key = || FallbackKey::new(han, Some(&japanese));
    assert!(
      !key().is_default(),
      "the test needs a language fontique distinguishes"
    );

    let mut fonts_first = TextContext::without_system_fonts();
    assert_eq!(
      fonts_first.add_fallback_container(FontBlob::from_static(AHEM)),
      1
    );
    assert!(fonts_first.set_locale("ja"));
    let ahem = fonts_first
      .font
      .collection
      .family_id("Ahem")
      .expect("registered");
    assert_eq!(
      fonts_first
        .font
        .collection
        .fallback_families(key())
        .collect::<Vec<_>>(),
      vec![ahem]
    );
    assert_eq!(
      fonts_first
        .font
        .collection
        .fallback_families(han)
        .collect::<Vec<_>>(),
      vec![ahem]
    );

    let mut locale_first = TextContext::without_system_fonts();
    assert!(locale_first.set_locale("ja"));
    assert_eq!(
      locale_first.add_fallback_container(FontBlob::from_static(AHEM)),
      1
    );
    let ahem = locale_first
      .font
      .collection
      .family_id("Ahem")
      .expect("registered");
    assert_eq!(
      locale_first
        .font
        .collection
        .fallback_families(key())
        .collect::<Vec<_>>(),
      vec![ahem]
    );
    assert_eq!(
      locale_first
        .font
        .collection
        .fallback_families(han)
        .collect::<Vec<_>>(),
      vec![ahem]
    );
  }

  fn known_fallback(script: &str, tag: &str) -> Option<Vec<FamilyId>> {
    let language = Language::parse(tag).expect("a tag");
    let script = self::script(script);
    platform_fallbacks()
      .lock()
      .unwrap_or_else(PoisonError::into_inner)
      .get(&platform_key(script, &language))
      .map(|families| families.to_vec())
  }

  fn fallback_of(context: &mut TextContext, script: &str, tag: Option<&str>) -> Vec<FamilyId> {
    let language = tag.map(|tag| Language::parse(tag).expect("a tag"));
    let script = self::script(script);
    context
      .font
      .collection
      .fallback_families(FallbackKey::new(script, language.as_ref()))
      .collect()
  }

  fn system_context_with_ahem(tag: &str) -> TextContext {
    let mut context = TextContext::new();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    assert!(context.set_locale(tag));
    context
  }

  fn cover_in_ahem(context: &mut TextContext, text: &str) {
    let ahem = FontFamily::Single(FontFamilyName::Named("Ahem".into()));
    context.cover(text, [(0..text.len(), &ahem, Attributes::default())]);
  }

  #[test]
  fn nothing_is_asked_while_the_runs_own_families_cover_the_text() {
    let mut context = system_context_with_ahem("ko");
    assert_eq!(fallback_of(&mut context, "Hang", Some("ko")), []);
    assert_eq!(fallback_of(&mut context, "Hani", None), []);
    cover_in_ahem(&mut context, "Ahem covers this, \n and its space.");
    assert_eq!(context.answered_scripts, []);
    assert_eq!(known_fallback("Hang", "ko"), None);
  }

  #[test]
  fn a_missing_character_fills_its_scripts_list_from_the_process_table() {
    for (tag, script, text) in [
      ("zh-HK", "Hani", "今"),
      ("fa", "Arab", "ب"),
      ("th", "Thai", "ก"),
    ] {
      let mut context = system_context_with_ahem(tag);
      cover_in_ahem(&mut context, text);
      let known = known_fallback(script, tag).expect("asked once for the process");
      assert_eq!(fallback_of(&mut context, script, Some(tag)), known, "{tag}");
      assert_eq!(
        fallback_of(&mut context, script, None),
        known,
        "{tag}: the language-less key follows the language"
      );
      let mut later = system_context_with_ahem(tag);
      cover_in_ahem(&mut later, text);
      assert_eq!(
        fallback_of(&mut later, script, Some(tag)),
        known,
        "{tag}: reused"
      );
    }
  }

  #[test]
  fn a_missing_common_character_asks_only_where_fontique_looks() {
    let mut context = system_context_with_ahem("zh-MO");
    cover_in_ahem(&mut context, "★");
    assert_eq!(context.answered_scripts, [FONTIQUE_EVERY_SEGMENT_SCRIPT]);
    let mut context = system_context_with_ahem("zh-MO");
    cover_in_ahem(&mut context, "abc，");
    assert_eq!(context.answered_scripts, [FONTIQUE_EVERY_SEGMENT_SCRIPT]);
    let mut context = system_context_with_ahem("th");
    cover_in_ahem(&mut context, "ก，");
    assert_eq!(
      context.answered_scripts,
      [script("Thai"), FONTIQUE_EVERY_SEGMENT_SCRIPT]
    );
  }

  #[test]
  fn only_a_context_the_platform_answers_asks_on_a_miss() {
    let mut containers = TextContext::new();
    assert_eq!(
      containers.add_fallback_container(FontBlob::from_static(AHEM)),
      1
    );
    assert!(containers.set_locale("ja"));
    assert!(!containers.fallback_on_miss);
    let ahem = containers
      .font
      .collection
      .family_id("Ahem")
      .expect("registered");
    assert_eq!(fallback_of(&mut containers, "Hani", Some("ja")), vec![ahem]);
    let mut no_system = TextContext::without_system_fonts();
    assert!(no_system.set_locale("ja"));
    assert!(!no_system.fallback_on_miss);
  }

  const ROBOTO: &[u8] = include_bytes!("../../../tests/fixtures/Roboto-Regular.ttf");

  fn script(code: &str) -> Script {
    Script::from_bytes(code.as_bytes().try_into().expect("four letters"))
  }

  fn fallback_wait(code: &str, bold: bool) -> FontRequest {
    FontRequest::Fallback {
      script: script(code),
      bold,
    }
  }

  fn requesting_context(tag: &str) -> TextContext {
    let mut context = system_context_with_ahem(tag);
    context.request_fallbacks();
    context
  }

  #[test]
  fn a_requesting_context_asks_once_per_script_and_weight_and_waits_until_answered() {
    let mut context = requesting_context("uk");
    assert!(!context.fallback_on_miss);
    let cyrillic = fallback_wait("Cyrl", false);

    cover_in(&mut context, &["Ahem"], 400.0, "Ahem covers this.");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(context.take_font_waits(), []);

    cover_in(&mut context, &["Ahem"], 400.0, "бв");
    assert_eq!(context.take_fallback_requests(), [(script("Cyrl"), false)]);
    assert_eq!(context.take_font_waits(), [cyrillic]);
    assert_eq!(
      context.take_font_requests(),
      [],
      "face requests are a queue of their own"
    );
    assert_eq!(fallback_of(&mut context, "Cyrl", Some("uk")), []);
    assert_eq!(
      known_fallback("Cyrl", "uk"),
      None,
      "the platform is not asked"
    );

    cover_in(&mut context, &["Ahem"], 400.0, "гд");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(
      context.take_font_waits(),
      [cyrillic],
      "every shaping that misses waits"
    );

    assert_eq!(context.answer_fallback(&[script("Cyrl")], false, []), 0);
    cover_in(&mut context, &["Ahem"], 400.0, "бв");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(
      context.take_font_waits(),
      [],
      "an empty answer is an answer"
    );
    assert_eq!(
      context.answer_fallback(&[script("Cyrl")], false, [FontBlob::from_static(ROBOTO)]),
      0,
      "a request is answered once"
    );
  }

  #[test]
  fn an_answered_font_covers_its_weight_class_and_bold_text_still_asks_once() {
    let mut context = requesting_context("uk");
    cover_in(&mut context, &["Ahem"], 400.0, "бв");
    assert_eq!(context.take_fallback_requests(), [(script("Cyrl"), false)]);
    let _ = context.take_font_waits();

    assert_eq!(
      context.answer_fallback(&[script("Cyrl")], false, [FontBlob::from_static(ROBOTO)]),
      1
    );
    let roboto = context
      .font
      .collection
      .family_id("Roboto")
      .expect("registered");
    assert_eq!(fallback_of(&mut context, "Cyrl", Some("uk")), vec![roboto]);
    assert_eq!(fallback_of(&mut context, "Grek", Some("uk")), vec![roboto]);

    cover_in(&mut context, &["Ahem"], 400.0, "αβ бв");
    assert_eq!(
      context.take_fallback_requests(),
      [],
      "a script never asked for is no miss where an answered font covers it"
    );
    assert_eq!(context.take_font_waits(), []);

    cover_in(&mut context, &["Ahem"], 700.0, "αβ");
    assert_eq!(context.take_fallback_requests(), [(script("Grek"), true)]);
    assert_eq!(context.take_font_waits(), [fallback_wait("Grek", true)]);
    cover_in(&mut context, &["Ahem"], 700.0, "γ");
    assert_eq!(context.take_fallback_requests(), [], "asked once");
    assert_eq!(context.take_font_waits(), [fallback_wait("Grek", true)]);
  }

  #[test]
  fn covered_text_hides_no_later_miss() {
    let mut context = requesting_context("uk");
    for _ in 0..2 {
      cover_in(&mut context, &["Ahem"], 400.0, "ab ");
      assert_eq!(context.take_font_waits(), []);
    }
    for _ in 0..2 {
      cover_in(&mut context, &["Ahem"], 400.0, "ab α");
      assert_eq!(context.take_font_waits(), [fallback_wait("Grek", false)]);
    }
    assert_eq!(context.take_fallback_requests(), [(script("Grek"), false)]);
    for _ in 0..2 {
      cover_in(&mut context, &["Ahem"], 400.0, "a\u{1F600}");
      assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);
    }
    assert_eq!(context.take_emoji_requests(), "\u{1F600}");
    cover_in(&mut context, &["Ahem"], 700.0, "ab α");
    assert_eq!(context.take_fallback_requests(), [(script("Grek"), true)]);
  }

  #[test]
  fn a_covering_fallback_font_leaves_no_miss_at_any_weight() {
    let mut context = requesting_context("uk");
    assert_eq!(
      context.register_covering_fallback_fonts(FontBlob::from_static(ROBOTO)),
      1
    );
    for weight in [400.0, 700.0] {
      cover_in(&mut context, &["Ahem"], weight, "αβ бв");
    }
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(context.take_font_waits(), []);
    cover_in(&mut context, &["Ahem"], 400.0, "กข");
    assert_eq!(context.take_fallback_requests(), [(script("Thai"), false)]);
  }

  #[test]
  fn one_answer_closes_every_script_it_was_asked_for() {
    let mut context = requesting_context("ja");
    cover_in(&mut context, &["Ahem"], 400.0, "今日はひらがな");
    assert_eq!(
      context.take_fallback_requests(),
      [(script("Hani"), false), (script("Hira"), false)]
    );
    assert_eq!(
      context.take_font_waits(),
      [fallback_wait("Hani", false), fallback_wait("Hira", false)]
    );
    assert_eq!(
      context.answer_fallback(&[script("Hani"), script("Hira")], false, []),
      0
    );
    cover_in(&mut context, &["Ahem"], 400.0, "明日もひらがな");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(context.take_font_waits(), []);
  }

  #[test]
  fn thai_text_asks_only_for_thai_and_a_common_symbol_asks_nothing() {
    let mut context = requesting_context("th");
    cover_in(&mut context, &["Ahem"], 400.0, "กข");
    assert_eq!(context.take_fallback_requests(), [(script("Thai"), false)]);
    cover_in(&mut context, &["Ahem"], 400.0, "★");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(context.take_font_waits(), [fallback_wait("Thai", false)]);
  }

  #[test]
  fn the_request_mode_holds_whichever_comes_first_of_it_and_the_locale() {
    let mut context = TextContext::new();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    context.request_fallbacks();
    assert!(context.set_locale("uk"));
    assert!(!context.fallback_on_miss);
    cover_in(&mut context, &["Ahem"], 400.0, "б");
    assert_eq!(context.take_fallback_requests(), [(script("Cyrl"), false)]);
    assert_eq!(context.answered_scripts, []);
  }

  #[test]
  fn a_context_the_platform_answers_raises_no_fallback_request() {
    let mut context = system_context_with_ahem("zh-HK");
    cover_in_ahem(&mut context, "今б");
    assert_eq!(context.take_fallback_requests(), []);
    assert_eq!(context.take_font_waits(), []);
    assert_eq!(
      context.answered_scripts,
      [FONTIQUE_EVERY_SEGMENT_SCRIPT, script("Cyrl")]
    );
  }

  const EMOJI_FONT: &[u8] = include_bytes!("../../../tests/fixtures/NotoColorEmoji-Subset.ttf");

  fn emoji_clusters(text: &str) -> Vec<String> {
    let mut clusters = Vec::new();
    each_emoji_cluster(text, |counted| {
      clusters.push(counted.iter().collect());
    });
    clusters
  }

  #[test]
  fn emoji_clusters_are_the_graphemes_parley_presents_as_emoji() {
    assert_eq!(emoji_clusters("a ☺ ✅\u{FE0E} 1"), Vec::<String>::new());
    assert_eq!(emoji_clusters("a✅b"), ["✅"]);
    assert_eq!(
      emoji_clusters("\u{2764}\u{FE0F}"),
      ["\u{2764}"],
      "a variation selector is no character the cluster shapes with"
    );
    assert_eq!(emoji_clusters("1\u{FE0F}\u{20E3}"), ["1\u{20E3}"]);
    assert_eq!(emoji_clusters("1\u{20E3}"), ["1\u{20E3}"]);
    assert!("1\u{20E3}".chars().any(may_present_emoji));
    assert_eq!(
      emoji_clusters("\u{1F469}\u{200D}\u{1F4BB}"),
      ["\u{1F469}\u{200D}\u{1F4BB}"]
    );
    assert_eq!(emoji_clusters("\u{1F44D}\u{1F3FD}"), ["\u{1F44D}\u{1F3FD}"]);
    assert_eq!(emoji_clusters("\u{1F1EF}\u{1F1F5}"), ["\u{1F1EF}\u{1F1F5}"]);
    assert_eq!(
      emoji_clusters("\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"),
      ["\u{1F3F4}"],
      "tag characters are format characters that shape with nothing"
    );
  }

  fn emoji_requesting_context() -> TextContext {
    let mut context = TextContext::without_system_fonts();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    assert!(context.set_locale("en"));
    context.request_fallbacks();
    context
  }

  #[test]
  fn an_emoji_the_runs_families_lack_is_asked_once_under_one_wait() {
    let mut context = emoji_requesting_context();
    let digits = "Order 42, #1 *";
    assert!(!digits.chars().any(may_present_emoji));
    cover_in(&mut context, &["Ahem"], 400.0, digits);
    assert_eq!(
      (context.take_emoji_requests(), context.take_font_waits()),
      (String::new(), Vec::new()),
      "ASCII digits, `#` and `*` are no emoji"
    );

    cover_in(&mut context, &["Ahem"], 400.0, "a\u{2705}b\u{1F440}");
    assert_eq!(context.take_emoji_requests(), "\u{2705}\u{1F440}");
    assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);
    assert_eq!(
      context.take_fallback_requests(),
      [],
      "an emoji asks for no script"
    );
    assert_eq!(context.take_font_requests(), []);

    cover_in(&mut context, &["Ahem"], 700.0, "\u{2705}");
    assert_eq!(
      context.take_emoji_requests(),
      "",
      "an emoji is asked once whatever its weight"
    );
    assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);
  }

  #[test]
  fn a_second_shaping_asks_only_for_emoji_not_asked_before() {
    let mut context = emoji_requesting_context();
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}\u{1F389}\u{2705}");
    assert_eq!(context.take_emoji_requests(), "\u{2705}\u{1F389}");
    let _ = context.take_font_waits();

    cover_in(&mut context, &["Ahem"], 400.0, "\u{1F389}\u{2705}");
    assert_eq!(context.take_emoji_requests(), "");
    assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);
  }

  #[test]
  fn an_emoji_the_runs_family_has_asks_nothing() {
    let mut context = emoji_requesting_context();
    assert_eq!(context.register_fonts(FontBlob::from_static(EMOJI_FONT)), 1);
    assert!(
      context
        .font
        .collection
        .family_id("Noto Color Emoji")
        .is_some()
    );

    cover_in(
      &mut context,
      &["Ahem", "Noto Color Emoji"],
      400.0,
      "a\u{2705}\u{1F920}",
    );
    assert_eq!(context.take_emoji_requests(), "");
    assert_eq!(context.take_font_waits(), []);
  }

  #[test]
  fn an_answered_emoji_font_covers_emoji_and_sets_their_glyphs() {
    let mut context = emoji_requesting_context();
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    assert_eq!(context.take_emoji_requests(), "\u{2705}");
    let _ = context.take_font_waits();

    let emoji = FontBlob::from_static(EMOJI_FONT);
    let emoji_id = emoji.id();
    let generation = context.generation();
    assert_eq!(context.answer_emoji("\u{2705}", [emoji]), 1);
    assert_ne!(context.generation(), generation);
    assert_eq!(
      context
        .font
        .collection
        .generic_families(GenericFamily::Emoji)
        .count(),
      1
    );
    assert_eq!(
      context.answer_emoji("\u{2705}", [FontBlob::from_static(EMOJI_FONT)]),
      0,
      "an answered character is answered once"
    );

    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}\u{1F440}");
    assert_eq!(
      context.take_emoji_requests(),
      "",
      "an emoji never asked for is no miss where an answered font covers it"
    );
    assert_eq!(context.take_font_waits(), []);

    let line = one_run(&mut context, "Ahem", 400.0, "\u{2705}\u{1F440}");
    let runs: Vec<_> = glyph_runs(&line).collect();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].run().font().data.id(), emoji_id);
    assert!(runs[0].glyphs().all(|glyph| glyph.id != 0));
    assert_eq!(context.take_emoji_requests(), "");
  }

  #[test]
  fn an_answered_emoji_font_sets_no_other_text() {
    let mut context = emoji_requesting_context();
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    let _ = context.take_emoji_requests();
    let emoji = FontBlob::from_static(EMOJI_FONT);
    let emoji_id = emoji.id();
    assert_eq!(context.answer_emoji("\u{2705}", [emoji]), 1);
    for code in ["Latn", "Cyrl"] {
      assert_eq!(fallback_of(&mut context, code, None), [], "{code}");
    }

    let text_presentation = one_run(&mut context, "Ahem", 400.0, "\u{2705}\u{FE0E}");
    assert!(
      glyph_runs(&text_presentation).all(|run| run.run().font().data.id() != emoji_id),
      "the emoji font sets only emoji clusters, and a text presentation is none"
    );

    cover_in(&mut context, &["Ahem"], 400.0, "\u{0431}");
    assert_eq!(
      context.take_fallback_requests(),
      [(script("Cyrl"), false)],
      "an emoji answer closes no script"
    );
  }

  #[test]
  fn an_answer_makes_its_characters_final_and_returns_other_pending_ones() {
    let mut context = emoji_requesting_context();
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    assert_eq!(context.take_emoji_requests(), "\u{2705}");
    cover_in(&mut context, &["Ahem"], 400.0, "\u{1F440}");
    assert_eq!(context.take_emoji_requests(), "\u{1F440}");
    cover_in(&mut context, &["Ahem"], 400.0, "\u{1F389}");
    let _ = context.take_font_waits();

    assert_eq!(context.answer_emoji("\u{2705}", []), 0);
    assert_eq!(
      context.take_emoji_requests(),
      "",
      "an answer leaves nothing queued"
    );
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    assert_eq!(context.take_emoji_requests(), "");
    assert_eq!(
      context.take_font_waits(),
      [],
      "an empty answer is final for its characters"
    );

    cover_in(&mut context, &["Ahem"], 400.0, "\u{1F389}\u{1F440}");
    assert_eq!(
      context.take_emoji_requests(),
      "\u{1F389}\u{1F440}",
      "every other pending character was returned to unasked"
    );
    assert_eq!(context.take_font_waits(), [FontRequest::Emoji]);

    assert_eq!(
      context.answer_emoji("\u{1F389}\u{1F440}", [FontBlob::from_static(EMOJI_FONT)]),
      1
    );
    cover_in(&mut context, &["Ahem"], 400.0, "\u{2705}");
    assert_eq!(
      context.take_font_waits(),
      [],
      "a later font covers what an empty answer left"
    );
  }

  #[test]
  fn a_context_not_in_the_request_mode_asks_for_no_emoji() {
    for mut context in [
      system_context_with_ahem("en"),
      TextContext::without_system_fonts(),
    ] {
      let _ = context.register_fonts(FontBlob::from_static(AHEM));
      cover_in(&mut context, &["Ahem"], 400.0, "a\u{2705}\u{1F440}");
      assert_eq!(context.take_emoji_requests(), "");
      assert_eq!(context.take_fallback_requests(), []);
      assert_eq!(context.take_font_waits(), []);
      assert_eq!(context.answered_scripts, []);
    }
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn the_platform_han_fallback_follows_the_locale() {
    let family_names = |context: &mut TextContext, tag: Option<&str>| -> Vec<String> {
      let ids = fallback_of(context, "Hani", tag);
      ids
        .iter()
        .filter_map(|id| context.font.collection.family_name(*id).map(str::to_owned))
        .collect()
    };
    let mut traditional = system_context_with_ahem("zh-Hant");
    cover_in_ahem(&mut traditional, "今");
    let mut japanese = system_context_with_ahem("ja");
    cover_in_ahem(&mut japanese, "今");
    let traditional_han = family_names(&mut traditional, Some("zh-Hant"));
    let japanese_han = family_names(&mut japanese, Some("ja"));
    if traditional_han.is_empty() || japanese_han.is_empty() {
      return;
    }
    assert_ne!(traditional_han, japanese_han);
    assert_eq!(family_names(&mut traditional, None), traditional_han);
  }

  #[test]
  fn default_context_uses_the_system_constructor() {
    let context = TextContext::default();
    assert_eq!(context.shape_count(), 0);
    assert!(format!("{context:?}").starts_with("TextContext"));
  }

  #[test]
  fn every_system_context_clones_one_template() {
    let families_from_another_thread =
      std::thread::spawn(|| TextContext::new().font.collection.family_names().count())
        .join()
        .expect("the other thread finishes");

    let mut context = TextContext::new();

    assert_eq!(
      context.font.collection.family_names().count(),
      families_from_another_thread,
      "a context built on another thread sees the same families"
    );
  }

  #[test]
  fn default_contexts_isolate_registered_fonts() {
    let mut context = TextContext::new();
    let mut sibling = TextContext::new();
    let sibling_before = sibling.font.collection.family_id("Ahem");

    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    assert!(context.font.collection.family_id("Ahem").is_some());
    assert_eq!(sibling.font.collection.family_id("Ahem"), sibling_before);
  }
}

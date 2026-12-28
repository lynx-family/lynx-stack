// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The faces a document's `@font-face` rules declare, before and after each is
//! loaded.
//!
//! CSS Fonts 4 ("Font loading guidelines") downloads a face only when text
//! needs it: the face's family is in the run's `font-family` list, font
//! matching selects it for the run's width, style and weight (§5.2 step 4),
//! and its `unicode-range` holds a character of the run that no earlier family
//! in the list covers (§5.2 step 5). A declared face is therefore only a
//! declaration until a shaping asks for it. The shaping goes ahead with the
//! fonts already registered, and the asking is recorded twice: once per face
//! as a request the host loads, and once per shaping as a wait the host reads
//! to relayout only the text that asked when the face arrives. A white-space
//! or other glyphless character asks for nothing, so a run of formatting white
//! space downloads no face.
//!
//! fontique matches over registered fonts only and keeps its matcher private,
//! so the selection over declarations is written here, kept to the §5.2
//! narrowing: a descriptor range is compared at its point nearest the desired
//! value, and italic is one value rather than the numeric italic axis of the
//! current draft. A loaded face registers with its declared descriptors as
//! fontique's override, so the matching after a load follows the declaration
//! rather than the values inside the file. fontique keeps one value per
//! descriptor, so a range registers as its point nearest the normal value, and
//! of equal fonts it takes the one registered last. Both can choose another
//! face than the declarations do. When they would for a run, its selected
//! faces register again in the order of their rules, at the point of each
//! range nearest the run's value.
//!
//! A face that fails is absent (§5.2 step 3): selection skips it, and a family
//! whose every face failed matches nothing, never a platform font of the same
//! name.

use core::ops::RangeInclusive;

use parley::fontique::{
  Attributes, Blob, Charmap, CharmapIndex, FontInfo, FontInfoOverride, FontStyle, FontWeight,
  FontWidth, QueryFont, Script, UnicodeRangeSet,
};
use parley::{FontContext, FontFamily, FontFamilyName};
use stylo::font_face::{ComputedFontStyleRange, ComputedFontWeightRange, ComputedFontWidthRange};
use stylo::values::computed::font::FontStyle as CssFontStyle;

use super::context::{each_family_name, has_glyph, needs_no_glyph, query_fonts, resolve_family};

const OBLIQUE_THRESHOLD: f32 = 11.0;
const NORMAL_WEIGHT: f32 = 400.0;
const NORMAL_WIDTH: f32 = 1.0;
const ALL_CODE_POINTS: (u32, u32) = (0, char::MAX as u32);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct FontFaceId(u32);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FontRequest {
  Face(FontFaceId),
  Fallback { script: Script, bold: bool },
  Emoji,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct FontFaceDescriptor {
  pub family: String,
  pub weight: Option<ComputedFontWeightRange>,
  pub style: Option<ComputedFontStyleRange>,
  pub width: Option<ComputedFontWidthRange>,
  pub unicode_range: Option<Vec<RangeInclusive<u32>>>,
}

type Interval = (f32, f32);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Slope {
  Italic,
  Oblique(f32, f32),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum SlopePoint {
  Italic,
  Angle(f32),
}

#[derive(Debug)]
enum State {
  Declared,
  Requested,
  Loaded(Blob<u8>, Vec<CharmapIndex>),
  Failed,
}

#[derive(Debug)]
struct Face {
  family: String,
  weight: Interval,
  width: Interval,
  slope: Slope,
  unicode_range: Option<UnicodeRangeSet>,
  covered: Box<[(u32, u32)]>,
  state: State,
  registered: Vec<(Attributes, usize)>,
}

enum Candidates {
  Faces(Vec<usize>),
  Fonts(Vec<QueryFont>),
}

enum Coverage<'a> {
  Faces(Vec<(usize, Option<Vec<Charmap<'a>>>)>),
  Fonts(Vec<Charmap<'a>>),
}

fn merged(ranges: &[RangeInclusive<u32>]) -> Box<[(u32, u32)]> {
  let mut sorted: Vec<(u32, u32)> = ranges
    .iter()
    .filter(|range| !range.is_empty())
    .map(|range| (*range.start(), *range.end()))
    .collect();
  sorted.sort_unstable();
  sorted.dedup_by(|next, kept| {
    let joins = next.0 <= kept.1.saturating_add(1);
    if joins {
      kept.1 = kept.1.max(next.1);
    }
    joins
  });
  sorted.into_boxed_slice()
}

impl Face {
  fn new(descriptor: FontFaceDescriptor) -> Self {
    let FontFaceDescriptor {
      family,
      weight,
      style,
      width,
      unicode_range,
    } = descriptor;
    let slope = match style {
      Some(ComputedFontStyleRange(low, _)) if low == CssFontStyle::ITALIC => Slope::Italic,
      Some(ComputedFontStyleRange(low, high)) => {
        Slope::Oblique(low.oblique_degrees(), high.oblique_degrees())
      }
      None => Slope::Oblique(0.0, 0.0),
    };
    Self {
      family,
      weight: weight.map_or((NORMAL_WEIGHT, NORMAL_WEIGHT), |range| {
        (range.0.value(), range.1.value())
      }),
      width: width.map_or((NORMAL_WIDTH, NORMAL_WIDTH), |range| {
        (range.0.to_percentage().0, range.1.to_percentage().0)
      }),
      slope,
      covered: unicode_range
        .as_deref()
        .map_or_else(|| Box::new([ALL_CODE_POINTS]) as Box<[_]>, merged),
      unicode_range: unicode_range.map(UnicodeRangeSet::new),
      state: State::Declared,
      registered: Vec::new(),
    }
  }

  fn covers(&self, ch: char) -> bool {
    let code = u32::from(ch);
    let at = self.covered.partition_point(|&(_, end)| end < code);
    self
      .covered
      .get(at)
      .is_some_and(|&(start, _)| start <= code)
  }

  fn charmaps(&self) -> Option<Vec<Charmap<'_>>> {
    let State::Loaded(blob, indexes) = &self.state else {
      return None;
    };
    Some(
      indexes
        .iter()
        .filter_map(|index| index.charmap(blob.as_ref()))
        .collect(),
    )
  }

  fn nearest(&self, desired: Attributes) -> Attributes {
    let style = match self.slope {
      Slope::Italic => FontStyle::Italic,
      Slope::Oblique(low, high) => {
        let angle = match desired.style {
          FontStyle::Italic => OBLIQUE_THRESHOLD,
          style => oblique_angle(style),
        };
        let angle = nearest_to((low, high), angle);
        if angle == 0.0 {
          FontStyle::Normal
        } else {
          FontStyle::Oblique(Some(angle))
        }
      }
    };
    Attributes {
      width: FontWidth::from_ratio(nearest_to(self.width, desired.width.ratio())),
      style,
      weight: FontWeight::new(nearest_to(self.weight, desired.weight.value())),
    }
  }

  fn register_at(
    &mut self,
    font: &mut FontContext,
    blob: Blob<u8>,
    attributes: Attributes,
    serial: usize,
  ) -> Vec<CharmapIndex> {
    let registered = font.collection.register_fonts(
      blob,
      Some(FontInfoOverride {
        family_name: Some(&self.family),
        width: Some(attributes.width),
        style: Some(attributes.style),
        weight: Some(attributes.weight),
        axes: None,
        unicode_range: self.unicode_range.as_ref(),
      }),
    );
    self.registered.push((attributes, serial));
    registered
      .iter()
      .flat_map(|(_, fonts)| fonts.iter().map(FontInfo::charmap_index))
      .collect()
  }
}

fn oblique_angle(style: FontStyle) -> f32 {
  match style {
    FontStyle::Oblique(angle) => angle.unwrap_or(f32::from(CssFontStyle::DEFAULT_OBLIQUE_DEGREES)),
    FontStyle::Normal | FontStyle::Italic => 0.0,
  }
}

fn contains((low, high): Interval, value: f32) -> bool {
  low <= value && value <= high
}

fn nearest_to((low, high): Interval, value: f32) -> f32 {
  value.max(low).min(high)
}

fn highest(intervals: impl Iterator<Item = Interval>, from: f32, to: f32) -> Option<f32> {
  intervals
    .filter(|&(low, high)| from <= to && low <= to && high >= from)
    .map(|(_, high)| high.min(to))
    .reduce(f32::max)
}

fn lowest(intervals: impl Iterator<Item = Interval>, from: f32, to: f32) -> Option<f32> {
  intervals
    .filter(|&(low, high)| from <= to && low <= to && high >= from)
    .map(|(low, _)| low.max(from))
    .reduce(f32::min)
}

fn width_point(intervals: &(impl Iterator<Item = Interval> + Clone), desired: f32) -> Option<f32> {
  if intervals
    .clone()
    .any(|interval| contains(interval, desired))
  {
    return Some(desired);
  }
  let below = || highest(intervals.clone(), f32::NEG_INFINITY, desired);
  let above = || lowest(intervals.clone(), desired, f32::INFINITY);
  if desired <= NORMAL_WIDTH {
    below().or_else(above)
  } else {
    above().or_else(below)
  }
}

fn weight_point(intervals: &(impl Iterator<Item = Interval> + Clone), desired: f32) -> Option<f32> {
  if intervals
    .clone()
    .any(|interval| contains(interval, desired))
  {
    return Some(desired);
  }
  let below = || highest(intervals.clone(), f32::NEG_INFINITY, desired);
  let above = || lowest(intervals.clone(), desired, f32::INFINITY);
  if (400.0..=500.0).contains(&desired) {
    lowest(intervals.clone(), desired, 500.0)
      .or_else(below)
      .or_else(above)
  } else if desired < 400.0 {
    below().or_else(above)
  } else {
    above().or_else(below)
  }
}

fn slope_point(
  slopes: &(impl Iterator<Item = Slope> + Clone),
  desired: FontStyle,
) -> Option<SlopePoint> {
  let obliques = || {
    slopes.clone().filter_map(|slope| match slope {
      Slope::Oblique(low, high) => Some((low, high)),
      Slope::Italic => None,
    })
  };
  let italic = || {
    slopes
      .clone()
      .any(|slope| slope == Slope::Italic)
      .then_some(SlopePoint::Italic)
  };
  let highest_in = |from, to| highest(obliques(), from, to).map(SlopePoint::Angle);
  let lowest_in = |from, to| lowest(obliques(), from, to).map(SlopePoint::Angle);
  let angle = match desired {
    FontStyle::Italic => {
      return italic()
        .or_else(|| lowest_in(OBLIQUE_THRESHOLD, f32::INFINITY))
        .or_else(|| highest_in(f32::MIN_POSITIVE, OBLIQUE_THRESHOLD))
        .or_else(|| highest_in(f32::NEG_INFINITY, 0.0));
    }
    style => oblique_angle(style),
  };
  if obliques().any(|interval| contains(interval, angle)) {
    return Some(SlopePoint::Angle(angle));
  }
  if angle >= OBLIQUE_THRESHOLD {
    lowest_in(angle, f32::INFINITY)
      .or_else(|| highest_in(f32::MIN_POSITIVE, angle))
      .or_else(italic)
      .or_else(|| highest_in(f32::NEG_INFINITY, 0.0))
  } else if angle >= 0.0 {
    highest_in(f32::MIN_POSITIVE, angle)
      .or_else(|| lowest_in(angle, f32::INFINITY))
      .or_else(italic)
      .or_else(|| highest_in(f32::NEG_INFINITY, 0.0))
  } else if angle > -OBLIQUE_THRESHOLD {
    lowest_in(angle, -f32::MIN_POSITIVE)
      .or_else(|| highest_in(f32::NEG_INFINITY, angle))
      .or_else(italic)
      .or_else(|| lowest_in(0.0, f32::INFINITY))
  } else {
    highest_in(f32::NEG_INFINITY, angle)
      .or_else(|| lowest_in(angle, -f32::MIN_POSITIVE))
      .or_else(italic)
      .or_else(|| lowest_in(0.0, f32::INFINITY))
  }
}

fn has_slope(slope: Slope, point: SlopePoint) -> bool {
  match (slope, point) {
    (Slope::Italic, SlopePoint::Italic) => true,
    (Slope::Oblique(low, high), SlopePoint::Angle(angle)) => contains((low, high), angle),
    _ => false,
  }
}

#[derive(Debug, Default)]
pub(super) struct DeclaredFaces {
  faces: Vec<Face>,
  families: Vec<String>,
  registrations: usize,
}

impl DeclaredFaces {
  pub(super) fn is_empty(&self) -> bool {
    self.faces.is_empty()
  }

  pub(super) fn declare(&mut self, descriptor: FontFaceDescriptor) -> FontFaceId {
    if !self.declares(&descriptor.family) {
      self.families.push(descriptor.family.clone());
    }
    let id = FontFaceId(u32::try_from(self.faces.len()).expect("fewer than u32::MAX faces"));
    self.faces.push(Face::new(descriptor));
    id
  }

  fn declares(&self, family: &str) -> bool {
    self
      .families
      .iter()
      .any(|declared| declared.eq_ignore_ascii_case(family))
  }

  pub(super) fn register(
    &mut self,
    font: &mut FontContext,
    id: FontFaceId,
    blob: Blob<u8>,
  ) -> usize {
    let Some(face) = self.faces.get_mut(id.0 as usize) else {
      return 0;
    };
    if !matches!(face.state, State::Declared | State::Requested) {
      return 0;
    }
    let normal = face.nearest(Attributes {
      width: FontWidth::from_ratio(NORMAL_WIDTH),
      style: FontStyle::Normal,
      weight: FontWeight::new(NORMAL_WEIGHT),
    });
    self.registrations += 1;
    let charmaps = face.register_at(font, blob.clone(), normal, self.registrations);
    let count = charmaps.len();
    face.state = if count == 0 {
      State::Failed
    } else {
      State::Loaded(blob, charmaps)
    };
    count
  }

  pub(super) fn fail(&mut self, id: FontFaceId) {
    if let Some(face) = self.faces.get_mut(id.0 as usize)
      && !matches!(face.state, State::Loaded(..))
    {
      face.state = State::Failed;
    }
  }

  fn select(&self, family: &str, attributes: Attributes) -> Vec<usize> {
    let faces = &self.faces;
    let mut set: Vec<usize> = faces
      .iter()
      .enumerate()
      .filter(|(_, face)| {
        !matches!(face.state, State::Failed) && face.family.eq_ignore_ascii_case(family)
      })
      .map(|(index, _)| index)
      .collect();
    if let Some(width) = width_point(
      &set.iter().map(|&index| faces[index].width),
      attributes.width.ratio(),
    ) {
      set.retain(|&index| contains(faces[index].width, width));
    }
    if let Some(slope) = slope_point(
      &set.iter().map(|&index| faces[index].slope),
      attributes.style,
    ) {
      set.retain(|&index| has_slope(faces[index].slope, slope));
    }
    if let Some(weight) = weight_point(
      &set.iter().map(|&index| faces[index].weight),
      attributes.weight.value(),
    ) {
      set.retain(|&index| contains(faces[index].weight, weight));
    }
    set
  }

  fn registered_in_order(&self, selected: &[usize], at: impl Fn(&Face) -> Attributes) -> bool {
    selected
      .iter()
      .map(|&index| &self.faces[index])
      .filter(|face| matches!(face.state, State::Loaded(..)))
      .try_fold(0, |last, face| {
        let at = at(face);
        let found = face.registered.iter().rfind(|(known, _)| *known == at);
        found.map(|&(_, serial)| serial).filter(|&next| next > last)
      })
      .is_some()
  }

  fn match_as_declared(
    &mut self,
    font: &mut FontContext,
    family: &str,
    selected: &[usize],
    desired: Attributes,
  ) {
    let Some(registered) = font.collection.family_by_name(family) else {
      return;
    };
    let Some(best) = registered.match_font(desired.width, desired.style, desired.weight, true)
    else {
      return;
    };
    let best = Attributes::new(best.width(), best.style(), best.weight());
    let shared = self.faces.iter().enumerate().any(|(index, face)| {
      !selected.contains(&index)
        && face.family.eq_ignore_ascii_case(family)
        && face.registered.iter().any(|(known, _)| *known == best)
    });
    if (!shared && self.registered_in_order(selected, |_| best))
      || self.registered_in_order(selected, |face| face.nearest(desired))
    {
      return;
    }
    for &index in selected {
      let face = &mut self.faces[index];
      if let State::Loaded(blob, _) = &face.state {
        let blob = blob.clone();
        self.registrations += 1;
        face.register_at(font, blob, face.nearest(desired), self.registrations);
      }
    }
  }

  fn claim(&self, coverage: &[Coverage<'_>], ch: char) -> Option<usize> {
    for family in coverage {
      match family {
        Coverage::Fonts(charmaps) => {
          if charmaps.iter().any(|charmap| has_glyph(charmap, ch)) {
            return None;
          }
        }
        Coverage::Faces(faces) => {
          for (index, charmaps) in faces {
            if !self.faces[*index].covers(ch) {
              continue;
            }
            match charmaps {
              None => return Some(*index),
              Some(charmaps) if charmaps.iter().any(|charmap| has_glyph(charmap, ch)) => {
                return None;
              }
              Some(_) => {}
            }
          }
        }
      }
    }
    None
  }

  pub(super) fn want(
    &mut self,
    font: &mut FontContext,
    span: &str,
    family: &FontFamily<'_>,
    attributes: Attributes,
    requests: &mut Vec<FontRequest>,
    waits: &mut Vec<FontRequest>,
  ) {
    let mut uses_declared = false;
    each_family_name(family, |name| {
      uses_declared |= matches!(name, FontFamilyName::Named(name) if self.declares(name));
    });
    if !uses_declared {
      return;
    }
    let mut names = Vec::new();
    each_family_name(family, |name| names.push(name.clone().into_owned()));
    let last = names
      .iter()
      .rposition(|name| matches!(name, FontFamilyName::Named(name) if self.declares(name)))
      .unwrap_or(0);
    names.truncate(last + 1);
    let candidates: Vec<Candidates> = names
      .iter()
      .map(|name| match name {
        FontFamilyName::Named(declared) if self.declares(declared) => {
          let selected = self.select(declared, attributes);
          self.match_as_declared(font, declared, &selected, attributes);
          Candidates::Faces(selected)
        }
        _ => {
          let mut families = Vec::new();
          resolve_family(&mut font.collection, name, &mut families);
          let mut fonts = Vec::new();
          query_fonts(font, &families, attributes, &mut fonts);
          Candidates::Fonts(fonts)
        }
      })
      .collect();
    let coverage: Vec<Coverage<'_>> = candidates
      .iter()
      .map(|candidates| match candidates {
        Candidates::Faces(faces) => Coverage::Faces(
          faces
            .iter()
            .rev()
            .map(|&index| (index, self.faces[index].charmaps()))
            .collect(),
        ),
        Candidates::Fonts(fonts) => {
          Coverage::Fonts(fonts.iter().filter_map(QueryFont::charmap).collect())
        }
      })
      .collect();
    let mut wanted: Vec<usize> = Vec::new();
    for ch in span.chars().filter(|&ch| !needs_no_glyph(ch)) {
      if let Some(index) = self.claim(&coverage, ch)
        && !wanted.contains(&index)
      {
        wanted.push(index);
      }
    }
    drop(coverage);
    for index in wanted {
      let request = FontRequest::Face(FontFaceId(
        u32::try_from(index).expect("declared faces are numbered by u32"),
      ));
      let face = &mut self.faces[index];
      if matches!(face.state, State::Declared) {
        face.state = State::Requested;
        requests.push(request);
      }
      if !waits.contains(&request) {
        waits.push(request);
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use stylo::values::computed::font::{FontWeight as CssFontWeight, FontWidth as CssFontWidth};

  use super::*;

  fn face(family: &str) -> FontFaceDescriptor {
    FontFaceDescriptor {
      family: family.to_owned(),
      ..FontFaceDescriptor::default()
    }
  }

  fn weighted(family: &str, low: f32, high: f32) -> FontFaceDescriptor {
    FontFaceDescriptor {
      weight: Some(ComputedFontWeightRange(
        CssFontWeight::from_float(low),
        CssFontWeight::from_float(high),
      )),
      ..face(family)
    }
  }

  fn sloped(family: &str, low: CssFontStyle, high: CssFontStyle) -> FontFaceDescriptor {
    FontFaceDescriptor {
      style: Some(ComputedFontStyleRange(low, high)),
      ..face(family)
    }
  }

  fn attributes(weight: f32, style: FontStyle, width: f32) -> Attributes {
    Attributes {
      width: FontWidth::from_ratio(width),
      style,
      weight: FontWeight::new(weight),
    }
  }

  fn selected(faces: &[FontFaceDescriptor], attributes: Attributes) -> Vec<usize> {
    let mut declared = DeclaredFaces::default();
    for descriptor in faces {
      declared.declare(descriptor.clone());
    }
    declared.select("Family", attributes)
  }

  #[test]
  fn weight_follows_the_css_search_order_over_ranges() {
    let faces = [
      weighted("Family", 300.0, 300.0),
      weighted("Family", 600.0, 900.0),
      weighted("Family", 450.0, 450.0),
    ];
    assert_eq!(
      selected(&faces, attributes(700.0, FontStyle::Normal, 1.0)),
      [1]
    );
    assert_eq!(
      selected(&faces, attributes(400.0, FontStyle::Normal, 1.0)),
      [2]
    );
    assert_eq!(
      selected(&faces, attributes(500.0, FontStyle::Normal, 1.0)),
      [2]
    );
    assert_eq!(
      selected(&faces, attributes(350.0, FontStyle::Normal, 1.0)),
      [0]
    );
    assert_eq!(
      selected(&faces[..2], attributes(500.0, FontStyle::Normal, 1.0)),
      [0]
    );
    assert_eq!(
      selected(&faces[1..2], attributes(100.0, FontStyle::Normal, 1.0)),
      [0]
    );
  }

  #[test]
  fn faces_differing_only_in_unicode_range_stay_together() {
    let latin = FontFaceDescriptor {
      unicode_range: Some(std::iter::once(0..=0x7f).collect()),
      ..face("Family")
    };
    let cyrillic = FontFaceDescriptor {
      unicode_range: Some(std::iter::once(0x400..=0x4ff).collect()),
      ..face("Family")
    };
    assert_eq!(
      selected(
        &[latin, cyrillic, weighted("Family", 700.0, 700.0)],
        attributes(400.0, FontStyle::Normal, 1.0)
      ),
      [0, 1]
    );
  }

  #[test]
  fn style_prefers_italic_then_steep_obliques_and_normal_prefers_upright() {
    let faces = [
      face("Family"),
      sloped(
        "Family",
        CssFontStyle::oblique(5.0),
        CssFontStyle::oblique(5.0),
      ),
      sloped(
        "Family",
        CssFontStyle::oblique(20.0),
        CssFontStyle::oblique(30.0),
      ),
      sloped("Family", CssFontStyle::ITALIC, CssFontStyle::ITALIC),
    ];
    let at = |style| attributes(400.0, style, 1.0);
    assert_eq!(selected(&faces, at(FontStyle::Italic)), [3]);
    assert_eq!(selected(&faces[..3], at(FontStyle::Italic)), [2]);
    assert_eq!(selected(&faces[..2], at(FontStyle::Italic)), [1]);
    assert_eq!(selected(&faces, at(FontStyle::Normal)), [0]);
    assert_eq!(selected(&faces[1..], at(FontStyle::Normal)), [0]);
    assert_eq!(selected(&faces, at(FontStyle::Oblique(Some(25.0)))), [2]);
    assert_eq!(selected(&faces, at(FontStyle::Oblique(Some(8.0)))), [1]);
    assert_eq!(
      selected(&faces[2..], at(FontStyle::Oblique(Some(8.0)))),
      [0]
    );
  }

  #[test]
  fn width_searches_narrower_first_below_normal_and_wider_first_above() {
    let width = |percent: f32| FontFaceDescriptor {
      width: Some(ComputedFontWidthRange(
        CssFontWidth::from_percentage(percent / 100.0),
        CssFontWidth::from_percentage(percent / 100.0),
      )),
      ..face("Family")
    };
    let faces = [width(75.0), width(125.0)];
    assert_eq!(
      selected(&faces, attributes(400.0, FontStyle::Normal, 1.0)),
      [0]
    );
    assert_eq!(
      selected(&faces, attributes(400.0, FontStyle::Normal, 1.1)),
      [1]
    );
  }

  #[test]
  fn a_failed_face_leaves_the_selection() {
    let mut declared = DeclaredFaces::default();
    declared.declare(weighted("Family", 400.0, 400.0));
    let bold = declared.declare(weighted("Family", 700.0, 700.0));
    let bold_text = attributes(700.0, FontStyle::Normal, 1.0);
    assert_eq!(declared.select("family", bold_text), [1]);
    declared.fail(bold);
    assert_eq!(declared.select("Family", bold_text), [0]);
  }

  #[test]
  fn a_unicode_range_covers_its_merged_code_points() {
    let ranged = Face::new(FontFaceDescriptor {
      unicode_range: Some(vec![0x30..=0x39, 0x35..=0x41, 0x600..=0x6ff]),
      ..face("Family")
    });
    assert!(ranged.covers('0') && ranged.covers('A') && ranged.covers('\u{0627}'));
    assert!(!ranged.covers('B') && !ranged.covers('/'));
    assert!(Face::new(face("Family")).covers('\u{10ffff}'));
  }
}

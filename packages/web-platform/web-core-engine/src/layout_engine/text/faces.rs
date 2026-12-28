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
//! faces register again in the order of their rules, at a point that serves
//! every run selecting the same faces. The ends of the family's declared ranges
//! and the values where a search order turns split each descriptor into those
//! ends and the gaps between them. A run's value in a gap registers as the last
//! value fontique's search reaches there, so the points a face can take are
//! numbered by the declarations and not by the values text uses.
//!
//! A face that fails is absent (§5.2 step 3): selection skips it, and a family
//! whose every face failed matches nothing, never a platform font of the same
//! name.

use core::cmp::Ordering;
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
const WEIGHT_TURNS: [f32; 3] = [200.0, 400.0, 500.0];
const FONTIQUE_OBLIQUE_THRESHOLD: f32 = 14.0;
const ANGLE_TURNS: [f32; 5] = [
  -FONTIQUE_OBLIQUE_THRESHOLD,
  -OBLIQUE_THRESHOLD,
  0.0,
  OBLIQUE_THRESHOLD,
  FONTIQUE_OBLIQUE_THRESHOLD,
];
const FONTIQUE_WIDTH_STEP: f32 = 0.01;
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

fn gap_around(ends: impl IntoIterator<Item = f32>, value: f32) -> Option<Interval> {
  let mut ends = ends.into_iter();
  ends.try_fold(
    (f32::NEG_INFINITY, f32::INFINITY),
    |(low, high), end| match end.partial_cmp(&value)? {
      Ordering::Less => Some((low.max(end), high)),
      Ordering::Equal => None,
      Ordering::Greater => Some((low, high.min(end))),
    },
  )
}

fn attributes_of(font: &FontInfo) -> Attributes {
  Attributes::new(font.width(), font.style(), font.weight())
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
  pub(super) registrations: usize,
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

  fn registration_point(&self, family: &str, point: Attributes) -> Attributes {
    let ends = |range: fn(&Face) -> Interval| {
      let faces = self.faces.iter();
      let family = faces.filter(move |face| face.family.eq_ignore_ascii_case(family));
      family.flat_map(move |face| <[f32; 2]>::from(range(face)))
    };
    let (width, weight) = (point.width.ratio(), point.weight.value());
    let widths = ends(|face| face.width).chain([NORMAL_WIDTH]);
    let width = gap_around(widths, width).map_or(width, |(low, high)| {
      if width > NORMAL_WIDTH {
        high.next_down()
      } else {
        low + ((high - low) / 2.0).min(1.5 * FONTIQUE_WIDTH_STEP)
      }
    });
    let weights = ends(|face| face.weight).chain(WEIGHT_TURNS);
    let weight = gap_around(weights, weight).map_or(weight, |(low, high)| {
      if weight > NORMAL_WEIGHT {
        high.next_down()
      } else {
        low.next_up()
      }
    });
    let style = match point.style {
      FontStyle::Oblique(Some(angle)) => {
        let angles = ends(|face| match face.slope {
          Slope::Italic => (0.0, 0.0),
          Slope::Oblique(low, high) => (low, high),
        });
        let gap = gap_around(angles.chain(ANGLE_TURNS), angle);
        FontStyle::Oblique(Some(gap.map_or(angle, |(low, high)| {
          if angle > FONTIQUE_OBLIQUE_THRESHOLD
            || (-FONTIQUE_OBLIQUE_THRESHOLD..0.0).contains(&angle)
          {
            high.next_down()
          } else {
            low.next_up()
          }
        })))
      }
      style => style,
    };
    Attributes::new(FontWidth::from_ratio(width), style, FontWeight::new(weight))
  }

  fn registered_in_order(&self, selected: &[usize], at: Attributes) -> bool {
    selected
      .iter()
      .map(|&index| &self.faces[index])
      .filter(|face| matches!(face.state, State::Loaded(..)))
      .try_fold(0, |last, face| {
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
    let best = attributes_of(best);
    let shared = self.faces.iter().enumerate().any(|(index, face)| {
      !selected.contains(&index)
        && face.family.eq_ignore_ascii_case(family)
        && face.registered.iter().any(|(known, _)| *known == best)
    });
    if !shared && self.registered_in_order(selected, best) {
      return;
    }
    let Some(&first) = selected.first() else {
      return;
    };
    let point = self.registration_point(family, self.faces[first].nearest(desired));
    if self.registered_in_order(selected, point) {
      return;
    }
    let mut own = 0;
    for &index in selected {
      let face = &mut self.faces[index];
      let known = face.registered.len();
      face.registered.retain(|(known, _)| *known != point);
      if let State::Loaded(_, charmaps) = &face.state {
        own += (known - face.registered.len()) * charmaps.len();
      }
    }
    let at_point = |font: &&FontInfo| attributes_of(font) == point;
    if own != 0 && registered.fonts().iter().filter(at_point).count() == own {
      let id = registered.id();
      font
        .collection
        .unregister_font(id, point.width, point.style, point.weight);
    }
    for &index in selected {
      let face = &mut self.faces[index];
      if let State::Loaded(blob, _) = &face.state {
        let blob = blob.clone();
        self.registrations += 1;
        face.register_at(font, blob, point, self.registrations);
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

  use parley::fontique::{Collection, CollectionOptions, SourceCache};

  use super::*;
  use crate::layout_engine::text::FontBlob;
  use crate::layout_engine::text::context::TextContext;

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

  const AHEM: &[u8] = include_bytes!("../../../tests/fixtures/Ahem.ttf");

  fn stretched(family: &str, low: f32, high: f32) -> FontFaceDescriptor {
    let width = |percent: f32| CssFontWidth::from_percentage(percent / 100.0);
    FontFaceDescriptor {
      width: Some(ComputedFontWidthRange(width(low), width(high))),
      ..face(family)
    }
  }

  fn font_context() -> FontContext {
    FontContext {
      collection: Collection::new(CollectionOptions {
        shared: false,
        system_fonts: false,
      }),
      source_cache: SourceCache::default(),
    }
  }

  fn blob() -> Blob<u8> {
    Blob::new(std::sync::Arc::new(AHEM))
  }

  fn matched(
    declared: &mut DeclaredFaces,
    font: &mut FontContext,
    desired: Attributes,
  ) -> Vec<QueryFont> {
    let selected = declared.select("Family", desired);
    declared.match_as_declared(font, "Family", &selected, desired);
    let id = font.collection.family_id("Family").expect("a loaded face");
    let mut fonts = Vec::new();
    query_fonts(font, &[id], desired, &mut fonts);
    fonts
  }

  fn entries(font: &mut FontContext) -> usize {
    let family = font.collection.family_by_name("Family");
    family.expect("a loaded face").fonts().len()
  }

  #[test]
  fn text_of_every_value_is_matched_as_declared_with_a_bounded_number_of_registrations() {
    let oblique = |low, high| {
      let angle = CssFontStyle::oblique;
      sloped("Family", angle(low), angle(high))
    };
    let runs: Vec<Attributes> = (1..=1000_u16)
      .map(|weight| attributes(f32::from(weight), FontStyle::Normal, 1.0))
      .chain((-90..=90_i8).filter(|&angle| angle != 0).map(|angle| {
        let style = FontStyle::Oblique(Some(f32::from(angle)));
        attributes(400.0, style, 1.0)
      }))
      .chain(
        (50..=200_u8)
          .map(|percent| attributes(400.0, FontStyle::Normal, f32::from(percent) / 100.0)),
      )
      .collect();
    let bold_oblique = FontFaceDescriptor {
      weight: weighted("Family", 300.0, 800.0).weight,
      ..oblique(-20.0, 40.0)
    };
    for (faces, bound) in [
      (
        vec![
          weighted("Family", 400.0, 900.0),
          weighted("Family", 900.0, 900.0),
        ],
        5,
      ),
      (
        vec![
          weighted("Family", 100.0, 900.0),
          weighted("Family", 300.0, 300.0),
          weighted("Family", 450.0, 700.0),
          weighted("Family", 100.0, 100.0),
        ],
        18,
      ),
      (
        vec![
          oblique(-60.0, 60.0),
          oblique(20.0, 20.0),
          oblique(-5.0, -5.0),
        ],
        16,
      ),
      (
        vec![
          bold_oblique,
          face("Family"),
          weighted("Family", 700.0, 700.0),
        ],
        11,
      ),
      (
        vec![
          stretched("Family", 50.0, 200.0),
          stretched("Family", 75.0, 75.0),
          stretched("Family", 125.0, 150.0),
        ],
        15,
      ),
    ] {
      let mut declared = DeclaredFaces::default();
      let mut font = font_context();
      let blobs: Vec<u64> = faces
        .iter()
        .map(|descriptor| {
          let id = declared.declare(descriptor.clone());
          let data = blob();
          assert_eq!(declared.register(&mut font, id, data.clone()), 1);
          data.id()
        })
        .collect();
      let mut counts = [0; 3];
      for count in &mut counts {
        for &run in &runs {
          let fonts = matched(&mut declared, &mut font, run);
          let selected = declared.select("Family", run);
          let expected: Vec<u64> = selected.iter().rev().map(|&index| blobs[index]).collect();
          let found: Vec<u64> = fonts.iter().map(|font| font.blob.id()).collect();
          assert_eq!(found[..expected.len()], expected, "{run:?} in {faces:?}");
        }
        *count = declared.registrations;
      }
      assert_eq!(counts[1], counts[2], "{faces:?}");
      assert!(
        counts[2] <= bound,
        "{} registrations in {faces:?}",
        counts[2]
      );
      assert!(entries(&mut font) <= counts[2]);
    }
  }

  #[test]
  fn a_correction_emboldens_no_weight_its_face_declares() {
    for weight in [150.0, 201.0, 399.0, 850.0] {
      let mut declared = DeclaredFaces::default();
      let mut font = font_context();
      for descriptor in [
        weighted("Family", 100.0, 900.0),
        weighted("Family", 100.0, 100.0),
        weighted("Family", 900.0, 900.0),
      ] {
        let id = declared.declare(descriptor);
        assert_eq!(declared.register(&mut font, id, blob()), 1);
      }
      let run = attributes(weight, FontStyle::Normal, 1.0);
      let fonts = matched(&mut declared, &mut font, run);
      assert_eq!(declared.registrations, 4, "{weight}");
      assert!(!fonts[0].synthesis.embolden(), "{weight}");
    }
  }

  #[test]
  fn faces_loaded_against_their_order_keep_one_entry_each() {
    let mut declared = DeclaredFaces::default();
    let mut font = font_context();
    let ids: Vec<FontFaceId> = (0..40).map(|_| declared.declare(face("Family"))).collect();
    let regular = attributes(400.0, FontStyle::Normal, 1.0);
    let mut last = Vec::new();
    for &id in ids.iter().rev() {
      let data = blob();
      last.push(data.id());
      assert_eq!(declared.register(&mut font, id, data), 1);
      let fonts = matched(&mut declared, &mut font, regular);
      let found: Vec<u64> = fonts.iter().map(|font| font.blob.id()).collect();
      assert_eq!(found, last);
      assert_eq!(entries(&mut font), last.len());
    }
  }

  #[test]
  fn a_correction_keeps_a_font_the_host_registered_in_the_family() {
    let mut declared = DeclaredFaces::default();
    let mut font = font_context();
    let host = blob();
    font.collection.register_fonts(
      host.clone(),
      Some(FontInfoOverride {
        family_name: Some("Family"),
        width: Some(FontWidth::NORMAL),
        style: Some(FontStyle::Normal),
        weight: Some(FontWeight::NORMAL),
        ..FontInfoOverride::default()
      }),
    );
    let ids = [face("Family"), face("Family")].map(|face| declared.declare(face));
    for id in ids.into_iter().rev() {
      assert_eq!(declared.register(&mut font, id, blob()), 1);
    }
    let before = declared.registrations;
    let regular = attributes(400.0, FontStyle::Normal, 1.0);
    let fonts = matched(&mut declared, &mut font, regular);
    assert_eq!(declared.registrations, before + 2);
    assert!(fonts.iter().any(|font| font.blob.id() == host.id()));
  }

  struct Sequence(u64);

  impl Sequence {
    fn pick<T: Copy>(&mut self, from: &[T]) -> T {
      self.0 = self
        .0
        .wrapping_mul(6_364_136_223_846_793_005)
        .wrapping_add(1_442_695_040_888_963_407);
      let at = (self.0 >> 33) % u64::try_from(from.len()).expect("a short list");
      from[usize::try_from(at).expect("a short list")]
    }

    fn family(&mut self) -> Vec<FontFaceDescriptor> {
      let faces = self.pick(&[2, 3, 4, 5]);
      (0..faces)
        .map(|_| {
          let (low, high) = self.pick(&[
            (100.0, 900.0),
            (400.0, 900.0),
            (400.0, 700.0),
            (300.0, 450.0),
            (200.0, 400.0),
            (400.0, 400.0),
            (550.0, 550.0),
            (700.0, 700.0),
          ]);
          let (narrow, wide) = self.pick(&[
            (100.0, 100.0),
            (100.0, 100.0),
            (75.0, 100.0),
            (75.0, 125.0),
            (75.0, 75.0),
            (110.0, 150.0),
            (120.0, 120.0),
          ]);
          let slope = self.pick(&[
            None,
            None,
            Some((CssFontStyle::ITALIC, CssFontStyle::ITALIC)),
            Some((CssFontStyle::oblique(-20.0), CssFontStyle::oblique(20.0))),
            Some((CssFontStyle::NORMAL, CssFontStyle::oblique(10.0))),
            Some((CssFontStyle::oblique(-10.0), CssFontStyle::oblique(-5.0))),
            Some((CssFontStyle::oblique(5.0), CssFontStyle::oblique(5.0))),
            Some((CssFontStyle::oblique(15.0), CssFontStyle::oblique(40.0))),
            Some((CssFontStyle::oblique(20.0), CssFontStyle::oblique(20.0))),
          ]);
          FontFaceDescriptor {
            weight: weighted("Family", low, high).weight,
            style: slope.map(|(low, high)| ComputedFontStyleRange(low, high)),
            ..stretched("Family", narrow, wide)
          }
        })
        .collect()
    }
  }

  const RUN_WEIGHTS: [f32; 10] = [
    100.0, 250.0, 400.0, 425.0, 500.0, 550.0, 600.0, 700.0, 800.0, 900.0,
  ];
  const RUN_WIDTHS: [f32; 6] = [0.75, 0.9, 1.0, 1.15, 1.2, 1.3];
  const RUN_STYLES: [FontStyle; 9] = [
    FontStyle::Normal,
    FontStyle::Italic,
    FontStyle::Oblique(Some(5.0)),
    FontStyle::Oblique(Some(8.0)),
    FontStyle::Oblique(Some(20.0)),
    FontStyle::Oblique(Some(25.0)),
    FontStyle::Oblique(Some(-7.0)),
    FontStyle::Oblique(Some(-15.0)),
    FontStyle::Oblique(Some(-30.0)),
  ];

  #[test]
  fn runs_that_share_a_registration_point_select_the_same_faces() {
    let mut sequence = Sequence(1);
    let mut shared = 0;
    for _ in 0..400 {
      let faces = sequence.family();
      let mut declared = DeclaredFaces::default();
      for descriptor in &faces {
        declared.declare(descriptor.clone());
      }
      let mut points: Vec<(Attributes, Vec<usize>)> = Vec::new();
      for weight in RUN_WEIGHTS {
        for width in RUN_WIDTHS {
          for style in RUN_STYLES {
            let run = attributes(weight, style, width);
            let selected = declared.select("Family", run);
            for &index in &selected {
              let nearest = declared.faces[index].nearest(run);
              let point = declared.registration_point("Family", nearest);
              if let Some((_, known)) = points.iter().find(|(known, _)| *known == point) {
                assert_eq!(*known, selected, "{point:?} for {run:?} in {faces:?}");
                shared += 1;
              } else {
                points.push((point, selected.clone()));
              }
            }
          }
        }
      }
    }
    assert!(shared > 100_000, "{shared}");
  }

  fn fontique_searches_slopes_alike(face: &Face, run: Attributes) -> bool {
    match (run.style, face.nearest(run).style) {
      (FontStyle::Italic, FontStyle::Oblique(Some(angle))) => angle != OBLIQUE_THRESHOLD,
      (FontStyle::Oblique(Some(run)), FontStyle::Oblique(Some(face))) => run * face > 0.0,
      (FontStyle::Italic, FontStyle::Normal) | (FontStyle::Oblique(_), _) => false,
      _ => true,
    }
  }

  fn cover_all(context: &mut TextContext, runs: &[Attributes]) -> usize {
    let family = FontFamily::named("Family");
    let text = "abc";
    context.cover(
      text,
      runs
        .iter()
        .enumerate()
        .map(|(at, &run)| (at..at + 1, &family, run)),
    );
    context.cover_passes()
  }

  #[test]
  fn covering_a_paragraph_ends_and_leaves_every_span_as_declared() {
    let mut sequence = Sequence(2);
    let mut compared = 0;
    for round in 0..1500 {
      let faces = sequence.family();
      let mut context = TextContext::new();
      let mut declared = DeclaredFaces::default();
      let ids: Vec<FontFaceId> = faces
        .iter()
        .map(|face| {
          declared.declare(face.clone());
          context.declare_font_face(face.clone())
        })
        .collect();
      let blobs: Vec<FontBlob> = faces.iter().map(|_| AHEM.to_vec().into()).collect();
      let unloaded = (round % 4 == 3).then(|| sequence.pick(&[0, 1]));
      let mut order: Vec<usize> = (0..faces.len())
        .filter(|&at| Some(at) != unloaded)
        .collect();
      if round % 2 == 1 {
        order.reverse();
      }
      for at in order {
        assert_eq!(context.register_font_face(ids[at], blobs[at].clone()), 1);
      }

      let paragraphs: Vec<Vec<Attributes>> = (0..4)
        .map(|paragraph| {
          let normal = sequence.pick(&[0, 1, 2]);
          (0..2 + paragraph % 2)
            .map(|_| {
              let mut run = attributes(
                sequence.pick(&RUN_WEIGHTS),
                sequence.pick(&RUN_STYLES),
                sequence.pick(&RUN_WIDTHS),
              );
              match normal {
                0 => run.weight = FontWeight::NORMAL,
                1 => run.style = FontStyle::Normal,
                _ => run.width = FontWidth::NORMAL,
              }
              run
            })
            .collect()
        })
        .collect();
      let mut check = |context: &mut TextContext, runs: &[Attributes]| {
        let passes = cover_all(context, runs);
        assert!(
          passes <= runs.len() + 1,
          "{passes} for {runs:?} in {faces:?}"
        );
        for &run in runs {
          let selected = declared.select("Family", run);
          if !fontique_searches_slopes_alike(&declared.faces[selected[0]], run) {
            continue;
          }
          compared += 1;
          let expected: Vec<u64> = selected
            .iter()
            .rev()
            .filter(|&&at| Some(at) != unloaded)
            .map(|&at| blobs[at].id())
            .collect();
          let (font, ..) = context.shaping_parts();
          let id = font.collection.family_id("Family").expect("a loaded face");
          let mut fonts = Vec::new();
          query_fonts(font, &[id], run, &mut fonts);
          let found: Vec<u64> = fonts.iter().map(|font| font.blob.id()).collect();
          assert!(
            found.starts_with(&expected),
            "{found:?} and not {expected:?} for {run:?} of {runs:?} in {faces:?}"
          );
        }
        assert_eq!(cover_all(context, runs), 1, "{runs:?} in {faces:?}");
        passes
      };
      for pair in paragraphs.chunks(2) {
        let distinct = pair.iter().map(Vec::len).sum::<usize>();
        let quiet = (1..=distinct + 1).find(|_| {
          let passes = pair.iter().map(|runs| check(&mut context, runs));
          passes.sum::<usize>() == pair.len()
        });
        assert!(quiet.is_some(), "{pair:?} in {faces:?}");
      }
    }
    assert!(compared > 15_000, "{compared}");
  }

  #[test]
  fn two_alternating_paragraphs_register_once_for_each() {
    let mut context = TextContext::new();
    for descriptor in [
      weighted("Family", 400.0, 900.0),
      weighted("Family", 400.0, 700.0),
    ] {
      let id = context.declare_font_face(descriptor);
      assert_eq!(context.register_font_face(id, AHEM.to_vec().into()), 1);
    }
    let passes = [600.0, 800.0, 600.0, 800.0, 600.0, 800.0]
      .map(|weight| cover_all(&mut context, &[attributes(weight, FontStyle::Normal, 1.0)]));
    assert_eq!(passes, [1, 2, 2, 1, 1, 1]);
  }
}

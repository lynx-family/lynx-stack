// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The font an inline box edge cluster (`super::edge`) is shaped in, built
//! here as bytes and registered in every `TextContext`.
//!
//! Parley 0.14 gives no letter-spacing inside a run of a cursive script (CSS
//! Text 4 §8.2.1), and an edge cluster's mark has the `Inherited` script, so
//! next to Arabic it joins the Arabic run. An edge therefore carries its
//! advance as a glyph advance, which no spacing rule touches: the cluster is
//! shaped in this font at a font size of the edge's magnitude, where the
//! three edge marks map to an empty glyph one em wide and every other code
//! point, the copy a start edge carries included, to an empty glyph with no
//! advance (a `cmap` format 13 subtable). The characters are the ones the
//! paragraph had before, so line breaking, segmentation, bidi and the joining
//! of the letters on both sides see what they saw.
//!
//! The marks are enclosing marks (`Me`), and with no `GDEF` the shaper
//! classes a glyph a mark only for a non-spacing mark (`Mn`), so mark-width
//! zeroing leaves the one-em glyph alone; their combining class is 0, which
//! fallback mark positioning does not move either. A negative edge (a
//! negative margin) turns on the `BACK` feature, whose single adjustment
//! takes two ems off that glyph. The units per em are a power of two, so the
//! advance is the edge to the bit. The ascent, descent and line gap are 0, so
//! at any font size the cluster adds no extent to its line.
//!
//! Every edge style also carries a `SIDE` feature, which the font does not
//! have, valued by the edge's side. Parley starts a shaping item where the
//! features change, so an edge never shares one with its content, whose
//! cluster and font its mark would otherwise join when the edge's font size
//! equals the content's, nor with the start edge that can follow an end edge
//! at one position, whose parley run it would otherwise share: the fragment
//! walk finds an edge by its run's first byte.

use std::iter;
use std::sync::LazyLock;

use parley::fontique::Blob;
use stylo::values::computed::font::{
  FamilyName, FontFamilyList, FontFamilyNameSyntax, SingleFontFamily,
};
use stylo::values::computed::{
  FontFamily, FontFeatureSettings, FontStyle, FontVariationSettings, FontWeight,
};
use stylo::values::generics::font::{FeatureTagValue, FontSettings, FontTag};

use super::edge::{END_MARK, EdgeSide, FALLBACK_START, START_MARK};
use crate::layout_engine::text::paragraph::{LineHeight, RunStyle};

pub(in crate::layout_engine::text) const FAMILY: &str = "web-core-engine inline box edge";

const BACKWARD: [u8; 4] = *b"BACK";

const SIDE: [u8; 4] = *b"SIDE";

const UNITS_PER_EM: u16 = 1024;

const EMPTY: u16 = 1;

const EDGE: u16 = 2;

const GLYPH_COUNT: u16 = 3;

const LAST_CODE_POINT: u32 = 0x10_FFFF;

pub(in crate::layout_engine::text) fn blob() -> Blob<u8> {
  static FONT: LazyLock<Blob<u8>> = LazyLock::new(|| Blob::from(font()));
  FONT.clone()
}

pub(super) fn style(advance: f32, side: EdgeSide) -> RunStyle {
  static FAMILY_VALUE: LazyLock<FontFamily> = LazyLock::new(|| FontFamily {
    families: FontFamilyList {
      list: stylo::ArcSlice::from_iter(iter::once(SingleFontFamily::FamilyName(FamilyName {
        name: stylo::Atom::from(FAMILY),
        syntax: FontFamilyNameSyntax::Quoted,
      }))),
    },
    is_system_font: false,
    is_initial: false,
  });
  static FEATURES: LazyLock<[[FontFeatureSettings; 2]; 2]> = LazyLock::new(|| {
    [false, true].map(|backward| {
      [1, 2].map(|side| {
        let mut features = vec![feature(SIDE, side)];
        if backward {
          features.push(feature(BACKWARD, 1));
        }
        FontSettings(features.into())
      })
    })
  });
  let side = match side {
    EdgeSide::Start => 0,
    EdgeSide::End => 1,
  };
  RunStyle {
    font_family: FAMILY_VALUE.clone(),
    font_size: advance.abs(),
    font_weight: FontWeight::NORMAL,
    font_style: FontStyle::NORMAL,
    font_width: stylo::values::computed::font::FontWidth::NORMAL,
    font_features: FEATURES[usize::from(advance < 0.0)][side].clone(),
    font_variations: FontVariationSettings::normal(),
    letter_spacing: 0.0,
    line_height: LineHeight::Px(0.0),
  }
}

fn feature(tag: [u8; 4], value: i32) -> FeatureTagValue<i32> {
  FeatureTagValue {
    tag: FontTag(u32::from_be_bytes(tag)),
    value,
  }
}

fn font() -> Vec<u8> {
  let tables = [
    (*b"GPOS", gpos()),
    (*b"cmap", cmap()),
    (*b"glyf", Vec::new()),
    (*b"head", head()),
    (*b"hhea", hhea()),
    (*b"hmtx", words(&[0, 0, 0, 0, UNITS_PER_EM, 0])),
    (*b"loca", vec![0; 2 * (usize::from(GLYPH_COUNT) + 1)]),
    (*b"maxp", maxp()),
    (*b"name", words(&[0, 0, 6])),
  ];
  let count = u16::try_from(tables.len()).expect("a few tables");
  let selector = u16::try_from(count.ilog2()).expect("a few tables");
  let search = 16 << selector;
  let mut font = words(&[1, 0, count, search, selector, 16 * count - search]);
  let directory = font.len() + 16 * tables.len();
  let mut body = Vec::new();
  let mut head_at = 0;
  for (tag, data) in &tables {
    let offset = directory + body.len();
    if tag == b"head" {
      head_at = offset;
    }
    font.extend_from_slice(tag);
    font.extend(longs(&[
      checksum(data),
      u32::try_from(offset).expect("a small font"),
      u32::try_from(data.len()).expect("a small font"),
    ]));
    body.extend_from_slice(data);
    body.resize(body.len().next_multiple_of(4), 0);
  }
  font.extend(body);
  let adjustment = 0xB1B0_AFBA_u32.wrapping_sub(checksum(&font));
  font[head_at + 8..head_at + 12].copy_from_slice(&adjustment.to_be_bytes());
  font
}

fn cmap() -> Vec<u8> {
  let mut marks = [START_MARK, END_MARK, FALLBACK_START].map(u32::from);
  marks.sort_unstable();
  let mut groups = Vec::new();
  let mut next = 0;
  for mark in marks {
    if next < mark {
      groups.extend([next, mark - 1, u32::from(EMPTY)]);
    }
    groups.extend([mark, mark, u32::from(EDGE)]);
    next = mark + 1;
  }
  groups.extend([next, LAST_CODE_POINT, u32::from(EMPTY)]);
  let group_count = u32::try_from(groups.len() / 3).expect("a few groups");
  let format_13 = [
    words(&[13, 0]),
    longs(&[16 + 12 * group_count, 0, group_count]),
    longs(&groups),
  ]
  .concat();
  [words(&[0, 1, 3, 10]), longs(&[12]), format_13].concat()
}

fn head() -> Vec<u8> {
  [
    longs(&[0x0001_0000, 0x0001_0000, 0, 0x5F0F_3CF5]),
    words(&[0b11, UNITS_PER_EM]),
    longs(&[0; 4]),
    words(&[0, 0, 0, 0, 0, 0, 2, 0, 0]),
  ]
  .concat()
}

fn hhea() -> Vec<u8> {
  let (ascender, descender, line_gap) = (0, 0, 0);
  let caret = [1, 0, 0];
  [
    longs(&[0x0001_0000]),
    words(&[ascender, descender, line_gap, UNITS_PER_EM, 0, 0, 0]),
    words(&caret),
    words(&[0; 5]),
    words(&[GLYPH_COUNT]),
  ]
  .concat()
}

fn maxp() -> Vec<u8> {
  let zones = 2;
  [
    longs(&[0x0001_0000]),
    words(&[GLYPH_COUNT, 0, 0, 0, 0, zones]),
    words(&[0; 8]),
  ]
  .concat()
}

fn gpos() -> Vec<u8> {
  const HEADER_LEN: u16 = 10;
  const SINGLE_ADJUSTMENT: u16 = 1;
  const X_ADVANCE: u16 = 0x0004;
  let lang_sys = words(&[0, 0xFFFF, 1, 0]);
  let script = [words(&[4, 0]), lang_sys].concat();
  let script_list = [words(&[1]), b"DFLT".to_vec(), words(&[8]), script].concat();
  let feature = words(&[0, 1, 0]);
  let feature_list = [words(&[1]), BACKWARD.to_vec(), words(&[8]), feature].concat();
  let two_ems_back = -2 * i16::try_from(UNITS_PER_EM).expect("fits i16");
  let single_position = [
    words(&[1, 8, X_ADVANCE]),
    two_ems_back.to_be_bytes().to_vec(),
    words(&[1, 1, EDGE]),
  ]
  .concat();
  let lookup = [words(&[SINGLE_ADJUSTMENT, 0, 1, 8]), single_position].concat();
  let lookup_list = [words(&[1, 4]), lookup].concat();
  let feature_at = HEADER_LEN + u16::try_from(script_list.len()).expect("a small table");
  let lookup_at = feature_at + u16::try_from(feature_list.len()).expect("a small table");
  [
    words(&[1, 0, HEADER_LEN, feature_at, lookup_at]),
    script_list,
    feature_list,
    lookup_list,
  ]
  .concat()
}

fn words(values: &[u16]) -> Vec<u8> {
  values
    .iter()
    .flat_map(|value| value.to_be_bytes())
    .collect()
}

fn longs(values: &[u32]) -> Vec<u8> {
  values
    .iter()
    .flat_map(|value| value.to_be_bytes())
    .collect()
}

fn checksum(data: &[u8]) -> u32 {
  data.chunks(4).fold(0_u32, |sum, chunk| {
    let mut word = [0; 4];
    word[..chunk.len()].copy_from_slice(chunk);
    sum.wrapping_add(u32::from_be_bytes(word))
  })
}

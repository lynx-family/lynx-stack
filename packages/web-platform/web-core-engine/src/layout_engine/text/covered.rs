// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The characters `TextContext::cover` has nothing to do for, kept per family
//! list and attributes.
//!
//! `cover` runs before every shaping, and most of what it costs a short text
//! is resolving the families and querying their fonts, not the characters.
//! What it finds for one character depends only on the span's family list and
//! attributes and on the fonts of the context, whose every change raises
//! `TextContext::generation`. So a character once found covered, or in need of
//! no glyph, is noted here, and a span of noted characters alone is answered
//! from the notes. A missing character is never noted: its span takes the
//! whole path each time, which is what raises the requests and the waits.
//!
//! A character that may present as an emoji is not noted either, because an
//! emoji is covered per cluster and not per character.
//!
//! Notes are bits in blocks of 256 code points, sorted by code point. A page
//! has few pairs of a family list and attributes, so they are a list searched
//! from its start; past `LISTS` of them all are dropped.

use parley::FontFamily;
use parley::fontique::Attributes;

const LISTS: usize = 16;

type Block = (u32, [u64; 4]);

struct Notes {
  family: FontFamily<'static>,
  attributes: Attributes,
  blocks: Vec<Block>,
}

#[derive(Default)]
pub(super) struct Covered {
  generation: u64,
  lists: Vec<Notes>,
}

const fn place(ch: char) -> (u32, usize, u64) {
  let code = ch as u32;
  (code >> 8, (code >> 6 & 3) as usize, 1 << (code & 63))
}

fn same_family(one: &FontFamily<'_>, other: &FontFamily<'_>) -> bool {
  match (one, other) {
    (FontFamily::Source(one), FontFamily::Source(other)) => one == other,
    (FontFamily::Single(one), FontFamily::Single(other)) => one == other,
    (FontFamily::List(one), FontFamily::List(other)) => one[..] == other[..],
    _ => false,
  }
}

impl Covered {
  pub(super) fn holds(
    &mut self,
    generation: u64,
    family: &FontFamily<'_>,
    attributes: Attributes,
    span: &str,
  ) -> bool {
    if self.generation != generation {
      self.generation = generation;
      self.lists.clear();
    }
    let Some(notes) = self.find(family, attributes) else {
      return false;
    };
    let blocks = &self.lists[notes].blocks;
    let mut current: Option<&Block> = None;
    span.chars().all(|ch| {
      let (block, word, bit) = place(ch);
      if current.is_none_or(|(known, _)| *known != block) {
        current = blocks
          .binary_search_by_key(&block, |(known, _)| *known)
          .ok()
          .map(|at| &blocks[at]);
      }
      current.is_some_and(|(_, bits)| bits[word] & bit != 0)
    })
  }

  pub(super) fn list(&mut self, family: &FontFamily<'_>, attributes: Attributes) -> usize {
    if let Some(found) = self.find(family, attributes) {
      return found;
    }
    if self.lists.len() == LISTS {
      self.lists.clear();
    }
    self.lists.push(Notes {
      family: family.clone().into_owned(),
      attributes,
      blocks: Vec::new(),
    });
    self.lists.len() - 1
  }

  pub(super) fn note(&mut self, list: usize, ch: char) {
    let (block, word, bit) = place(ch);
    let blocks = &mut self.lists[list].blocks;
    let at = blocks
      .binary_search_by_key(&block, |(known, _)| *known)
      .unwrap_or_else(|at| {
        blocks.insert(at, (block, [0; 4]));
        at
      });
    blocks[at].1[word] |= bit;
  }

  fn find(&self, family: &FontFamily<'_>, attributes: Attributes) -> Option<usize> {
    self
      .lists
      .iter()
      .position(|notes| notes.attributes == attributes && same_family(&notes.family, family))
  }
}

#[cfg(test)]
mod tests {
  use parley::FontWeight;

  use super::*;

  fn note(covered: &mut Covered, family: &FontFamily<'_>, attributes: Attributes, text: &str) {
    let list = covered.list(family, attributes);
    for ch in text.chars() {
      covered.note(list, ch);
    }
  }

  #[test]
  fn a_note_holds_for_its_family_attributes_and_generation() {
    let mut covered = Covered::default();
    let (ahem, other) = (FontFamily::named("Ahem"), FontFamily::named("Other"));
    let regular = Attributes::default();
    let bold = Attributes {
      weight: FontWeight::BOLD,
      ..regular
    };
    assert!(!covered.holds(1, &ahem, regular, "a"));
    note(&mut covered, &ahem, regular, "\u{1F600}漢bāa");
    assert!(covered.holds(1, &ahem, regular, "ab漢ā漢\u{1F600}"));
    assert!(!covered.holds(1, &ahem, regular, "abc"));
    assert!(!covered.holds(1, &ahem, regular, "字"));
    assert!(!covered.holds(1, &ahem, bold, "a"));
    assert!(!covered.holds(1, &other, regular, "a"));
    assert!(!covered.holds(2, &ahem, regular, "a"));
    assert!(!covered.holds(1, &ahem, regular, "a"));
  }

  #[test]
  fn past_the_limit_every_list_is_dropped() {
    let mut covered = Covered::default();
    let family = FontFamily::named("Ahem");
    let of = |weight: usize| Attributes {
      weight: FontWeight::new(f32::from(u8::try_from(weight).expect("a small number"))),
      ..Attributes::default()
    };
    for weight in 0..=LISTS {
      note(&mut covered, &family, of(weight), "a");
    }
    assert!(!covered.holds(0, &family, of(0), "a"));
    assert!(covered.holds(0, &family, of(LISTS), "a"));
  }
}

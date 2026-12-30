// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The widths and metrics the host has answered.
//!
//! Widths are kept per font and string, metrics per font. Every paragraph of a
//! document shares them, and breaking a paragraph at another width asks the
//! host only for the strings that width is the first to need.
//!
//! [`Measures::prime`] takes every string a caller is about to read and asks
//! the host for the missing ones, in one call per font; [`Measures::advance`]
//! then reads them one at a time. A string that was not primed is measured by
//! itself, so priming decides only the number of calls.
//!
//! The strings of whole lines are seldom read again after the text changes, so
//! a font keeps two generations: when the recent one is full it becomes the
//! older one, and what is not read from there meanwhile is dropped at the next
//! turn. A font no paragraph refers to is dropped when their number has
//! doubled. Both bound the cache for a page whose text or font size changes
//! without end.
//!
//! A generation is full at [`GENERATION`] strings or [`GENERATION_BYTES`] of
//! text, whichever comes first. The answers to one batch go into one generation
//! whole, so the most one font description holds is 8,192 strings and 256 KiB of
//! text, and beyond that what the last batch of each generation brought.
//!
//! The maps are behind a `RefCell` because positions inside a run are measured
//! when a query asks for them, and a query reads the document.

use core::cell::RefCell;
use std::rc::Rc;

use rustc_hash::FxHashMap;
use slab::Slab;

use super::font::{FontDescription, FontMetrics, TextMeasurer, names_any};
use crate::layout_engine::text::paragraph::{Direction, RunStyle};

const GENERATION: usize = 4096;

const GENERATION_BYTES: usize = 128 << 10;

const FEWEST_FONTS: usize = 64;

#[derive(Debug, Clone)]
pub(in crate::layout_engine::text) struct FontRef {
  index: usize,
  _held: Rc<FontDescription>,
}

impl FontRef {
  pub(super) const fn is(&self, other: &Self) -> bool {
    self.index == other.index
  }
}

#[derive(Debug)]
pub(in crate::layout_engine::text) struct Measures {
  host: Box<dyn TextMeasurer>,
  fonts: RefCell<Fonts>,
}

#[derive(Debug)]
struct Fonts {
  by_description: FxHashMap<Rc<FontDescription>, usize>,
  entries: Slab<FontEntry>,
  sweep_at: usize,
}

#[derive(Debug, Default)]
struct Widths {
  advances: FxHashMap<Box<str>, f32>,
  bytes: usize,
}

impl Widths {
  fn insert(&mut self, string: Box<str>, advance: f32) {
    let bytes = string.len();
    if self.advances.insert(string, advance).is_none() {
      self.bytes += bytes;
    }
  }

  fn is_full(&self) -> bool {
    self.advances.len() >= GENERATION || self.bytes >= GENERATION_BYTES
  }
}

#[derive(Debug)]
struct FontEntry {
  description: Rc<FontDescription>,
  metrics: Option<FontMetrics>,
  recent: Widths,
  older: Widths,
}

impl FontEntry {
  fn known(&mut self, string: &str) -> Option<f32> {
    if let Some(&advance) = self.recent.advances.get(string) {
      return Some(advance);
    }
    let (string, advance) = self.older.advances.remove_entry(string)?;
    self.make_room();
    self.recent.insert(string, advance);
    Some(advance)
  }

  fn make_room(&mut self) {
    if self.recent.is_full() {
      self.older = core::mem::take(&mut self.recent);
    }
  }
}

impl Fonts {
  fn sweep(&mut self) {
    let by_description = &mut self.by_description;
    self.entries.retain(|_, entry| {
      let held = Rc::strong_count(&entry.description) > 2;
      if !held {
        by_description.remove(&entry.description);
      }
      held
    });
    self.sweep_at = (self.entries.len() * 2).max(FEWEST_FONTS);
  }
}

impl Measures {
  pub(in crate::layout_engine::text) fn new(host: Box<dyn TextMeasurer>) -> Self {
    Self {
      host,
      fonts: RefCell::new(Fonts {
        by_description: FxHashMap::default(),
        entries: Slab::new(),
        sweep_at: FEWEST_FONTS,
      }),
    }
  }

  pub(in crate::layout_engine::text) fn font(&self, description: FontDescription) -> FontRef {
    let mut fonts = self.fonts.borrow_mut();
    if let Some((description, &index)) = fonts.by_description.get_key_value(&description) {
      return FontRef {
        index,
        _held: Rc::clone(description),
      };
    }
    if fonts.entries.len() >= fonts.sweep_at {
      fonts.sweep();
    }
    let description = Rc::new(description);
    let index = fonts.entries.insert(FontEntry {
      description: Rc::clone(&description),
      metrics: None,
      recent: Widths::default(),
      older: Widths::default(),
    });
    fonts.by_description.insert(Rc::clone(&description), index);
    FontRef {
      index,
      _held: description,
    }
  }

  pub(in crate::layout_engine::text) fn metrics(&self, font: &FontRef) -> FontMetrics {
    let entry = &mut self.fonts.borrow_mut().entries[font.index];
    *entry
      .metrics
      .get_or_insert_with(|| self.host.metrics(&entry.description))
  }

  pub(in crate::layout_engine::text) fn metrics_of(&self, style: &RunStyle) -> FontMetrics {
    self.metrics(&self.font(FontDescription::of(style, Direction::Ltr)))
  }

  pub(in crate::layout_engine::text) fn advance_of(&self, style: &RunStyle, string: &str) -> f32 {
    self.advance(
      &self.font(FontDescription::of(style, Direction::Ltr)),
      string,
    )
  }

  pub(in crate::layout_engine::text) fn prime(&self, wanted: &mut Vec<(&FontRef, &str)>) {
    wanted.sort_by_key(|(font, _)| font.index);
    let mut fonts = self.fonts.borrow_mut();
    let mut missing: Vec<&str> = Vec::new();
    for group in wanted.chunk_by(|a, b| a.0.index == b.0.index) {
      let entry = &mut fonts.entries[group[0].0.index];
      entry.make_room();
      missing.clear();
      for &(_, string) in group {
        if !string.is_empty() && entry.known(string).is_none() {
          entry.recent.insert(string.into(), 0.0);
          missing.push(string);
        }
      }
      if missing.is_empty() {
        continue;
      }
      let mut advances = vec![0.0; missing.len()];
      self
        .host
        .advances(&entry.description, &missing, &mut advances);
      for (&string, advance) in missing.iter().zip(advances) {
        entry.recent.insert(string.into(), advance);
      }
    }
    wanted.clear();
  }

  pub(in crate::layout_engine::text) fn advance(&self, font: &FontRef, string: &str) -> f32 {
    if string.is_empty() {
      return 0.0;
    }
    let entry = &mut self.fonts.borrow_mut().entries[font.index];
    if let Some(advance) = entry.known(string) {
      return advance;
    }
    let mut advance = [0.0];
    self
      .host
      .advances(&entry.description, &[string], &mut advance);
    entry.make_room();
    entry.recent.insert(string.into(), advance[0]);
    advance[0]
  }

  pub(in crate::layout_engine::text) fn forget_fonts(&self, families: &[&str]) {
    for (_, entry) in &mut self.fonts.borrow_mut().entries {
      if families.is_empty() || names_any(&entry.description.family, families) {
        entry.metrics = None;
        entry.recent = Widths::default();
        entry.older = Widths::default();
      }
    }
  }
}

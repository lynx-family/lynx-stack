// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Measurers for tests and benchmarks, which answer from arithmetic.
//!
//! [`EmSquares`] has the metrics of the Ahem test font: every character that
//! has an advance is one em wide, 0.8 em is above the baseline and 0.2 em
//! below, and an "x" is 0.8 em high. A character has none when it needs no glyph and is not white space,
//! which is where a font that has the character draws nothing.
//!
//! [`Kerned`] has characters of different widths and moves one pair of them,
//! next to each other or on two sides of a space, so that a string is not as
//! wide as its parts. A layout that adds up the widths of words, or that
//! places a character after the sum of those before it, gives other numbers
//! than one that measures.
//!
//! [`Counted`] counts what a measurer is asked, for the tests of how often
//! that is.

use core::cell::Cell;
use std::rc::Rc;

use super::font::{FontDescription, FontMetrics, TextMeasurer};
use crate::layout_engine::text::context::needs_no_glyph;

const ASCENT: f32 = 0.8;

const DESCENT: f32 = 0.2;

const X_HEIGHT: f32 = 0.8;

fn has_advance(character: char) -> bool {
  matches!(character, ' ' | '\u{A0}' | '\u{3000}') || !needs_no_glyph(character)
}

fn em_metrics(font: &FontDescription) -> FontMetrics {
  FontMetrics {
    ascent: ASCENT * font.size,
    descent: DESCENT * font.size,
    x_height: X_HEIGHT * font.size,
  }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct EmSquares;

impl TextMeasurer for EmSquares {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    for (string, advance) in strings.iter().zip(advances) {
      *advance = string
        .chars()
        .filter(|&character| has_advance(character))
        .map(|_| font.size + font.letter_spacing)
        .sum();
    }
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    em_metrics(font)
  }
}

#[derive(Debug, Clone, Copy)]
pub struct Kerned {
  pub before: char,
  pub after: char,
  pub ems: f32,
}

impl Kerned {
  fn width(character: char) -> f32 {
    match character {
      _ if !has_advance(character) => 0.0,
      ' ' | 'i' | 'l' => 0.25,
      'm' | 'w' => 1.0,
      _ => 0.5,
    }
  }

  fn ems(self, string: &str) -> f32 {
    let mut ems = 0.0;
    let mut previous = [None; 2];
    for character in string.chars() {
      ems += Self::width(character);
      let moved = match previous {
        [_, Some(last)] if last == self.before => true,
        [Some(first), Some(' ')] => first == self.before,
        _ => false,
      };
      if moved && character == self.after {
        ems += self.ems;
      }
      previous = [previous[1], Some(character)];
    }
    ems
  }
}

impl TextMeasurer for Kerned {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    for (string, advance) in strings.iter().zip(advances) {
      let spaced = string
        .chars()
        .filter(|&character| has_advance(character))
        .map(|_| font.letter_spacing)
        .sum::<f32>();
      *advance = self.ems(string).mul_add(font.size, spaced);
    }
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    em_metrics(font)
  }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Asked {
  pub calls: usize,
  pub strings: usize,
  pub bytes: usize,
  pub metrics: usize,
}

#[derive(Debug)]
pub struct Counted<M> {
  measurer: M,
  asked: Rc<Cell<Asked>>,
}

impl<M> Counted<M> {
  pub fn new(measurer: M) -> (Self, Rc<Cell<Asked>>) {
    let asked = Rc::new(Cell::new(Asked::default()));
    let counted = Self {
      measurer,
      asked: Rc::clone(&asked),
    };
    (counted, asked)
  }
}

impl<M: TextMeasurer> TextMeasurer for Counted<M> {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    let mut asked = self.asked.get();
    asked.calls += 1;
    asked.strings += strings.len();
    asked.bytes += strings.iter().map(|string| string.len()).sum::<usize>();
    self.asked.set(asked);
    self.measurer.advances(font, strings, advances);
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    let mut asked = self.asked.get();
    asked.metrics += 1;
    self.asked.set(asked);
    self.measurer.metrics(font)
  }
}

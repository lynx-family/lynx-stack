// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The compiled cards of `web-core-e2e`, for the tests.
//!
//! A test reads its card when it runs, so the crate's tests compile in a
//! checkout where the cards are not built, as `cargo clippy --tests` needs. The
//! page takes a bundle apart before the engine sees it; `split` stands in for it
//! here. `rule` makes the rules of a sheet that no card has.
//!
//! `TestFonts` stands in for the browser's fonts: every character is one em
//! wide, but in the family `Card`, whose size a test sets as if its file had
//! loaded. It records what the engine tells it, and the first measuring after
//! that.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use web_core_engine::layout_engine::text::measured::EmSquares;
use web_core_engine::link::{
  DeclaredFontFace, FontDescription, FontFaceId, FontMetrics, TextMeasurer, ToCss,
};
use web_core_style_info::css_property::{
  CSSProperty, CSSPropertyEnum, ParsedDeclaration, ValueToken,
};
use web_core_style_info::raw_style_info::{
  DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, Rule, RulePrelude, RuleType, Selector,
};

use web_core_engine::lynx::page::PageConfig;

use crate::bundle::web::BundleSections;
use crate::engine::{FontHost, source_text};

#[derive(Clone, Debug)]
pub(crate) struct TestFonts {
  card: Rc<Cell<f32>>,
  seen: Rc<RefCell<Vec<String>>>,
}

impl Default for TestFonts {
  fn default() -> Self {
    Self {
      card: Rc::new(Cell::new(1.0)),
      seen: Rc::default(),
    }
  }
}

impl TestFonts {
  pub(crate) fn load_card(&self, ems: f32) {
    self.card.set(ems);
  }

  pub(crate) fn take_seen(&self) -> Vec<String> {
    self.seen.take()
  }

  fn see(&self, what: String) {
    let mut seen = self.seen.borrow_mut();
    if seen.last() != Some(&what) {
      seen.push(what);
    }
  }

  fn drawn(&self, font: &FontDescription) -> FontDescription {
    let mut font = font.clone();
    if font.family.to_css_string().starts_with("Card") {
      font.size *= self.card.get();
    }
    font
  }
}

impl TextMeasurer for TestFonts {
  fn advances(&self, font: &FontDescription, strings: &[&str], advances: &mut [f32]) {
    self.see("measure".to_owned());
    EmSquares.advances(&self.drawn(font), strings, advances);
  }

  fn metrics(&self, font: &FontDescription) -> FontMetrics {
    self.see("measure".to_owned());
    EmSquares.metrics(&self.drawn(font))
  }
}

impl FontHost for TestFonts {
  fn measurer(&self) -> Box<dyn TextMeasurer> {
    Box::new(self.clone())
  }

  fn declare(&self, face: &DeclaredFontFace) {
    self.see(format!(
      "declare {} {} {}",
      face.id.number(),
      face.family,
      source_text(&face.sources)
    ));
  }

  fn remove(&self, face: FontFaceId) {
    self.see(format!("remove {}", face.number()));
  }
}

pub(crate) fn sections(name: &str) -> BundleSections {
  let path = format!(
    "{}/../web-core-e2e/dist/{name}.web.bundle",
    env!("CARGO_MANIFEST_DIR")
  );
  let page = std::fs::read(&path)
    .unwrap_or_else(|error| panic!("{path}: {error}; build the cards with `pnpm turbo build`"));
  split(&page)
}

fn parse_page_config(text: &str) -> PageConfig {
  let flag = |key: &str| {
    let pattern = format!("\"{key}\"");
    let Some(at) = text.find(&pattern) else {
      return false;
    };
    let rest = text[at + pattern.len()..].trim_start();
    let Some(rest) = rest.strip_prefix(':') else {
      return false;
    };
    rest.trim_start().starts_with("\"true\"")
  };
  PageConfig {
    default_display_linear: flag("defaultDisplayLinear"),
    default_overflow_visible: flag("defaultOverflowVisible"),
    enable_css_selector: flag("enableCSSSelector"),
    enable_css_inheritance: flag("enableCSSInheritance"),
  }
}

fn split(bundle: &[u8]) -> BundleSections {
  let number =
    |bytes: &[u8]| u32::from_le_bytes(bytes[..4].try_into().expect("four bytes of a header"));
  assert!(bundle.starts_with(b"SDRAWROF"), "a web bundle");
  let mut sections = BundleSections {
    config: PageConfig {
      default_display_linear: false,
      default_overflow_visible: false,
      enable_css_selector: false,
      enable_css_inheritance: false,
    },
    ..BundleSections::default()
  };
  let mut rest = &bundle[12..];
  while !rest.is_empty() {
    let (label, length) = (number(rest), number(&rest[4..]) as usize);
    let content = rest[8..8 + length].to_vec();
    rest = &rest[8 + length..];
    match label {
      1 | 3 | 4 => {}
      2 => sections.style_info = Some(content),
      6 => {
        let units = content.as_chunks::<2>().0.iter();
        let text: String = char::decode_utf16(units.map(|unit| u16::from_le_bytes(*unit)))
          .collect::<Result<_, _>>()
          .expect("a JSON text");
        sections.config = parse_page_config(&text);
      }
      7 => sections.custom_sections_style_info = Some(content),
      _ => panic!("section {label} is in no fixture"),
    }
  }
  sections
}

pub(crate) fn rule(
  rule_type: RuleType,
  selector_type: OneSimpleSelectorType,
  selector: &str,
  declarations: &[(CSSPropertyEnum, u8, &str)],
  nested_rules: Vec<Rule>,
) -> Rule {
  Rule {
    rule_type,
    prelude: RulePrelude {
      selector_list: vec![Selector {
        simple_selectors: vec![OneSimpleSelector {
          selector_type,
          value: selector.to_owned(),
        }],
      }],
    },
    declaration_block: DeclarationBlock {
      declarations: declarations
        .iter()
        .map(|&(id, token_type, value)| ParsedDeclaration {
          property_id: CSSProperty {
            id,
            unknown_name: None,
          },
          value_token_list: vec![ValueToken {
            token_type,
            value: value.to_owned(),
          }],
          is_important: false,
        })
        .collect(),
    },
    nested_rules,
  }
}

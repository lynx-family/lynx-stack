// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The compiled cards of `web-core-wasm-fixtures`, for the tests.
//!
//! A test reads its card when it runs, so the crate's tests compile in a
//! checkout where the cards are not built, as `cargo clippy --tests` needs. The
//! page takes a bundle apart before the engine sees it; `split` stands in for it
//! here. `rule` makes the rules of a sheet that no card has.

use web_core_style_info::css_property::{
  CSSProperty, CSSPropertyEnum, ParsedDeclaration, ValueToken,
};
use web_core_style_info::raw_style_info::{
  DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, Rule, RulePrelude, RuleType, Selector,
};

use crate::bundle::web::BundleSections;

pub(crate) fn sections(name: &str) -> BundleSections {
  let path = format!(
    "{}/../web-core-wasm-fixtures/dist/{name}/{name}.web-{name}.bundle",
    env!("CARGO_MANIFEST_DIR")
  );
  let page = std::fs::read(&path).unwrap_or_else(|error| {
    panic!(
      "{path}: {error}; build the cards with \
       `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures`"
    )
  });
  split(&page)
}

fn split(bundle: &[u8]) -> BundleSections {
  let number =
    |bytes: &[u8]| u32::from_le_bytes(bytes[..4].try_into().expect("four bytes of a header"));
  assert!(bundle.starts_with(b"SDRAWROF"), "a web bundle");
  let mut sections = BundleSections::default();
  let mut rest = &bundle[12..];
  while !rest.is_empty() {
    let (label, length) = (number(rest), number(&rest[4..]) as usize);
    let content = rest[8..8 + length].to_vec();
    rest = &rest[8 + length..];
    match label {
      1 => {}
      2 => sections.style_info = Some(content),
      3 => sections.lepus_code = Some(content),
      4 => sections.custom_sections = Some(content),
      6 => {
        let units = content.as_chunks::<2>().0.iter();
        let text = char::decode_utf16(units.map(|unit| u16::from_le_bytes(*unit)));
        sections.config = Some(text.collect::<Result<_, _>>().expect("a JSON text"));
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

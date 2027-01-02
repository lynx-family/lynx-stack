// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests decoding the style sections of real `.web.bundle` files produced by
//! the package `web-core-e2e`.

use web_core_engine::lynx::page::{PreparsedRule, PreparsedStyleSheet};
use web_core_style_info::css_property::ParsedDeclaration;
use web_core_style_info::raw_style_info::{
  DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, RawStyleInfo, Rule, RulePrelude,
  RuleType, Selector,
};
use web_core_style_info::raw_style_info_map::RawStyleInfoMap;
use web_core_style_info::validation::{CheckError, MAX_RULE_DEPTH};

use super::{DecodeError, DecodedStyleSections, decode_styles};
use crate::bundle::web::BundleSections;
use crate::fixtures;

fn decode(sections: &BundleSections) -> Result<DecodedStyleSections, DecodeError> {
  decode_styles(
    sections.style_info.as_deref(),
    sections.custom_sections_style_info.as_deref(),
  )
}

fn style_rules(sheet: &PreparsedStyleSheet) -> Vec<(&str, Vec<String>)> {
  sheet
    .rules
    .iter()
    .map(|rule| match rule {
      PreparsedRule::Style {
        selectors,
        declarations,
      } => (
        selectors.as_str(),
        declarations
          .iter()
          .map(|d| {
            assert!(!d.important, "Lynx never emits !important");
            format!("{}:{}", d.property, d.value)
          })
          .collect(),
      ),
      other => panic!("a style rule, not {other:?}"),
    })
    .collect()
}

#[test]
fn decodes_card_with_css() {
  let sections = fixtures::sections("basic-class-selector");
  let decoded = decode(&sections).unwrap();

  assert_eq!(
    style_rules(decoded.style_sheet.as_ref().unwrap()),
    [(
      ".basic",
      vec![
        "background-color:pink".to_owned(),
        "height:100px".to_owned(),
        "width:100px".to_owned()
      ]
    )]
  );
}

#[test]
fn decodes_card_with_empty_style_info() {
  let decoded = decode(&fixtures::sections("basic-bindtap")).unwrap();
  assert_eq!(decoded.style_sheet.unwrap().rules, []);
}

#[test]
fn decodes_large_style_info() {
  let decoded = decode(&fixtures::sections("basic-performance-large-css")).unwrap();

  let sheet = decoded.style_sheet.unwrap();
  assert!(
    sheet.rules.len() > 100,
    "expected a large stylesheet, got {} rules",
    sheet.rules.len()
  );
  for rule in &sheet.rules {
    let PreparsedRule::Style { declarations, .. } = rule else {
      continue;
    };
    for declaration in declarations {
      assert_ne!(declaration.property, "");
      assert_ne!(declaration.value, "");
    }
  }
}

#[test]
fn an_absent_section_leaves_its_part_empty() {
  let decoded = decode(&BundleSections::default()).unwrap();
  assert!(decoded.style_sheet.is_none());
  assert!(decoded.named_style_sheets.is_empty());
}

#[test]
fn decodes_css_custom_sections_into_named_style_sheets() {
  let decoded = decode(&fixtures::sections("config-css-custom-sections")).unwrap();

  let sheets = &decoded.named_style_sheets;
  assert_eq!(
    sheets.keys().map(String::as_str).collect::<Vec<_>>(),
    ["A &/中", "CSS"]
  );
  assert_eq!(
    style_rules(&sheets["CSS"]),
    [(
      ".from-css-section",
      vec!["width:80px".to_owned(), "background-color:blue".to_owned()]
    )]
  );
  assert_eq!(
    style_rules(&sheets["A &/中"]),
    [(
      ".from-named-section",
      vec![
        "height:40px".to_owned(),
        "background-color:green".to_owned()
      ]
    )]
  );
  assert_eq!(
    style_rules(decoded.style_sheet.as_ref().unwrap())[0].0,
    ".page"
  );
}

#[test]
fn rejects_corrupt_style_sections() {
  let sections = fixtures::sections("config-css-custom-sections");
  let corrupt = |bytes: &Option<Vec<u8>>| {
    let mut bytes = bytes.clone().unwrap();
    let end = bytes.len();
    bytes[end - 16..].fill(0xFF);
    Some(bytes)
  };
  let err = decode(&BundleSections {
    custom_sections_style_info: corrupt(&sections.custom_sections_style_info),
    ..sections.clone()
  })
  .unwrap_err();
  assert!(
    matches!(err, DecodeError::CustomSectionsStyleInfo(_)),
    "{err}"
  );
  let err = decode(&BundleSections {
    style_info: corrupt(&sections.style_info),
    ..sections
  })
  .unwrap_err();
  assert!(matches!(err, DecodeError::StyleInfo(_)), "{err}");
}

fn rule(value: &str, nested_rules: Vec<Rule>) -> Rule {
  Rule {
    rule_type: RuleType::Declaration,
    prelude: RulePrelude {
      selector_list: vec![Selector {
        simple_selectors: vec![OneSimpleSelector {
          selector_type: OneSimpleSelectorType::ClassSelector,
          value: "a".to_owned(),
        }],
      }],
    },
    declaration_block: DeclarationBlock {
      declarations: vec![ParsedDeclaration::new("color".to_owned(), value.to_owned())],
    },
    nested_rules,
  }
}

fn style_info(rule: Rule) -> RawStyleInfo {
  let mut style_info = RawStyleInfo::default();
  style_info.push_rule(0, rule);
  style_info
}

#[test]
fn a_section_over_one_mebibyte_decodes() {
  let value = "x".repeat(2 * 1024 * 1024);
  let bytes = style_info(rule(&value, vec![]))
    .to_bytes()
    .unwrap()
    .to_vec();
  assert!(bytes.len() > 1 << 20);
  let decoded = decode(&BundleSections {
    style_info: Some(bytes),
    ..BundleSections::default()
  })
  .expect("a large section is not refused");
  assert_eq!(
    style_rules(&decoded.style_sheet.unwrap()),
    [(".a", vec![format!("color:{value}")])]
  );
}

#[test]
fn both_style_sections_keep_the_rule_depth_limit() {
  let nested = |depth: usize| {
    let mut deepest = rule("red", vec![]);
    for _ in 1..depth {
      deepest = rule("red", vec![deepest]);
    }
    style_info(deepest)
  };
  let sheet = |depth| BundleSections {
    style_info: Some(nested(depth).to_bytes().unwrap().to_vec()),
    ..BundleSections::default()
  };
  let named = |depth| {
    let mut map = RawStyleInfoMap::default();
    map.insert("CSS".to_owned(), nested(depth));
    BundleSections {
      custom_sections_style_info: Some(map.to_bytes().unwrap().to_vec()),
      ..BundleSections::default()
    }
  };
  assert!(decode(&sheet(MAX_RULE_DEPTH)).is_ok());
  assert!(decode(&named(MAX_RULE_DEPTH)).is_ok());
  assert!(matches!(
    decode(&sheet(MAX_RULE_DEPTH + 1)),
    Err(DecodeError::StyleInfo(CheckError::RuleNestingTooDeep))
  ));
  assert!(matches!(
    decode(&named(MAX_RULE_DEPTH + 1)),
    Err(DecodeError::CustomSectionsStyleInfo(
      CheckError::RuleNestingTooDeep
    ))
  ));
}

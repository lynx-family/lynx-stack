// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Tests decoding the sections of real `.web.bundle` files produced by the
//! package `web-core-wasm-fixtures`.

use web_core_engine::lynx::page::{PageConfig, PreparsedRule, PreparsedStyleSheet};
use web_core_style_info::css_property::ParsedDeclaration;
use web_core_style_info::raw_style_info::{
  DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, RawStyleInfo, Rule, RulePrelude,
  RuleType, Selector,
};
use web_core_style_info::raw_style_info_map::RawStyleInfoMap;
use web_core_style_info::validation::{CheckError, MAX_RULE_DEPTH};

use super::{BundleSections, DecodeError, WebTemplate, decode};
use crate::fixtures;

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
  let template = decode(&fixtures::sections("basic-class-selector")).unwrap();

  assert_eq!(template.config["cardType"], "react");
  assert_ne!(
    template.config.get("isLazy").and_then(|flag| flag.as_str()),
    Some("true")
  );
  assert_eq!(template.config["enableFiberArch"], "true");

  let root = &template.lepus_code["root"];
  assert!(root.contains("use strict"), "lepus root should be JS text");

  assert!(template.custom_sections.as_ref().unwrap().is_object());
  assert_eq!(
    style_rules(template.style_sheet.as_ref().unwrap()),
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
  let template = decode(&fixtures::sections("basic-bindtap")).unwrap();

  assert_eq!(template.config["cardType"], "react");
  assert_ne!(
    template.config.get("isLazy").and_then(|flag| flag.as_str()),
    Some("true")
  );
  assert!(template.lepus_code.contains_key("root"));
  assert_eq!(template.style_sheet.unwrap().rules, []);
}

#[test]
fn decodes_large_style_info() {
  let template = decode(&fixtures::sections("basic-performance-large-css")).unwrap();

  let sheet = template.style_sheet.unwrap();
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
  let template = decode(&BundleSections::default()).unwrap();
  assert!(template.config.is_empty());
  assert!(template.lepus_code.is_empty());
  assert!(template.custom_sections.is_none());
  assert!(template.style_sheet.is_none());
  assert!(template.named_style_sheets.is_empty());
}

#[test]
fn rejects_a_truncated_string_map() {
  let mut sections = fixtures::sections("basic-class-selector");
  let lepus_code = sections.lepus_code.as_mut().unwrap();
  lepus_code.truncate(lepus_code.len() - 100);
  let err = decode(&sections).unwrap_err();
  assert!(matches!(err, DecodeError::UnexpectedEof { .. }), "{err}");
}

#[test]
fn rejects_a_configuration_that_is_no_object() {
  for (config, json) in [("[]", true), ("{", false)] {
    let err = decode(&BundleSections {
      config: Some(config.to_owned()),
      ..BundleSections::default()
    })
    .unwrap_err();
    assert_eq!(
      matches!(err, DecodeError::InvalidSection { .. }),
      json,
      "{err}"
    );
  }
}

#[test]
fn decodes_css_custom_sections_into_named_style_sheets() {
  let template = decode(&fixtures::sections("css-custom-sections")).unwrap();

  let sheets = &template.named_style_sheets;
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

  let sections = template
    .custom_sections
    .as_ref()
    .unwrap()
    .as_object()
    .unwrap();
  assert!(
    sections
      .values()
      .all(|section| section.get("encoding").and_then(|e| e.as_str()) != Some("CSS")),
    "a CSS section is no longer JSON: {sections:?}"
  );
  assert_eq!(
    style_rules(template.style_sheet.as_ref().unwrap())[0].0,
    ".page"
  );
}

#[test]
fn rejects_corrupt_style_sections() {
  let sections = fixtures::sections("css-custom-sections");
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
  let template = decode(&BundleSections {
    style_info: Some(bytes),
    ..BundleSections::default()
  })
  .expect("a large section is not refused");
  assert_eq!(
    style_rules(&template.style_sheet.unwrap()),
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

#[test]
fn a_page_flag_is_on_only_for_the_string_true() {
  let template = WebTemplate {
    config: serde_json::from_str(
      r#"{
                "enableCSSSelector": "true",
                "defaultDisplayLinear": "false",
                "enableCSSInheritance": "TRUE",
                "enableJSDataProcessor": true,
                "cardType": "react"
            }"#,
    )
    .expect("a JSON object"),
    ..WebTemplate::default()
  };
  assert_eq!(
    template.page_config(),
    PageConfig {
      default_display_linear: false,
      default_overflow_visible: false,
      enable_css_selector: true,
      enable_js_data_processor: false,
      enable_css_inheritance: false,
    }
  );
}

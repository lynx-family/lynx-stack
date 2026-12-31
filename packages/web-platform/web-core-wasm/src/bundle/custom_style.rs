// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Named stylesheets: the custom sections a compiler tagged `encoding: CSS`,
//! which a card loads by name through `__LoadStyleSheet`.
//!
//! Every shape a container carries them in is lowered here to the core
//! stylesheet vocabulary; no stylesheet text is synthesized or reparsed. The
//! legacy JSON descriptor inside the `CustomSections` section, where encoders
//! before lynx-stack#4138 left it, is kept so such bundles still load; it can
//! go once no supported bundle is built by an older encoder.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::Value;
use web_core_engine::lynx::page::{
  PreparsedDeclaration, PreparsedKeyframe, PreparsedRule, PreparsedStyleSheet,
};

use web_core_style_info::raw_style_info_map::ArchivedRawStyleInfoMap;

use crate::bundle::lower_style::to_preparsed_style_sheet;

const PLACEHOLDER_RECURSION_LIMIT: usize = 64;
const PLACEHOLDER_EXPANSION_LIMIT: usize = 1 << 20;

pub(crate) type NamedStyleSheets = BTreeMap<String, Arc<PreparsedStyleSheet>>;

pub(crate) fn named_style_sheets(
  custom_sections: Option<&Value>,
  style_infos: Option<&ArchivedRawStyleInfoMap>,
) -> NamedStyleSheets {
  let mut sheets = descriptor_style_sheets(custom_sections);
  for (name, style_info) in style_infos
    .into_iter()
    .flat_map(|map| map.name_to_style_info.iter())
  {
    sheets.insert(
      name.as_str().to_owned(),
      Arc::new(to_preparsed_style_sheet(style_info)),
    );
  }
  sheets
}

fn descriptor_style_sheets(custom_sections: Option<&Value>) -> NamedStyleSheets {
  custom_sections
    .and_then(Value::as_object)
    .into_iter()
    .flat_map(|sections| sections.iter())
    .filter(|(_, section)| section.get("encoding").and_then(Value::as_str) == Some("CSS"))
    .filter_map(|(name, section)| Some((name.clone(), Arc::new(decode(section.get("content")?)?))))
    .collect()
}

fn decode(content: &Value) -> Option<PreparsedStyleSheet> {
  let rules = content
    .get("ruleList")?
    .as_array()?
    .iter()
    .map(|rule| {
      Some(match rule.get("type")?.as_str()? {
        "StyleRule" => PreparsedRule::Style {
          selectors: rule.get("selectorText")?.get("value")?.as_str()?.to_owned(),
          declarations: declarations(rule)?,
        },
        "FontFaceRule" => PreparsedRule::FontFace {
          descriptors: declarations(rule)?
            .into_iter()
            .fold(String::new(), |mut text, d| {
              text.push_str(&d.property);
              text.push(':');
              text.push_str(&d.value);
              if d.important {
                text.push_str(" !important");
              }
              text.push(';');
              text
            }),
        },
        "KeyframesRule" => PreparsedRule::Keyframes {
          name: rule.get("name")?.get("value")?.as_str()?.to_owned(),
          keyframes: rule
            .get("styles")?
            .as_array()?
            .iter()
            .map(|frame| {
              Some(PreparsedKeyframe {
                selector: frame.get("keyText")?.get("value")?.as_str()?.to_owned(),
                declarations: declarations(frame)?,
              })
            })
            .collect::<Option<_>>()?,
        },
        _ => return None,
      })
    })
    .collect::<Option<Vec<_>>>()?;
  Some(PreparsedStyleSheet { rules })
}

fn declarations(rule: &Value) -> Option<Vec<PreparsedDeclaration>> {
  let mut result = rule
    .get("style")?
    .as_array()?
    .iter()
    .map(|decl| {
      let property = decl.get("name")?.as_str()?.to_owned();
      let value = decl.get("value")?.as_str()?;
      let value = if decl.get("type").and_then(Value::as_str) == Some("css_var") {
        let defaults = decl
          .get("defaultValueMap")
          .and_then(Value::as_object)
          .into_iter()
          .flat_map(|map| map.iter())
          .map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
          .collect::<Option<BTreeMap<_, _>>>()?;
        restore_placeholders(value, &defaults)?
      } else {
        value.to_owned()
      };
      Some(declaration(property, &value))
    })
    .collect::<Option<Vec<_>>>()?;
  if let Some(variables) = rule.get("variables") {
    for (property, value) in variables.as_object()? {
      result.push(declaration(property.clone(), value.as_str()?));
    }
  }
  Some(result)
}

fn restore_placeholders(source: &str, defaults: &BTreeMap<String, String>) -> Option<String> {
  let mut budget = PLACEHOLDER_EXPANSION_LIMIT;
  expand_placeholders(source, defaults, 0, &mut budget)
}

fn append_expansion(output: &mut String, text: &str, budget: &mut usize) -> Option<()> {
  *budget = budget.checked_sub(text.len())?;
  output.push_str(text);
  Some(())
}

fn expand_placeholders(
  source: &str,
  defaults: &BTreeMap<String, String>,
  depth: usize,
  budget: &mut usize,
) -> Option<String> {
  if depth >= PLACEHOLDER_RECURSION_LIMIT {
    return None;
  }
  let mut output = String::with_capacity(source.len().min(*budget));
  let mut rest = source;
  while let Some(start) = rest.find("{{--") {
    append_expansion(&mut output, &rest[..start], budget)?;
    let placeholder = &rest[start + 2..];
    let Some(end) = placeholder.find("}}") else {
      append_expansion(&mut output, &rest[start..], budget)?;
      return Some(output);
    };
    let name = &placeholder[..end];
    if name.contains('}') {
      append_expansion(&mut output, &rest[start..start + 2 + end + 2], budget)?;
    } else if let Some(fallback) = defaults.get(name).filter(|value| !value.is_empty()) {
      let fallback = expand_placeholders(fallback, defaults, depth + 1, budget)?;
      append_expansion(&mut output, "var(", budget)?;
      append_expansion(&mut output, name, budget)?;
      append_expansion(&mut output, ", ", budget)?;
      append_expansion(&mut output, &fallback, budget)?;
      append_expansion(&mut output, ")", budget)?;
    } else {
      append_expansion(&mut output, "var(", budget)?;
      append_expansion(&mut output, name, budget)?;
      append_expansion(&mut output, ")", budget)?;
    }
    rest = &placeholder[end + 2..];
  }
  append_expansion(&mut output, rest, budget)?;
  Some(output)
}

fn declaration(property: String, source: &str) -> PreparsedDeclaration {
  let mut parser = cssparser::Parser::new(source);
  let mut end = source.len();
  let mut important = false;
  while !parser.is_exhausted() {
    let start = parser.position();
    if parser.try_parse(cssparser::parse_important).is_ok() && parser.is_exhausted() {
      end = start.byte_index();
      important = true;
      break;
    }
    match parser.next_including_whitespace_and_comments() {
      Ok(
        cssparser::Token::Function(_)
        | cssparser::Token::ParenthesisBlock
        | cssparser::Token::SquareBracketBlock
        | cssparser::Token::CurlyBracketBlock,
      ) => {
        let _ = parser.parse_nested_block::<_, (), ()>(|nested| {
          while nested.next().is_ok() {}
          Ok(())
        });
      }
      Err(_) => break,
      _ => {}
    }
  }
  PreparsedDeclaration {
    property: property.into(),
    value: source[..end].trim().to_owned(),
    important,
  }
}

#[cfg(test)]
mod tests {
  use serde_json::json;

  use super::*;
  use web_core_style_info::raw_style_info::{
    DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, RawStyleInfo, Rule, RulePrelude,
    RuleType, Selector,
  };
  use web_core_style_info::raw_style_info_map::RawStyleInfoMap;
  use web_core_style_info::validation::{AlignedSection, check_style_info_map};

  fn class_rule_info(class: &str) -> RawStyleInfo {
    let mut style_info = RawStyleInfo::default();
    style_info.push_rule(
      0,
      Rule {
        rule_type: RuleType::Declaration,
        prelude: RulePrelude {
          selector_list: vec![Selector {
            simple_selectors: vec![OneSimpleSelector {
              selector_type: OneSimpleSelectorType::ClassSelector,
              value: class.to_owned(),
            }],
          }],
        },
        declaration_block: DeclarationBlock {
          declarations: vec![],
        },
        nested_rules: vec![],
      },
    );
    style_info
  }

  fn selectors(sheet: &PreparsedStyleSheet) -> Vec<&str> {
    sheet
      .rules
      .iter()
      .map(|rule| match rule {
        PreparsedRule::Style { selectors, .. } => selectors.as_str(),
        other => panic!("a style rule, not {other:?}"),
      })
      .collect()
  }

  #[test]
  fn the_style_info_map_wins_over_a_legacy_descriptor_of_the_same_name() {
    let custom_sections = json!({
      "CSS": {"encoding": "CSS", "content": {"ruleList": [
          {"type": "StyleRule", "selectorText": {"value": ".legacy"}, "style": []}
      ]}},
      "legacy-only": {"encoding": "CSS", "content": {"ruleList": [
          {"type": "StyleRule", "selectorText": {"value": ".old"}, "style": []}
      ]}},
      "background": {"content": "void 0"},
    });
    let mut map = RawStyleInfoMap::default();
    map.insert("CSS".to_owned(), class_rule_info("current"));
    map.insert("A &/中".to_owned(), class_rule_info("named"));
    let section = AlignedSection::new(&map.to_bytes().unwrap());
    let sheets = named_style_sheets(
      Some(&custom_sections),
      Some(check_style_info_map(&section).unwrap()),
    );
    assert_eq!(
      sheets.keys().map(String::as_str).collect::<Vec<_>>(),
      ["A &/中", "CSS", "legacy-only"]
    );
    assert_eq!(selectors(&sheets["CSS"]), [".current"]);
    assert_eq!(selectors(&sheets["A &/中"]), [".named"]);
    assert_eq!(selectors(&sheets["legacy-only"]), [".old"]);
  }

  #[test]
  fn compiler_variables_keep_fallbacks_and_token_level_importance() {
    let sheet = decode(&json!({"ruleList":[{
            "type":"StyleRule", "selectorText":{"value":".box"},
            "variables":{"--size":"12px !important"},
            "style":[
                {"name":"width", "type":"css_var", "value":"calc({{--size}} * 2) !/**/IMPORTANT /*tail*/",
                 "defaultValueMap":{"--size":"{{--fallback}}", "--fallback":"10px"}},
                {"name":"content", "value":"\"!important\""},
                {"name":"height", "value":"var(--x, !important)"}
            ]
        }]})).unwrap();
    let PreparsedRule::Style { declarations, .. } = &sheet.rules[0] else {
      panic!("style");
    };
    assert_eq!(
      declarations[0],
      PreparsedDeclaration {
        property: "width".into(),
        value: "calc(var(--size, var(--fallback, 10px)) * 2)".into(),
        important: true,
      }
    );
    assert_eq!(declarations[1].value, "\"!important\"");
    assert!(!declarations[1].important);
    assert!(!declarations[2].important);
    assert_eq!(
      declarations[3],
      PreparsedDeclaration {
        property: "--size".into(),
        value: "12px".into(),
        important: true,
      }
    );
  }

  #[test]
  fn an_empty_default_value_is_no_fallback() {
    let defaults = [("--size", "{{--none}}"), ("--none", "")]
      .map(|(name, value)| (name.to_owned(), value.to_owned()))
      .into();
    assert_eq!(
      restore_placeholders("{{--none}} {{--size}}", &defaults).as_deref(),
      Some("var(--none) var(--size, var(--none))")
    );
  }

  #[test]
  fn exponential_fallback_expansion_is_refused() {
    let mut defaults = BTreeMap::new();
    for i in 0..30 {
      defaults.insert(
        format!("--v{i}"),
        format!("{{{{--v{}}}}}{{{{--v{}}}}}", i + 1, i + 1),
      );
    }
    defaults.insert("--v30".to_owned(), "red".to_owned());
    assert!(restore_placeholders("{{--v0}}", &defaults).is_none());
  }

  #[test]
  fn keyframes_and_font_descriptors_preserve_their_separate_grammars() {
    let sheet = decode(&json!({"ruleList":[
            {"type":"KeyframesRule", "name":{"value":"pulse"}, "styles":[
                {"keyText":{"value":"from,50%"}, "variables":{}, "style":[{"name":"opacity", "value":"0.5"}]}
            ]},
            {"type":"FontFaceRule", "style":[
                {"name":"font-family", "value":"Demo"},
                {"name":"src", "value":"url(demo.woff2) !important"}
            ]}
        ]})).unwrap();
    let PreparsedRule::Keyframes { name, keyframes } = &sheet.rules[0] else {
      panic!("keyframes");
    };
    assert_eq!(name, "pulse");
    assert_eq!(keyframes[0].selector, "from,50%");
    assert_eq!(keyframes[0].declarations[0].value, "0.5");
    assert_eq!(
      sheet.rules[1],
      PreparsedRule::FontFace {
        descriptors: "font-family:Demo;src:url(demo.woff2) !important;".into(),
      }
    );
  }

  #[test]
  fn malformed_or_unsupported_sections_never_become_partially_loadable_sheets() {
    for input in [
      json!(null),
      json!({"ruleList":[{"type":"MediaRule"}]}),
      json!({"ruleList":[{"type":"StyleRule", "selectorText":{"value":".box"}, "style":{}}]}),
      json!({"ruleList":[{"type":"StyleRule", "selectorText":{"value":".box"}, "style":[], "variables":{"--x":2}}]}),
    ] {
      assert!(decode(&input).is_none(), "{input}");
    }
    assert_eq!(decode(&json!({"ruleList":[]})).unwrap().rules, []);
  }
}

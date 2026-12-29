// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Lowering a `StyleInfo` section, checked and read in place by
//! `web-core-style-info`, into the engine's pre-parsed stylesheet contract.
//!
//! The conversion produces no stylesheet text: each rule contributes its selector list and
//! its declarations, and the engine parses only those — never a re-serialized
//! sheet.
//!
//! Fragments are emitted imported before importing, so an importing
//! fragment's own rules win ties against the ones it imports; that is the
//! order web-core's TypeScript decoder used and what the C++ engine's
//! `ImportOtherFragment` means.
//!
//! Each style rule is scoped to match web-core's semantics, with a
//! zero-specificity `:where(...)` guard on the subject compound listing every
//! fragment that transitively imports the rule's fragment, itself included.
//! Scoping moves no rule in the cascade and changes no specificity. Only the
//! subject element's id is tested, as in web-core.
//!
//! Two deliberate compact-form improvements in the selector text, not the
//! matching:
//! - Where web-core repeats each selector once per importer with `:where([l-css-id="N"])`, this
//!   lowering emits each selector once with a single `:where([l-css-id="1"],[l-css-id="2"],...)` in
//!   ascending id order, avoiding K-way selector duplication in stylo's `SelectorMap` while keeping
//!   identical matching, zero specificity and cascade order.
//! - Where fragment 0 is among a rule's importers, web-core emits the unchanged selector *and*
//!   guarded copies; each guarded copy matches a subset of what the unchanged one matches, at the
//!   same specificity and cascade position, so only the unchanged selector is emitted here. Nothing
//!   reads the selector text back, so neither reduction changes any computed style.
//!
//! Nothing here reads `enableRemoveCSSScope`; web-core does not either.
//! `@keyframes` and `@font-face` stay global, as web-core emits them verbatim.
//!
//! web-core's tag map is applied to `svg`, `input` and `textarea` only. Its
//! other selector rewrites are absent because nothing here needs them: every
//! other Lynx tag name is this DOM's real element name, the `page` element
//! really is the document element (so `:root` matches natively), and there is
//! no entry-name `:not([l-e-name])` guard, because a lazy bundle's sheet
//! applies to the whole page, as in native Lynx.

use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeSet, BinaryHeap, HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::LazyLock;

use rkyv::{Deserialize, Infallible};
use web_core_engine::lynx::page::{
  PreparsedDeclaration, PreparsedKeyframe, PreparsedRule, PreparsedStyleSheet, document_tag,
};

use web_core_style_info::css_property::{
  ArchivedCSSProperty, ArchivedParsedDeclaration, CSSProperty, CSSPropertyEnum,
};
use web_core_style_info::css_tokenizer::token_types;
use web_core_style_info::raw_style_info::{
  ArchivedOneSimpleSelector, ArchivedOneSimpleSelectorType, ArchivedRawStyleInfo, ArchivedRule,
  ArchivedRuleType, ArchivedSelector,
};

const CSS_ID_ATTRIBUTE: &str = "l-css-id";

static PROPERTY_NAMES: LazyLock<Vec<String>> = LazyLock::new(|| {
  (0..=CSSPropertyEnum::OffsetDistance as usize)
    .map(|id| CSSProperty::from(id).to_string())
    .collect()
});

#[must_use]
pub(crate) fn to_preparsed_style_sheet(style_info: &ArchivedRawStyleInfo) -> PreparsedStyleSheet {
  let mut importers = imported_by(style_info);
  let mut rules = Vec::new();
  for css_id in fragment_order(style_info) {
    let Some(sheet) = style_info.css_id_to_style_sheet.get(&css_id) else {
      continue;
    };
    let guard = match scope_guard(&importers.remove(&css_id).unwrap_or_default()) {
      ScopeGuard::Unreachable => continue,
      ScopeGuard::Unscoped => None,
      ScopeGuard::Guarded(guard) => Some(guard),
    };
    rules.extend(
      sheet
        .rules
        .iter()
        .filter_map(|rule| convert_rule(rule, guard.as_deref())),
    );
  }
  PreparsedStyleSheet { rules }
}

fn fragment_order(style_info: &ArchivedRawStyleInfo) -> Vec<i32> {
  let mut ids: Vec<i32> = style_info.css_id_to_style_sheet.keys().copied().collect();
  ids.sort_unstable();

  let mut blocking: HashMap<i32, usize> = HashMap::with_capacity(ids.len());
  let mut dependents: HashMap<i32, Vec<i32>> = HashMap::new();
  for &id in &ids {
    let imports: BTreeSet<i32> = live_imports(style_info, id).collect();
    blocking.insert(id, imports.len());
    for import in imports {
      dependents.entry(import).or_default().push(id);
    }
  }

  let mut ready: BinaryHeap<Reverse<i32>> = blocking
    .iter()
    .filter(|(_, count)| **count == 0)
    .map(|(id, _)| Reverse(*id))
    .collect();
  let mut ordered = Vec::with_capacity(ids.len());
  while let Some(Reverse(id)) = ready.pop() {
    ordered.push(id);
    for dependent in dependents.remove(&id).unwrap_or_default() {
      let count = blocking
        .get_mut(&dependent)
        .expect("every dependent is a fragment");
      *count -= 1;
      if *count == 0 {
        ready.push(Reverse(dependent));
      }
    }
  }
  ordered.extend(ids.into_iter().filter(|id| blocking[id] != 0));
  ordered
}

fn imported_by(style_info: &ArchivedRawStyleInfo) -> HashMap<i32, BTreeSet<i32>> {
  let mut importers: HashMap<i32, BTreeSet<i32>> = HashMap::new();
  for &importer in style_info.css_id_to_style_sheet.keys() {
    let mut reached = HashSet::new();
    let mut pending = vec![importer];
    while let Some(id) = pending.pop() {
      if reached.insert(id) {
        importers.entry(id).or_default().insert(importer);
        pending.extend(live_imports(style_info, id));
      }
    }
  }
  importers
}

enum ScopeGuard {
  Unreachable,
  Unscoped,
  Guarded(String),
}

fn scope_guard(importers: &BTreeSet<i32>) -> ScopeGuard {
  if importers.is_empty() {
    return ScopeGuard::Unreachable;
  }
  if importers.contains(&0) {
    return ScopeGuard::Unscoped;
  }
  let mut guard = String::with_capacity(9 + importers.len() * 18);
  guard.push_str(":where(");
  for (index, css_id) in importers.iter().enumerate() {
    if index > 0 {
      guard.push(',');
    }
    let _ = write!(guard, "[{CSS_ID_ATTRIBUTE}=\"{css_id}\"]");
  }
  guard.push(')');
  ScopeGuard::Guarded(guard)
}

fn live_imports(style_info: &ArchivedRawStyleInfo, id: i32) -> impl Iterator<Item = i32> + '_ {
  style_info
    .css_id_to_style_sheet
    .get(&id)
    .into_iter()
    .flat_map(|sheet| sheet.imports.iter().copied())
    .filter(move |import| *import != id && style_info.css_id_to_style_sheet.contains_key(import))
}

fn convert_rule(rule: &ArchivedRule, guard: Option<&str>) -> Option<PreparsedRule> {
  match rule.rule_type {
    ArchivedRuleType::Declaration => Some(PreparsedRule::Style {
      selectors: scoped_selector_text(&rule.prelude.selector_list, guard)?,
      declarations: declarations(&rule.declaration_block.declarations),
    }),
    ArchivedRuleType::KeyFrames => Some(PreparsedRule::Keyframes {
      name: selector_text(&rule.prelude.selector_list)?,
      keyframes: rule
        .nested_rules
        .iter()
        .filter_map(|keyframe| {
          Some(PreparsedKeyframe {
            selector: selector_text(&keyframe.prelude.selector_list)?,
            declarations: declarations(&keyframe.declaration_block.declarations),
          })
        })
        .collect(),
    }),
    ArchivedRuleType::FontFace => Some(PreparsedRule::FontFace {
      descriptors: descriptor_text(&rule.declaration_block.declarations),
    }),
  }
}

fn selector_text(selectors: &[ArchivedSelector]) -> Option<String> {
  scoped_selector_text(selectors, None)
}

fn scoped_selector_text(selectors: &[ArchivedSelector], guard: Option<&str>) -> Option<String> {
  if selectors.is_empty() {
    return None;
  }
  let len = |component: &ArchivedOneSimpleSelector| match component.selector_type {
    ArchivedOneSimpleSelectorType::TypeSelector => document_tag(&component.value).len(),
    _ => component.value.len() + 2,
  };
  let selector_len: usize = selectors
    .iter()
    .flat_map(|selector| selector.simple_selectors.iter())
    .map(len)
    .sum();
  let guard_len = guard.map_or(0, str::len);
  let count = selectors.len();
  let mut text = String::with_capacity(selector_len + (count - 1) + guard_len * count);
  for (index, selector) in selectors.iter().enumerate() {
    if index > 0 {
      text.push(',');
    }
    let at = guard_index(selector);
    let (before, after) = selector.simple_selectors.split_at(at);
    for component in before {
      write_component(component, &mut text);
    }
    if let Some(guard) = guard {
      text.push_str(guard);
    }
    for component in after {
      write_component(component, &mut text);
    }
  }
  Some(text)
}

fn write_component(component: &ArchivedOneSimpleSelector, text: &mut String) {
  let value = component.value.as_str();
  let (before, value, after) = match component.selector_type {
    ArchivedOneSimpleSelectorType::TypeSelector => ("", document_tag(value), ""),
    ArchivedOneSimpleSelectorType::UnknownText
    | ArchivedOneSimpleSelectorType::AttributeSelector => ("", value, ""),
    ArchivedOneSimpleSelectorType::ClassSelector => (".", value, ""),
    ArchivedOneSimpleSelectorType::IdSelector => ("#", value, ""),
    ArchivedOneSimpleSelectorType::PseudoClassSelector => (":", value, ""),
    ArchivedOneSimpleSelectorType::PseudoElementSelector => ("::", value, ""),
    ArchivedOneSimpleSelectorType::UniversalSelector => ("*", "", ""),
    ArchivedOneSimpleSelectorType::Combinator if value.trim().is_empty() => (" ", "", ""),
    ArchivedOneSimpleSelectorType::Combinator => (" ", value, " "),
  };
  text.push_str(before);
  text.push_str(value);
  text.push_str(after);
}

fn guard_index(selector: &ArchivedSelector) -> usize {
  selector
    .simple_selectors
    .iter()
    .rposition(|component| {
      matches!(
        component.selector_type,
        ArchivedOneSimpleSelectorType::ClassSelector
          | ArchivedOneSimpleSelectorType::IdSelector
          | ArchivedOneSimpleSelectorType::AttributeSelector
          | ArchivedOneSimpleSelectorType::TypeSelector
          | ArchivedOneSimpleSelectorType::UniversalSelector
          | ArchivedOneSimpleSelectorType::PseudoClassSelector
      )
    })
    .map_or(0, |index| index + 1)
}

fn property_name(property: &ArchivedCSSProperty) -> Cow<'static, str> {
  let id: CSSPropertyEnum = property
    .id
    .deserialize(&mut Infallible)
    .unwrap_or_else(|never| match never {});
  if id == CSSPropertyEnum::Unknown {
    let name = property.unknown_name.as_ref();
    Cow::Owned(name.map_or_else(String::new, |name| name.as_str().to_owned()))
  } else {
    Cow::Borrowed(&PROPERTY_NAMES[id as usize])
  }
}

fn declarations(block: &[ArchivedParsedDeclaration]) -> Vec<PreparsedDeclaration> {
  block
    .iter()
    .filter_map(|declaration| {
      let property = property_name(&declaration.property_id);
      let (value, important) = value_and_importance(declaration);
      (!property.is_empty()).then_some(PreparsedDeclaration {
        property,
        value,
        important,
      })
    })
    .collect()
}

fn descriptor_text(block: &[ArchivedParsedDeclaration]) -> String {
  let mut text = String::new();
  for declaration in block {
    let name = property_name(&declaration.property_id);
    if name.is_empty() {
      continue;
    }
    text.push_str(&name);
    text.push(':');
    for token in declaration.value_token_list.iter() {
      text.push_str(&token.value);
    }
    text.push(';');
  }
  text
}

fn value_and_importance(declaration: &ArchivedParsedDeclaration) -> (String, bool) {
  let tokens = &declaration.value_token_list;
  let end = value_end_before_important(declaration);
  let mut text = String::with_capacity(tokens.iter().map(|token| token.value.len()).sum());
  for token in &tokens[..end] {
    text.push_str(&token.value);
  }
  (text, end < tokens.len() || declaration.is_important)
}

fn value_end_before_important(declaration: &ArchivedParsedDeclaration) -> usize {
  let tokens = &declaration.value_token_list;
  let significant = |index: usize| {
    tokens[..index].iter().rposition(|token| {
      !matches!(
        token.token_type,
        token_types::WHITESPACE_TOKEN | token_types::COMMENT_TOKEN
      )
    })
  };
  let all = tokens.len();
  let Some(keyword) = significant(all) else {
    return all;
  };
  let token = &tokens[keyword];
  if token.token_type != token_types::IDENT_TOKEN || !token.value.eq_ignore_ascii_case("important")
  {
    return all;
  }
  let Some(bang) = significant(keyword) else {
    return all;
  };
  let token = &tokens[bang];
  if token.token_type != token_types::DELIM_TOKEN || token.value.as_str() != "!" {
    return all;
  }
  significant(bang).map_or(0, |last| last + 1)
}

#[cfg(test)]
mod tests {
  use super::*;
  use web_core_style_info::css_property::{ParsedDeclaration, ValueToken};
  use web_core_style_info::raw_style_info::{
    DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, RawStyleInfo, Rule, RulePrelude,
    RuleType, Selector, StyleSheet,
  };
  use web_core_style_info::validation::{AlignedSection, check_style_info};

  fn read<T>(info: &RawStyleInfo, read: impl FnOnce(&ArchivedRawStyleInfo) -> T) -> T {
    let section = AlignedSection::new(&info.to_bytes().expect("the sheet serializes"));
    read(check_style_info(&section).expect("a valid archive"))
  }

  fn lower(info: &RawStyleInfo) -> PreparsedStyleSheet {
    read(info, to_preparsed_style_sheet)
  }

  fn preparsed(property: &str, value: &str) -> PreparsedDeclaration {
    PreparsedDeclaration {
      property: property.to_owned().into(),
      value: value.to_owned(),
      important: false,
    }
  }

  fn important(property: &str, value: &str) -> PreparsedDeclaration {
    PreparsedDeclaration {
      important: true,
      ..preparsed(property, value)
    }
  }

  fn class_selector(name: &str) -> Selector {
    Selector {
      simple_selectors: vec![OneSimpleSelector {
        selector_type: OneSimpleSelectorType::ClassSelector,
        value: name.to_owned(),
      }],
    }
  }

  fn text_selector(text: &str) -> Selector {
    Selector {
      simple_selectors: vec![OneSimpleSelector {
        selector_type: OneSimpleSelectorType::UnknownText,
        value: text.to_owned(),
      }],
    }
  }

  fn declaration(id: CSSPropertyEnum, value: &str) -> ParsedDeclaration {
    ParsedDeclaration {
      property_id: CSSProperty {
        id,
        unknown_name: None,
      },
      value_token_list: vec![ValueToken {
        token_type: token_types::IDENT_TOKEN,
        value: value.to_owned(),
      }],
      is_important: false,
    }
  }

  fn style_rule(selectors: Vec<Selector>, declarations: Vec<ParsedDeclaration>) -> Rule {
    Rule {
      rule_type: RuleType::Declaration,
      prelude: RulePrelude {
        selector_list: selectors,
      },
      declaration_block: DeclarationBlock { declarations },
      nested_rules: vec![],
    }
  }

  fn style_info(fragments: Vec<(i32, StyleSheet)>) -> RawStyleInfo {
    RawStyleInfo {
      css_id_to_style_sheet: fragments.into_iter().collect(),
      style_content_str_size_hint: 0,
    }
  }

  #[test]
  fn a_class_rule_becomes_a_preparsed_style_rule() {
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(
          vec![class_selector("basic")],
          vec![declaration(CSSPropertyEnum::Color, "red")],
        )],
      },
    )]);

    let sheet = lower(&info);
    assert_eq!(
      sheet.rules,
      vec![PreparsedRule::Style {
        selectors: ".basic".to_owned(),
        declarations: vec![preparsed("color", "red")],
      }]
    );
  }

  #[test]
  fn a_selector_list_keeps_every_selector() {
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(
          vec![class_selector("a"), class_selector("b")],
          vec![declaration(CSSPropertyEnum::Color, "red")],
        )],
      },
    )]);

    let PreparsedRule::Style { selectors, .. } = &lower(&info).rules[0] else {
      panic!("a style rule");
    };
    assert_eq!(selectors, ".a,.b");
  }

  #[test]
  fn multi_token_values_are_reassembled_verbatim() {
    let mut declaration = declaration(CSSPropertyEnum::Border, "");
    declaration.value_token_list = vec![
      ValueToken {
        token_type: token_types::DIMENSION_TOKEN,
        value: "1px".to_owned(),
      },
      ValueToken {
        token_type: token_types::WHITESPACE_TOKEN,
        value: " ".to_owned(),
      },
      ValueToken {
        token_type: token_types::IDENT_TOKEN,
        value: "solid".to_owned(),
      },
      ValueToken {
        token_type: token_types::WHITESPACE_TOKEN,
        value: " ".to_owned(),
      },
      ValueToken {
        token_type: token_types::HASH_TOKEN,
        value: "#006400".to_owned(),
      },
    ];
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(vec![class_selector("a")], vec![declaration])],
      },
    )]);

    let PreparsedRule::Style { declarations, .. } = &lower(&info).rules[0] else {
      panic!("a style rule");
    };
    assert_eq!(declarations[0].value, "1px solid #006400");
  }

  #[test]
  fn keyframes_carry_their_name_and_child_blocks() {
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![Rule {
          rule_type: RuleType::KeyFrames,
          prelude: RulePrelude {
            selector_list: vec![text_selector("spin")],
          },
          declaration_block: DeclarationBlock {
            declarations: vec![],
          },
          nested_rules: vec![
            style_rule(
              vec![text_selector("from")],
              vec![declaration(CSSPropertyEnum::Opacity, "0")],
            ),
            style_rule(
              vec![text_selector("to")],
              vec![declaration(CSSPropertyEnum::Opacity, "1")],
            ),
          ],
        }],
      },
    )]);

    assert_eq!(
      lower(&info).rules,
      vec![PreparsedRule::Keyframes {
        name: "spin".to_owned(),
        keyframes: vec![
          PreparsedKeyframe {
            selector: "from".to_owned(),
            declarations: vec![preparsed("opacity", "0")],
          },
          PreparsedKeyframe {
            selector: "to".to_owned(),
            declarations: vec![preparsed("opacity", "1")],
          },
        ],
      }]
    );
  }

  #[test]
  fn a_range_keyframe_selector_is_lowered_verbatim() {
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![Rule {
          rule_type: RuleType::KeyFrames,
          prelude: RulePrelude {
            selector_list: vec![text_selector("reveal")],
          },
          declaration_block: DeclarationBlock {
            declarations: vec![],
          },
          nested_rules: vec![
            style_rule(
              vec![text_selector("entry 0%")],
              vec![declaration(CSSPropertyEnum::Opacity, "0")],
            ),
            style_rule(
              vec![text_selector("entry 100%, exit 0%")],
              vec![declaration(CSSPropertyEnum::Opacity, "1")],
            ),
          ],
        }],
      },
    )]);

    assert_eq!(
      lower(&info).rules,
      vec![PreparsedRule::Keyframes {
        name: "reveal".to_owned(),
        keyframes: vec![
          PreparsedKeyframe {
            selector: "entry 0%".to_owned(),
            declarations: vec![preparsed("opacity", "0")],
          },
          PreparsedKeyframe {
            selector: "entry 100%, exit 0%".to_owned(),
            declarations: vec![preparsed("opacity", "1")],
          },
        ],
      }]
    );
  }

  #[test]
  fn a_font_face_rule_becomes_a_descriptor_block() {
    let mut src = declaration(CSSPropertyEnum::Unknown, "url(a.ttf)");
    src.property_id.unknown_name = Some("src".to_owned());
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![Rule {
          rule_type: RuleType::FontFace,
          prelude: RulePrelude {
            selector_list: vec![],
          },
          declaration_block: DeclarationBlock {
            declarations: vec![declaration(CSSPropertyEnum::FontFamily, "Custom"), src],
          },
          nested_rules: vec![],
        }],
      },
    )]);

    assert_eq!(
      lower(&info).rules,
      vec![PreparsedRule::FontFace {
        descriptors: "font-family:Custom;src:url(a.ttf);".to_owned(),
      }]
    );
  }

  #[test]
  fn a_declaration_with_no_property_name_is_dropped() {
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(
          vec![class_selector("a")],
          vec![
            declaration(CSSPropertyEnum::Unknown, "1"),
            declaration(CSSPropertyEnum::Color, "red"),
          ],
        )],
      },
    )]);

    let PreparsedRule::Style { declarations, .. } = &lower(&info).rules[0] else {
      panic!("a style rule");
    };
    assert_eq!(declarations.len(), 1);
    assert_eq!(declarations[0].property, "color");
  }

  #[test]
  fn scroll_timeline_declarations_lower_unchanged() {
    let token = |token_type, value: &str| ValueToken {
      token_type,
      value: value.to_owned(),
    };
    let space = || token(token_types::WHITESPACE_TOKEN, " ");
    let named = |name: &str, value_token_list: Vec<ValueToken>| ParsedDeclaration {
      property_id: name.into(),
      value_token_list,
      is_important: false,
    };
    let declarations = vec![
      named(
        "scroll-timeline-name",
        vec![token(token_types::IDENT_TOKEN, "--card")],
      ),
      named(
        "view-timeline",
        vec![
          token(token_types::IDENT_TOKEN, "--item"),
          space(),
          token(token_types::IDENT_TOKEN, "block"),
          space(),
          token(token_types::DIMENSION_TOKEN, "10px"),
        ],
      ),
      named(
        "timeline-scope",
        vec![token(token_types::IDENT_TOKEN, "--card")],
      ),
      named(
        "animation-timeline",
        vec![
          token(token_types::FUNCTION_TOKEN, "scroll("),
          token(token_types::IDENT_TOKEN, "root"),
          space(),
          token(token_types::IDENT_TOKEN, "inline"),
          token(token_types::RIGHT_PARENTHESES_TOKEN, ")"),
        ],
      ),
      named(
        "animation-range",
        vec![
          token(token_types::IDENT_TOKEN, "entry"),
          space(),
          token(token_types::PERCENTAGE_TOKEN, "10%"),
          space(),
          token(token_types::IDENT_TOKEN, "exit"),
          space(),
          token(token_types::PERCENTAGE_TOKEN, "90%"),
        ],
      ),
    ];
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(vec![class_selector("a")], declarations)],
      },
    )]);

    let PreparsedRule::Style { declarations, .. } = &lower(&info).rules[0] else {
      panic!("a style rule");
    };
    assert_eq!(
      declarations,
      &vec![
        preparsed("scroll-timeline-name", "--card"),
        preparsed("view-timeline", "--item block 10px"),
        preparsed("timeline-scope", "--card"),
        preparsed("animation-timeline", "scroll(root inline)"),
        preparsed("animation-range", "entry 10% exit 90%"),
      ]
    );
  }

  #[test]
  fn an_important_declaration_survives_lowering() {
    let mut marked = declaration(CSSPropertyEnum::Color, "");
    marked.value_token_list = vec![
      ValueToken {
        token_type: token_types::IDENT_TOKEN,
        value: "red".to_owned(),
      },
      ValueToken {
        token_type: token_types::WHITESPACE_TOKEN,
        value: " ".to_owned(),
      },
      ValueToken {
        token_type: token_types::DELIM_TOKEN,
        value: "!".to_owned(),
      },
      ValueToken {
        token_type: token_types::IDENT_TOKEN,
        value: "important".to_owned(),
      },
    ];
    let info = style_info(vec![(
      0,
      StyleSheet {
        imports: vec![],
        rules: vec![style_rule(vec![class_selector("a")], vec![marked])],
      },
    )]);

    let PreparsedRule::Style { declarations, .. } = &lower(&info).rules[0] else {
      panic!("a style rule");
    };
    assert_eq!(declarations[0], important("color", "red"));
  }

  #[test]
  fn fragments_emit_imported_before_importing() {
    let fragment = |imports: Vec<i32>, class: &str| StyleSheet {
      imports,
      rules: vec![style_rule(
        vec![class_selector(class)],
        vec![declaration(CSSPropertyEnum::Color, class)],
      )],
    };
    let info = style_info(vec![
      (0, fragment(vec![1], "importer")),
      (1, fragment(vec![2], "middle")),
      (2, fragment(vec![], "base")),
    ]);

    let selectors: Vec<String> = lower(&info)
      .rules
      .into_iter()
      .map(|rule| match rule {
        PreparsedRule::Style { selectors, .. } => selectors,
        _ => panic!("style rules only"),
      })
      .collect();
    assert_eq!(selectors, [".base", ".middle", ".importer"]);
  }

  #[test]
  fn independent_fragments_emit_in_id_order() {
    let fragment = |class: &str| StyleSheet {
      imports: vec![],
      rules: vec![style_rule(
        vec![class_selector(class)],
        vec![declaration(CSSPropertyEnum::Color, "red")],
      )],
    };
    let info = style_info(vec![
      (7, fragment("seven")),
      (0, fragment("zero")),
      (3, fragment("three")),
    ]);

    let selectors: Vec<String> = lower(&info)
      .rules
      .into_iter()
      .map(|rule| match rule {
        PreparsedRule::Style { selectors, .. } => selectors,
        _ => panic!("style rules only"),
      })
      .collect();
    assert_eq!(
      selectors,
      [
        ".zero",
        r#".three:where([l-css-id="3"])"#,
        r#".seven:where([l-css-id="7"])"#,
      ]
    );
  }

  #[test]
  fn an_import_only_fragment_contributes_no_rules() {
    let info = style_info(vec![
      (
        2_032_114,
        StyleSheet {
          imports: vec![0],
          rules: vec![],
        },
      ),
      (
        0,
        StyleSheet {
          imports: vec![],
          rules: vec![style_rule(
            vec![class_selector("a")],
            vec![declaration(CSSPropertyEnum::Color, "red")],
          )],
        },
      ),
    ]);

    assert_eq!(lower(&info).rules.len(), 1);
  }

  fn order_of(fragments: &[(i32, &[i32])]) -> Vec<i32> {
    let info = style_info(
      fragments
        .iter()
        .map(|(id, imports)| (*id, sheet(imports.to_vec(), vec![])))
        .collect(),
    );
    read(&info, fragment_order)
  }

  #[test]
  fn fragment_order_is_pinned_on_each_shape() {
    assert_eq!(order_of(&[(0, &[1]), (1, &[2]), (2, &[])]), [2, 1, 0]);
    assert_eq!(
      order_of(&[(4, &[2, 3]), (2, &[1]), (3, &[1]), (1, &[])]),
      [1, 2, 3, 4]
    );
    assert_eq!(order_of(&[(5, &[]), (3, &[]), (9, &[])]), [3, 5, 9]);
    assert_eq!(order_of(&[(1, &[2]), (2, &[]), (3, &[])]), [2, 1, 3]);
    assert_eq!(order_of(&[(5, &[]), (1, &[5]), (3, &[])]), [3, 5, 1]);
    assert_eq!(
      order_of(&[(1, &[2]), (2, &[1]), (3, &[1]), (0, &[]), (4, &[])]),
      [0, 4, 1, 2, 3]
    );
    assert_eq!(order_of(&[(7, &[7, 99]), (6, &[7])]), [7, 6]);
    assert_eq!(
      order_of(&[(0, &[1, 1, 2, 2]), (2, &[1]), (1, &[])]),
      [1, 2, 0]
    );
  }

  #[test]
  fn a_long_import_chain_is_ordered_base_first() {
    let count = 20_000;
    let fragments: Vec<(i32, Vec<i32>)> = (0..count)
      .map(|id| (id, if id + 1 < count { vec![id + 1] } else { vec![] }))
      .collect();
    let info = style_info(
      fragments
        .into_iter()
        .map(|(id, imports)| (id, sheet(imports, vec![])))
        .collect(),
    );
    assert_eq!(
      read(&info, fragment_order),
      (0..count).rev().collect::<Vec<_>>()
    );
  }

  #[test]
  fn an_import_cycle_still_emits_every_fragment() {
    let fragment = |imports: Vec<i32>, class: &str| StyleSheet {
      imports,
      rules: vec![style_rule(
        vec![class_selector(class)],
        vec![declaration(CSSPropertyEnum::Color, "red")],
      )],
    };
    let info = style_info(vec![
      (0, fragment(vec![1], "a")),
      (1, fragment(vec![0], "b")),
    ]);

    assert_eq!(lower(&info).rules.len(), 2);
  }

  #[test]
  fn a_duplicated_import_edge_does_not_strand_a_fragment() {
    let info = style_info(vec![
      (
        0,
        StyleSheet {
          imports: vec![1, 1],
          rules: vec![style_rule(
            vec![class_selector("importer")],
            vec![declaration(CSSPropertyEnum::Color, "red")],
          )],
        },
      ),
      (
        1,
        StyleSheet {
          imports: vec![],
          rules: vec![style_rule(
            vec![class_selector("base")],
            vec![declaration(CSSPropertyEnum::Color, "red")],
          )],
        },
      ),
    ]);

    let selectors: Vec<String> = lower(&info)
      .rules
      .into_iter()
      .map(|rule| match rule {
        PreparsedRule::Style { selectors, .. } => selectors,
        _ => panic!("style rules only"),
      })
      .collect();
    assert_eq!(selectors, [".base", ".importer"]);
  }

  fn selector(components: &[(OneSimpleSelectorType, &str)]) -> Selector {
    Selector {
      simple_selectors: components
        .iter()
        .map(|(kind, value)| OneSimpleSelector {
          selector_type: kind.clone(),
          value: (*value).to_owned(),
        })
        .collect(),
    }
  }

  fn sheet(imports: Vec<i32>, rules: Vec<Rule>) -> StyleSheet {
    StyleSheet { imports, rules }
  }

  fn red(selectors: Vec<Selector>) -> Rule {
    style_rule(selectors, vec![declaration(CSSPropertyEnum::Color, "red")])
  }

  fn lowered(info: &RawStyleInfo) -> Vec<String> {
    lower(info)
      .rules
      .into_iter()
      .map(|rule| match rule {
        PreparsedRule::Style { selectors, .. } => selectors,
        PreparsedRule::Keyframes { name, keyframes } => format!(
          "@keyframes {name} {}",
          keyframes
            .iter()
            .map(|keyframe| keyframe.selector.as_str())
            .collect::<Vec<_>>()
            .join("|")
        ),
        PreparsedRule::FontFace { descriptors } => format!("@font-face {descriptors}"),
        other => panic!("this lowering builds no {other:?}"),
      })
      .collect()
  }

  fn scoped_once(components: &[(OneSimpleSelectorType, &str)]) -> String {
    let info = style_info(vec![(
      1,
      sheet(vec![], vec![red(vec![selector(components)])]),
    )]);
    lowered(&info).remove(0)
  }

  #[test]
  fn importers_are_the_transitive_closure_plus_the_fragment_itself() {
    use OneSimpleSelectorType::ClassSelector as Class;
    let info = style_info(vec![
      (0, sheet(vec![], vec![red(vec![selector(&[(Class, "g")])])])),
      (1, sheet(vec![2, 0], vec![])),
      (2, sheet(vec![3], vec![])),
      (3, sheet(vec![], vec![red(vec![selector(&[(Class, "c")])])])),
    ]);
    assert_eq!(
      lowered(&info),
      [
        ".g",
        r#".c:where([l-css-id="1"],[l-css-id="2"],[l-css-id="3"])"#,
      ]
    );
  }

  #[test]
  fn the_guard_ends_the_subject_compound() {
    use OneSimpleSelectorType::{ClassSelector as Class, Combinator, TypeSelector as Type};
    assert_eq!(
      scoped_once(&[(Class, "card"), (Combinator, ">"), (Type, "view")]),
      r#".card > view:where([l-css-id="1"])"#
    );
    assert_eq!(
      scoped_once(&[(Class, "a"), (Combinator, " "), (Class, "b")]),
      r#".a .b:where([l-css-id="1"])"#
    );
    assert_eq!(
      scoped_once(&[
        (Class, "a"),
        (Combinator, " "),
        (Class, "b"),
        (Combinator, "~"),
        (Type, "view"),
        (Class, "c"),
      ]),
      r#".a .b ~ view.c:where([l-css-id="1"])"#
    );
  }

  #[test]
  fn a_pseudo_class_stays_before_the_guard_and_a_pseudo_element_after_it() {
    use OneSimpleSelectorType::{
      ClassSelector as Class, PseudoClassSelector as PseudoClass,
      PseudoElementSelector as PseudoElement,
    };
    assert_eq!(
      scoped_once(&[(Class, "a"), (PseudoClass, "hover")]),
      r#".a:hover:where([l-css-id="1"])"#
    );
    assert_eq!(
      scoped_once(&[
        (Class, "a"),
        (PseudoClass, "hover"),
        (PseudoElement, "after")
      ]),
      r#".a:hover:where([l-css-id="1"])::after"#
    );
  }

  #[test]
  fn a_bare_pseudo_element_subject_guards_the_compound_before_it() {
    use OneSimpleSelectorType::{
      ClassSelector as Class, Combinator, PseudoElementSelector as PseudoElement,
    };
    assert_eq!(
      scoped_once(&[
        (Class, "a"),
        (Combinator, ">"),
        (PseudoElement, "placeholder")
      ]),
      r#".a:where([l-css-id="1"]) > ::placeholder"#
    );
  }

  #[test]
  fn universal_and_attribute_subjects_take_the_guard() {
    use OneSimpleSelectorType::{
      AttributeSelector as Attribute, TypeSelector as Type, UniversalSelector as Universal,
    };
    assert_eq!(
      scoped_once(&[(Universal, "")]),
      r#"*:where([l-css-id="1"])"#
    );
    assert_eq!(
      scoped_once(&[(Attribute, "[type=submit]")]),
      r#"[type=submit]:where([l-css-id="1"])"#
    );
    assert_eq!(
      scoped_once(&[(Type, "view"), (Attribute, "[type=submit]")]),
      r#"view[type=submit]:where([l-css-id="1"])"#
    );
  }

  #[test]
  fn a_selector_list_coalesces_importers_into_one_where_per_selector() {
    use OneSimpleSelectorType::ClassSelector as Class;
    let info = style_info(vec![
      (
        1,
        sheet(
          vec![],
          vec![red(vec![
            selector(&[(Class, "a")]),
            selector(&[(Class, "b")]),
          ])],
        ),
      ),
      (2, sheet(vec![1], vec![])),
    ]);
    assert_eq!(
      lowered(&info),
      [concat!(
        r#".a:where([l-css-id="1"],[l-css-id="2"]),"#,
        r#".b:where([l-css-id="1"],[l-css-id="2"])"#
      )]
    );
  }

  #[test]
  fn multi_importer_guard_precedes_trailing_pseudo_elements() {
    use OneSimpleSelectorType::{
      ClassSelector as Class, Combinator, PseudoClassSelector as PseudoClass,
      PseudoElementSelector as PseudoElement, TypeSelector as Type,
    };
    let info = style_info(vec![
      (
        1,
        sheet(
          vec![],
          vec![
            red(vec![selector(&[
              (Class, "card"),
              (Combinator, ">"),
              (Type, "view"),
              (PseudoClass, "hover"),
              (PseudoElement, "after"),
            ])]),
            red(vec![selector(&[
              (Class, "a"),
              (Combinator, ">"),
              (PseudoElement, "placeholder"),
            ])]),
          ],
        ),
      ),
      (3, sheet(vec![1], vec![])),
    ]);
    assert_eq!(
      lowered(&info),
      [
        r#".card > view:hover:where([l-css-id="1"],[l-css-id="3"])::after"#,
        r#".a:where([l-css-id="1"],[l-css-id="3"]) > ::placeholder"#,
      ]
    );
  }

  #[test]
  fn an_import_cycle_scopes_each_member_for_both() {
    use OneSimpleSelectorType::ClassSelector as Class;
    let info = style_info(vec![
      (
        1,
        sheet(vec![2], vec![red(vec![selector(&[(Class, "a")])])]),
      ),
      (
        2,
        sheet(vec![1], vec![red(vec![selector(&[(Class, "b")])])]),
      ),
    ]);
    assert_eq!(
      lowered(&info),
      [
        r#".a:where([l-css-id="1"],[l-css-id="2"])"#,
        r#".b:where([l-css-id="1"],[l-css-id="2"])"#,
      ]
    );
  }

  #[test]
  fn a_fragment_importing_only_the_global_one() {
    use OneSimpleSelectorType::ClassSelector as Class;
    let info = style_info(vec![
      (0, sheet(vec![], vec![red(vec![selector(&[(Class, "g")])])])),
      (
        5,
        sheet(vec![0], vec![red(vec![selector(&[(Class, "x")])])]),
      ),
    ]);
    assert_eq!(lowered(&info), [".g", r#".x:where([l-css-id="5"])"#]);
  }

  #[test]
  fn keyframes_and_font_faces_stay_global() {
    let keyframes = Rule {
      rule_type: RuleType::KeyFrames,
      prelude: RulePrelude {
        selector_list: vec![text_selector("spin")],
      },
      declaration_block: DeclarationBlock {
        declarations: vec![],
      },
      nested_rules: vec![style_rule(
        vec![text_selector("to")],
        vec![declaration(CSSPropertyEnum::Opacity, "1")],
      )],
    };
    let font_face = Rule {
      rule_type: RuleType::FontFace,
      prelude: RulePrelude {
        selector_list: vec![],
      },
      declaration_block: DeclarationBlock {
        declarations: vec![declaration(CSSPropertyEnum::FontFamily, "Custom")],
      },
      nested_rules: vec![],
    };
    let info = style_info(vec![
      (1, sheet(vec![], vec![keyframes, font_face])),
      (2, sheet(vec![1], vec![])),
    ]);
    assert_eq!(
      lowered(&info),
      ["@keyframes spin to", "@font-face font-family:Custom;"]
    );
  }

  fn unscoped(components: &[(OneSimpleSelectorType, &str)]) -> String {
    let info = style_info(vec![(
      0,
      sheet(vec![], vec![red(vec![selector(components)])]),
    )]);
    lowered(&info).remove(0)
  }

  #[test]
  fn the_type_selector_svg_is_written_as_lynx_svg() {
    use OneSimpleSelectorType::{
      ClassSelector as Class, Combinator, PseudoClassSelector as PseudoClass, TypeSelector as Type,
    };
    assert_eq!(unscoped(&[(Type, "svg")]), "lynx-svg");
    assert_eq!(
      unscoped(&[(Type, "svg"), (Class, "icon"), (PseudoClass, "hover")]),
      "lynx-svg.icon:hover"
    );
    assert_eq!(
      unscoped(&[(Type, "view"), (Combinator, ">"), (Type, "svg")]),
      "view > lynx-svg"
    );
    assert_eq!(
      scoped_once(&[(Type, "svg"), (Combinator, " "), (Type, "svg")]),
      r#"lynx-svg lynx-svg:where([l-css-id="1"])"#
    );
  }

  #[test]
  fn the_type_selectors_input_and_textarea_are_written_as_the_fields() {
    use OneSimpleSelectorType::{
      ClassSelector as Class, Combinator, PseudoClassSelector as PseudoClass, TypeSelector as Type,
    };
    assert_eq!(unscoped(&[(Type, "input")]), "x-input");
    assert_eq!(unscoped(&[(Type, "textarea")]), "x-textarea");
    assert_eq!(
      unscoped(&[(Type, "view"), (Combinator, ">"), (Type, "input")]),
      "view > x-input"
    );
    assert_eq!(
      scoped_once(&[(Type, "textarea")]),
      r#"x-textarea:where([l-css-id="1"])"#
    );
    assert_eq!(unscoped(&[(Type, "x-input-ng")]), "x-input-ng");
    assert_eq!(unscoped(&[(Type, "x-textarea-ng")]), "x-textarea-ng");
    assert_eq!(unscoped(&[(Class, "input")]), ".input");
    assert_eq!(
      unscoped(&[(PseudoClass, "not(textarea)")]),
      ":not(textarea)"
    );
  }

  #[test]
  fn nothing_but_the_type_selector_svg_is_renamed() {
    use OneSimpleSelectorType::{
      AttributeSelector as Attribute, ClassSelector as Class, IdSelector as Id,
      PseudoClassSelector as PseudoClass, TypeSelector as Type,
    };
    assert_eq!(unscoped(&[(Class, "svg")]), ".svg");
    assert_eq!(unscoped(&[(Id, "svg")]), "#svg");
    assert_eq!(unscoped(&[(Attribute, "[svg]")]), "[svg]");
    assert_eq!(unscoped(&[(PseudoClass, "not(svg)")]), ":not(svg)");
    assert_eq!(unscoped(&[(Type, "x-svg")]), "x-svg");
    assert_eq!(unscoped(&[(Type, "view")]), "view");
  }

  #[test]
  fn selector_text_keeps_the_encoder_shapes() {
    use OneSimpleSelectorType::{
      AttributeSelector, ClassSelector, Combinator, IdSelector, PseudoClassSelector,
      PseudoElementSelector, TypeSelector,
    };
    assert_eq!(
      unscoped(&[
        (ClassSelector, "card"),
        (Combinator, " "),
        (TypeSelector, "view"),
        (AttributeSelector, "[type=submit]"),
        (PseudoClassSelector, "nth-child(4n+1)"),
      ]),
      ".card view[type=submit]:nth-child(4n+1)"
    );
    assert_eq!(
      unscoped(&[
        (IdSelector, "a"),
        (Combinator, ">"),
        (PseudoElementSelector, "placeholder"),
      ]),
      "#a > ::placeholder"
    );
  }

  fn valued(tokens: &[(u8, &str)]) -> ParsedDeclaration {
    ParsedDeclaration {
      property_id: CSSPropertyEnum::Color.into(),
      value_token_list: tokens
        .iter()
        .map(|(token_type, value)| ValueToken {
          token_type: *token_type,
          value: (*value).to_owned(),
        })
        .collect(),
      is_important: false,
    }
  }

  const WS: u8 = token_types::WHITESPACE_TOKEN;
  const IDENT: u8 = token_types::IDENT_TOKEN;
  const BANG: u8 = token_types::DELIM_TOKEN;
  const STRING: u8 = token_types::STRING_TOKEN;
  const COMMENT: u8 = token_types::COMMENT_TOKEN;

  fn lowered_value(declaration: ParsedDeclaration) -> (String, bool) {
    let info = style_info(vec![(
      0,
      sheet(
        vec![],
        vec![style_rule(vec![class_selector("a")], vec![declaration])],
      ),
    )]);
    let rules = lower(&info).rules;
    let [PreparsedRule::Style { declarations, .. }] = &rules[..] else {
      panic!("one style rule");
    };
    (declarations[0].value.clone(), declarations[0].important)
  }

  #[test]
  fn a_trailing_important_marker_is_split_off_the_value() {
    let declaration = valued(&[(IDENT, "red"), (WS, " "), (BANG, "!"), (IDENT, "important")]);
    assert_eq!(lowered_value(declaration), ("red".to_owned(), true));
  }

  #[test]
  fn the_marker_is_recognized_without_whitespace_and_in_any_case() {
    for tokens in [
      vec![(IDENT, "red"), (BANG, "!"), (IDENT, "important")],
      vec![(IDENT, "red"), (WS, " "), (BANG, "!"), (IDENT, "IMPORTANT")],
      vec![
        (IDENT, "red"),
        (WS, " "),
        (BANG, "!"),
        (WS, " "),
        (IDENT, "Important"),
      ],
      vec![
        (IDENT, "red"),
        (COMMENT, "/* x */"),
        (BANG, "!"),
        (IDENT, "important"),
      ],
    ] {
      assert_eq!(
        lowered_value(valued(&tokens)),
        ("red".to_owned(), true),
        "{tokens:?}"
      );
    }
  }

  #[test]
  fn a_value_that_only_looks_like_the_marker_is_left_alone() {
    let keyword = valued(&[(IDENT, "important")]);
    assert_eq!(lowered_value(keyword), ("important".to_owned(), false));

    let quoted = valued(&[(STRING, "\"x !important\"")]);
    assert_eq!(
      lowered_value(quoted),
      ("\"x !important\"".to_owned(), false)
    );
  }

  #[test]
  fn a_non_ascii_space_stays_part_of_the_value() {
    let declaration = valued(&[
      (IDENT, "red\u{a0}"),
      (WS, " "),
      (BANG, "!"),
      (IDENT, "important"),
    ]);
    assert_eq!(lowered_value(declaration), ("red\u{a0}".to_owned(), true));
  }

  #[test]
  fn the_wire_flag_is_still_honored_when_it_is_set() {
    let mut declaration = valued(&[(IDENT, "red")]);
    declaration.is_important = true;
    assert_eq!(lowered_value(declaration), ("red".to_owned(), true));
  }

  #[test]
  fn a_value_that_is_only_a_marker_leaves_an_empty_value() {
    let declaration = valued(&[(BANG, "!"), (IDENT, "important")]);
    assert_eq!(lowered_value(declaration), (String::new(), true));
  }
}

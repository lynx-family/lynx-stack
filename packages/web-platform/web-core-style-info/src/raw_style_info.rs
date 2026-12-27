/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

use crate::css_property::ParsedDeclaration;
use fnv::FnvHashMap;
#[cfg(feature = "encode")]
use rkyv::Serialize;
use rkyv::{Archive, Deserialize};
#[cfg(feature = "wasm-bindgen")]
use wasm_bindgen::prelude::*;

#[derive(Clone, Default, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
pub struct RawStyleInfo {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub css_id_to_style_sheet: FnvHashMap<i32, StyleSheet>,
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub style_content_str_size_hint: usize,
}

#[derive(Clone, Default, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
pub struct StyleSheet {
  pub imports: Vec<i32>,
  pub rules: Vec<Rule>,
}

#[derive(Clone, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[archive(bound(
  serialize = "__S: rkyv::ser::Serializer + rkyv::ser::ScratchSpace",
  deserialize = "__D: rkyv::de::SharedDeserializeRegistry"
))]
#[cfg_attr(
  feature = "validation",
  archive_attr(
    derive(rkyv::bytecheck::CheckBytes),
    check_bytes(
      crate = "rkyv::bytecheck",
      bound = "__C: rkyv::validation::ArchiveContext, <__C as rkyv::Fallible>::Error: std::error::Error"
    )
  )
)]
#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
pub struct Rule {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub rule_type: RuleType,
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub prelude: RulePrelude,
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub declaration_block: DeclarationBlock,
  #[omit_bounds]
  #[cfg_attr(feature = "validation", archive_attr(omit_bounds))]
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub nested_rules: Vec<Rule>,
}

#[derive(Clone, PartialEq, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[repr(i32)]
pub enum RuleType {
  Declaration = 1,
  FontFace = 2,
  KeyFrames = 3,
}

#[derive(Clone, Default, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
/**
 * Either SelectorList or KeyFramesPrelude
 * Depending on the RuleType
 * If it is SelectorList, then selectors is a list of Selector
 * If it is KeyFramesPrelude, then selectors has only one selector which is Prelude text, its simple_selectors is empty
 * If the parent is FontFace, then selectors is empty
 */
pub struct RulePrelude {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub selector_list: Vec<Selector>,
}

#[derive(Clone, Default, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
pub struct Selector {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(skip))]
  pub simple_selectors: Vec<OneSimpleSelector>,
}

#[derive(Clone, PartialEq, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
pub struct OneSimpleSelector {
  pub selector_type: OneSimpleSelectorType,
  pub value: String,
}

#[derive(Clone, PartialEq, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
#[repr(i32)]
/**
 * All possible OneSimpleSelector types
 */
pub enum OneSimpleSelectorType {
  ClassSelector = 1,
  IdSelector = 2,
  AttributeSelector = 3,
  TypeSelector = 4,
  Combinator = 5,
  PseudoClassSelector = 6,
  PseudoElementSelector = 7,
  UniversalSelector = 8,
  UnknownText = 9,
}

#[derive(Clone, Archive, Deserialize)]
#[cfg_attr(feature = "encode", derive(Serialize))]
#[cfg_attr(feature = "validation", archive(check_bytes))]
pub struct DeclarationBlock {
  pub declarations: Vec<ParsedDeclaration>,
}

#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
impl RawStyleInfo {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(constructor))]
  pub fn new() -> Self {
    Self::default()
  }

  /**
   * Appends an import to the stylesheet identified by `css_id`.
   * If the stylesheet does not exist, it is created.
   * @param css_id - The ID of the CSS file.
   * @param import_css_id - The ID of the imported CSS file.
   */
  pub fn append_import(&mut self, css_id: i32, import_css_id: i32) {
    // if css_id not exist, create a new StyleSheet
    let style_sheet = self.css_id_to_style_sheet.entry(css_id).or_default();
    style_sheet.imports.push(import_css_id);
  }

  /**
   * Pushes a rule to the stylesheet identified by `css_id`.
   * If the stylesheet does not exist, it is created.
   * @param css_id - The ID of the CSS file.
   * @param rule - The rule to append.
   */
  pub fn push_rule(&mut self, css_id: i32, rule: Rule) {
    let style_sheet = self.css_id_to_style_sheet.entry(css_id).or_default();
    style_sheet.rules.push(rule);
  }
}

#[cfg(feature = "encode")]
impl RawStyleInfo {
  /// Serializes the style info into the bytes of a `StyleInfo` section.
  ///
  /// `style_content_str_size_hint` is written as it is: set it first.
  // Inlined so that the serializers are instantiated in the calling crate, and
  // not a second time next to the ones it already has: it keeps the Wasm small.
  #[inline]
  pub fn to_bytes(&self) -> Result<rkyv::AlignedVec, crate::SerializeError> {
    rkyv::to_bytes::<_, 1024>(self)
  }
}

#[cfg(feature = "wasm-bindgen")]
#[wasm_bindgen]
impl Rule {
  /**
   * Creates a new Rule with the specified type.
   * @param rule_type - The type of the rule (e.g., "StyleRule", "FontFaceRule", "KeyframesRule").
   */
  #[wasm_bindgen(constructor)]
  pub fn new(rule_type: String) -> Result<Rule, JsError> {
    let rule_type_enum = match rule_type.as_str() {
      "StyleRule" => RuleType::Declaration,
      "FontFaceRule" => RuleType::FontFace,
      "KeyframesRule" => RuleType::KeyFrames,
      _ => {
        return Err(JsError::new(&format!("Unknown rule type: {rule_type}")));
      }
    };
    Ok(Rule {
      rule_type: rule_type_enum,
      prelude: RulePrelude {
        selector_list: vec![],
      },
      declaration_block: DeclarationBlock {
        declarations: vec![],
      },
      nested_rules: vec![],
    })
  }
}

#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
impl Rule {
  /**
   * Sets the prelude for the rule.
   * @param prelude - The prelude to set (SelectorList or KeyFramesPrelude).
   */
  pub fn set_prelude(&mut self, prelude: RulePrelude) {
    self.prelude = prelude;
  }

  /**
   * Pushes a declaration to the rule's declaration block.
   * LynxJS doesn't support !important
   * @param property_name - The property name.
   * @param value - The property value.
   */
  pub fn push_declaration(&mut self, property_name: String, value: String) {
    self
      .declaration_block
      .declarations
      .push(ParsedDeclaration::new(property_name, value));
  }

  /**
   * Pushes a nested rule to the rule.
   * @param rule - The nested rule to add.
   */
  pub fn push_rule_children(&mut self, rule: Rule) {
    self.nested_rules.push(rule);
  }
}

#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
impl RulePrelude {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(constructor))]
  pub fn new() -> Self {
    Self {
      selector_list: vec![],
    }
  }

  /**
   * Pushes a selector to the list.
   * @param selector - The selector to add.
   */
  pub fn push_selector(&mut self, selector: Selector) {
    self.selector_list.push(selector);
  }
}

#[cfg_attr(feature = "wasm-bindgen", wasm_bindgen)]
impl Selector {
  #[cfg_attr(feature = "wasm-bindgen", wasm_bindgen(constructor))]
  pub fn new() -> Self {
    Self {
      simple_selectors: vec![],
    }
  }
}

#[cfg(feature = "wasm-bindgen")]
#[wasm_bindgen]
impl Selector {
  /**
   * Pushes a selector section to the selector.
   * @param selector_type - The type of the selector section (e.g., "ClassSelector", "IdSelector").
   * @param value - The value of the selector section.
   */
  pub fn push_one_selector_section(
    &mut self,
    selector_type: String,
    value: String,
  ) -> Result<(), JsError> {
    let selector_selector_type = match selector_type.as_str() {
      "ClassSelector" => OneSimpleSelectorType::ClassSelector,
      "IdSelector" => OneSimpleSelectorType::IdSelector,
      "AttributeSelector" => OneSimpleSelectorType::AttributeSelector,
      "TypeSelector" => OneSimpleSelectorType::TypeSelector,
      "Combinator" => OneSimpleSelectorType::Combinator,
      "PseudoClassSelector" => OneSimpleSelectorType::PseudoClassSelector,
      "PseudoElementSelector" => OneSimpleSelectorType::PseudoElementSelector,
      "UniversalSelector" => OneSimpleSelectorType::UniversalSelector,
      "UnknownText" => OneSimpleSelectorType::UnknownText,
      _ => {
        return Err(JsError::new(&format!(
          "Unknown selector section type: {selector_type}"
        )))
      }
    };
    let selector_section = OneSimpleSelector {
      selector_type: selector_selector_type,
      value,
    };
    self.simple_selectors.push(selector_section);
    Ok(())
  }
}

impl Selector {
  pub fn generate_to_string_buf(&self, buf: &mut String) {
    for selector in self.simple_selectors.iter() {
      match selector.selector_type {
        OneSimpleSelectorType::TypeSelector => {
          buf.push_str(&selector.value);
        }
        OneSimpleSelectorType::ClassSelector => {
          buf.push('.');
          buf.push_str(&selector.value);
        }
        OneSimpleSelectorType::IdSelector => {
          buf.push('#');
          buf.push_str(&selector.value);
        }
        OneSimpleSelectorType::AttributeSelector => {
          buf.push('[');
          buf.push_str(&selector.value);
          buf.push(']');
        }
        OneSimpleSelectorType::PseudoClassSelector => {
          buf.push(':');
          buf.push_str(&selector.value);
        }
        OneSimpleSelectorType::PseudoElementSelector => {
          buf.push_str("::");
          buf.push_str(&selector.value);
        }
        OneSimpleSelectorType::UniversalSelector => {
          buf.push('*');
        }
        OneSimpleSelectorType::Combinator => {
          buf.push(' ');
          buf.push_str(&selector.value);
          buf.push(' ');
        }
        OneSimpleSelectorType::UnknownText => {
          buf.push_str(&selector.value);
        }
      }
    }
  }
}

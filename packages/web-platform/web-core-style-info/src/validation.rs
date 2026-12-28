/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

//! Checked reading of the style sections of a bundle from untrusted bytes.

use crate::raw_style_info::{ArchivedRawStyleInfo, ArchivedRule, RawStyleInfo};
use crate::raw_style_info_map::{ArchivedRawStyleInfoMap, RawStyleInfoMap};
use rkyv::bytecheck::CheckBytes;
use rkyv::validation::check_archived_root_with_context;
use rkyv::validation::validators::ArchiveValidator;
use rkyv::{AlignedVec, Archive};

/// The deepest nesting of rules a section may have. A rule of a style sheet is
/// at depth 1.
pub const MAX_RULE_DEPTH: usize = 64;

/// Bounds the recursion of the validator. Each level of rules takes one level
/// of it, and the values around and inside the rules take a few more.
const MAX_VALIDATION_DEPTH: usize = MAX_RULE_DEPTH + 8;

/// Why the bytes of a section were rejected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckError {
  /// The bytes are not a valid archive. Carries the message of the validator.
  InvalidArchive(String),
  /// The rules are nested deeper than [`MAX_RULE_DEPTH`].
  RuleNestingTooDeep,
}

impl std::fmt::Display for CheckError {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    match self {
      Self::InvalidArchive(reason) => write!(f, "invalid style info archive: {reason}"),
      Self::RuleNestingTooDeep => {
        write!(f, "rules are nested over {MAX_RULE_DEPTH} levels deep")
      }
    }
  }
}

impl std::error::Error for CheckError {}

/// A copy of the bytes of a section, with the alignment its archived types need.
pub struct AlignedSection(AlignedVec);

impl AlignedSection {
  pub fn new(bytes: &[u8]) -> Self {
    let mut aligned = AlignedVec::with_capacity(bytes.len());
    aligned.extend_from_slice(bytes);
    Self(aligned)
  }
}

/// Checks the bytes of a `StyleInfo` section.
pub fn check_style_info(section: &AlignedSection) -> Result<&ArchivedRawStyleInfo, CheckError> {
  let style_info = check_archive::<RawStyleInfo>(section, MAX_VALIDATION_DEPTH)?;
  check_rule_depth(style_info)?;
  Ok(style_info)
}

/// Checks the bytes of a `CustomSectionsStyleInfo` section.
pub fn check_style_info_map(
  section: &AlignedSection,
) -> Result<&ArchivedRawStyleInfoMap, CheckError> {
  let map = check_archive::<RawStyleInfoMap>(section, MAX_VALIDATION_DEPTH + 1)?;
  for style_info in map.name_to_style_info.values() {
    check_rule_depth(style_info)?;
  }
  Ok(map)
}

fn check_archive<T>(section: &AlignedSection, max_depth: usize) -> Result<&T::Archived, CheckError>
where
  T: Archive,
  for<'a> T::Archived: CheckBytes<ArchiveValidator<'a>>,
  for<'a> <T::Archived as CheckBytes<ArchiveValidator<'a>>>::Error: std::fmt::Display,
{
  let mut validator = ArchiveValidator::with_max_depth(&section.0, max_depth);
  check_archived_root_with_context::<T, _>(&section.0, &mut validator)
    .map_err(|e| CheckError::InvalidArchive(e.to_string()))
}

fn check_rule_depth(style_info: &ArchivedRawStyleInfo) -> Result<(), CheckError> {
  let mut pending: Vec<(&ArchivedRule, usize)> = style_info
    .css_id_to_style_sheet
    .values()
    .flat_map(|style_sheet| style_sheet.rules.iter().map(|rule| (rule, 1)))
    .collect();
  while let Some((rule, depth)) = pending.pop() {
    if depth > MAX_RULE_DEPTH {
      return Err(CheckError::RuleNestingTooDeep);
    }
    pending.extend(rule.nested_rules.iter().map(|child| (child, depth + 1)));
  }
  Ok(())
}

#[cfg(all(test, feature = "encode"))]
mod tests {
  use super::*;
  use crate::css_property::ParsedDeclaration;
  use crate::raw_style_info::{
    DeclarationBlock, OneSimpleSelector, OneSimpleSelectorType, Rule, RulePrelude, RuleType,
    Selector,
  };
  use rkyv::de::deserializers::SharedDeserializeMap;
  use rkyv::Deserialize;

  fn rule(rule_type: RuleType, nested_rules: Vec<Rule>) -> Rule {
    Rule {
      rule_type,
      prelude: RulePrelude {
        selector_list: vec![Selector {
          simple_selectors: vec![OneSimpleSelector {
            selector_type: OneSimpleSelectorType::ClassSelector,
            value: "a-class-name-stored-out-of-line".to_string(),
          }],
        }],
      },
      declaration_block: DeclarationBlock {
        declarations: vec![
          ParsedDeclaration::new("width".to_string(), "calc(100% - 10rpx)".to_string()),
          ParsedDeclaration::new("--custom-property".to_string(), "red".to_string()),
        ],
      },
      nested_rules,
    }
  }

  /// A style info whose deepest rule is at `depth`.
  fn style_info(depth: usize) -> RawStyleInfo {
    let mut nested = rule(RuleType::Declaration, vec![]);
    for _ in 1..depth {
      nested = rule(RuleType::KeyFrames, vec![nested]);
    }
    let mut style_info = RawStyleInfo::default();
    style_info.append_import(1, 2);
    style_info.push_rule(1, nested);
    style_info.style_content_str_size_hint = 42;
    style_info
  }

  fn style_info_map(depth: usize) -> RawStyleInfoMap {
    let mut map = RawStyleInfoMap::default();
    map.insert("shallow".to_string(), style_info(1));
    map.insert("nested".to_string(), style_info(depth));
    map
  }

  fn check_bytes(bytes: &[u8]) -> Result<(), CheckError> {
    check_style_info(&AlignedSection::new(bytes)).map(|_| ())
  }

  fn check_map_bytes(bytes: &[u8]) -> Result<(), CheckError> {
    check_style_info_map(&AlignedSection::new(bytes)).map(|_| ())
  }

  fn assert_selector(rule: &ArchivedRule) {
    let selector = &rule.prelude.selector_list[0].simple_selectors[0];
    assert_eq!(selector.value, "a-class-name-stored-out-of-line");
  }

  #[test]
  fn accepts_a_serialized_style_info() {
    // One byte in front, so that the bytes are not aligned.
    let mut bytes = vec![0];
    bytes.extend_from_slice(&style_info(2).to_bytes().unwrap());
    let section = AlignedSection::new(&bytes[1..]);

    let archived = check_style_info(&section).unwrap();
    assert_eq!(archived.style_content_str_size_hint, 42);
    let style_sheet = archived.css_id_to_style_sheet.get(&1).unwrap();
    assert_eq!(style_sheet.imports.as_slice(), [2]);
    assert_selector(&style_sheet.rules[0]);
    assert_selector(&style_sheet.rules[0].nested_rules[0]);

    let decoded: RawStyleInfo = archived
      .deserialize(&mut SharedDeserializeMap::new())
      .unwrap();
    let rule = &decoded.css_id_to_style_sheet[&1].rules[0];
    assert!(rule.rule_type == RuleType::KeyFrames);
    let declaration = &rule.declaration_block.declarations[1];
    assert_eq!(declaration.property_id.to_string(), "--custom-property");
  }

  #[test]
  fn accepts_a_serialized_style_info_map() {
    let section = AlignedSection::new(&style_info_map(2).to_bytes().unwrap());
    let archived = check_style_info_map(&section).unwrap();
    assert_eq!(archived.name_to_style_info.len(), 2);
    let nested = archived.name_to_style_info.get("nested").unwrap();
    assert_selector(&nested.css_id_to_style_sheet.get(&1).unwrap().rules[0]);
  }

  #[test]
  fn rejects_truncated_input() {
    let bytes = style_info(2).to_bytes().unwrap();
    for len in 0..bytes.len() {
      assert!(check_bytes(&bytes[..len]).is_err(), "length {len}");
    }
    let bytes = style_info_map(2).to_bytes().unwrap();
    for len in 0..bytes.len() {
      assert!(check_map_bytes(&bytes[..len]).is_err(), "length {len}");
    }
  }

  #[test]
  fn does_not_panic_on_flipped_bits() {
    let mut bytes = style_info(2).to_bytes().unwrap();
    let mut rejected = 0;
    for bit in 0..bytes.len() * 8 {
      bytes[bit / 8] ^= 1 << (bit % 8);
      let section = AlignedSection::new(&bytes);
      match check_style_info(&section) {
        // A flipped bit in the text of a string can leave a valid archive,
        // which then has to be safe to read.
        Ok(archived) => {
          let _: RawStyleInfo = archived
            .deserialize(&mut SharedDeserializeMap::new())
            .unwrap();
        }
        Err(_) => rejected += 1,
      }
      bytes[bit / 8] ^= 1 << (bit % 8);
    }
    assert!(rejected > 0);
    assert!(check_bytes(&bytes).is_ok());
  }

  #[test]
  fn rejects_bytes_that_are_not_an_archive() {
    for len in [0, 1, 16, 64, 1024] {
      assert!(matches!(
        check_bytes(&vec![0xFF; len]),
        Err(CheckError::InvalidArchive(_))
      ));
      assert!(matches!(
        check_map_bytes(&vec![0xFF; len]),
        Err(CheckError::InvalidArchive(_))
      ));
    }
  }

  #[test]
  fn limits_the_nesting_of_rules() {
    let at_limit = style_info(MAX_RULE_DEPTH).to_bytes().unwrap();
    assert_eq!(check_bytes(&at_limit), Ok(()));
    let over_limit = style_info(MAX_RULE_DEPTH + 1).to_bytes().unwrap();
    assert_eq!(
      check_bytes(&over_limit),
      Err(CheckError::RuleNestingTooDeep)
    );

    let at_limit = style_info_map(MAX_RULE_DEPTH).to_bytes().unwrap();
    assert_eq!(check_map_bytes(&at_limit), Ok(()));
    let over_limit = style_info_map(MAX_RULE_DEPTH + 1).to_bytes().unwrap();
    assert_eq!(
      check_map_bytes(&over_limit),
      Err(CheckError::RuleNestingTooDeep)
    );
  }

  #[test]
  fn stops_the_validator_before_it_exhausts_the_stack() {
    fn with_stack<T: Send + 'static>(size: usize, f: impl FnOnce() -> T + Send + 'static) -> T {
      std::thread::Builder::new()
        .stack_size(size)
        .spawn(f)
        .unwrap()
        .join()
        .unwrap()
    }
    // Building and serializing the nested rules recurses too, and needs a large
    // stack.
    let bytes = with_stack(256 << 20, || style_info(8000).to_bytes().unwrap());
    let result = with_stack(256 << 10, move || check_bytes(&bytes));
    assert!(matches!(result, Err(CheckError::InvalidArchive(_))));
  }
}

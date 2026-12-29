/**
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */
use super::raw_style_info::{
  ArchivedRawStyleInfo, ArchivedStyleSheet, OneSimpleSelectorType, RawStyleInfo, Rule, StyleSheet,
};
use fnv::{FnvHashMap, FnvHashSet};
use rkyv::de::deserializers::SharedDeserializeMap;
use rkyv::Deserialize;

/// The rules of a style sheet, yielded as owned `Rule`s one at a time.
///
/// Boxed rather than generic so that the decoder is compiled once for both the
/// owned and the archived `RawStyleInfo`.
pub(crate) type Rules<'a> = Box<dyn Iterator<Item = Result<Rule, wasm_bindgen::JsError>> + 'a>;

pub struct FlattenedStyleSheet<'a> {
  pub(crate) imported_by: Vec<i32>,
  pub(crate) rules: Rules<'a>,
}

pub struct FlattenedStyleInfo<'a> {
  pub(crate) css_id_to_style_sheet: FnvHashMap<i32, FlattenedStyleSheet<'a>>,
  pub(crate) style_content_str_size_hint: usize,
}

/// A style sheet of a `RawStyleInfo`, owned or archived.
trait StyleSheetSource<'a> {
  fn imports(&self) -> &[i32];
  fn into_rules(self) -> Rules<'a>;
}

impl StyleSheetSource<'static> for StyleSheet {
  fn imports(&self) -> &[i32] {
    &self.imports
  }
  fn into_rules(self) -> Rules<'static> {
    Box::new(self.rules.into_iter().map(Ok))
  }
}

impl<'a> StyleSheetSource<'a> for &'a ArchivedStyleSheet {
  fn imports(&self) -> &[i32] {
    &self.imports
  }
  /// Deserializes the rules one at a time, so that only the rule being decoded
  /// is alive in linear memory instead of the whole `RawStyleInfo`.
  fn into_rules(self) -> Rules<'a> {
    Box::new(self.rules.iter().map(|rule| {
      let mut rule: Rule = rule
        .deserialize(&mut SharedDeserializeMap::new())
        .map_err(|e| wasm_bindgen::JsError::new(&format!("Failed to decode Rule: {e:?}")))?;
      strip_attribute_selector_brackets(&mut rule);
      Ok(rule)
    }))
  }
}

/// `encodeCSS` stores an attribute selector with its brackets (`[data-x="1"]`),
/// while the decoder writes the brackets around the value itself.
///
/// This is done for the archived rules only: the encoder decodes the owned
/// `RawStyleInfo` to compute `style_content_str_size_hint`, which is part of the
/// encoded bytes.
fn strip_attribute_selector_brackets(rule: &mut Rule) {
  for simple_selector in rule
    .prelude
    .selector_list
    .iter_mut()
    .flat_map(|selector| selector.simple_selectors.iter_mut())
  {
    if simple_selector.selector_type == OneSimpleSelectorType::AttributeSelector {
      if let Some(content) = simple_selector
        .value
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
      {
        simple_selector.value = content.to_string();
      }
    }
  }
}

impl From<RawStyleInfo> for FlattenedStyleInfo<'static> {
  fn from(style_info: RawStyleInfo) -> Self {
    flatten(
      style_info.css_id_to_style_sheet,
      style_info.style_content_str_size_hint,
    )
  }
}

impl<'a> From<&'a ArchivedRawStyleInfo> for FlattenedStyleInfo<'a> {
  fn from(style_info: &'a ArchivedRawStyleInfo) -> Self {
    // Built the way rkyv deserializes the map (same capacity, same insertion
    // order), so that it iterates in the same order as `RawStyleInfo`'s and the
    // style content comes out the same.
    let mut css_id_to_style_sheet = FnvHashMap::with_capacity_and_hasher(
      style_info.css_id_to_style_sheet.len(),
      Default::default(),
    );
    for (css_id, style_sheet) in style_info.css_id_to_style_sheet.iter() {
      css_id_to_style_sheet.insert(*css_id, style_sheet);
    }
    flatten(
      css_id_to_style_sheet,
      style_info.style_content_str_size_hint as usize,
    )
  }
}

fn flatten<'a, S: StyleSheetSource<'a>>(
  mut css_id_to_style_sheet: FnvHashMap<i32, S>,
  style_content_str_size_hint: usize,
) -> FlattenedStyleInfo<'a> {
  // Step 1. Topological sorting
  /*
   * kahn's algorithm
   * 1. The RawStyleInfo is already equivalent to a adjacency list. (cssId, import)
   * 2. The RawStyleInfo is a DAG therefore we don't need to do cyclic detection
   */
  let mut in_degree_map: FnvHashMap<i32, i32> = FnvHashMap::default();
  let mut sorted_css_ids: Vec<i32> = Vec::with_capacity(css_id_to_style_sheet.len());
  let mut imported_by_map: FnvHashMap<i32, FnvHashSet<i32>> = FnvHashMap::default();
  let mut flattened_style_info = FlattenedStyleInfo {
    css_id_to_style_sheet: FnvHashMap::default(),
    style_content_str_size_hint,
  };

  for (css_id, style_sheet) in css_id_to_style_sheet.iter() {
    in_degree_map.entry(*css_id).or_insert(0);
    for imported_css_id in style_sheet.imports().iter() {
      let in_degree = in_degree_map.entry(*imported_css_id).or_insert(0);
      *in_degree += 1;
    }
  }

  // Initialize the queue with nodes having in-in_degree of 0
  for (css_id, in_degree) in in_degree_map.iter() {
    if *in_degree == 0 {
      sorted_css_ids.push(*css_id);
    }
  }

  let mut index = 0;
  // Process the queue in place
  while index < sorted_css_ids.len() {
    let css_id = sorted_css_ids[index];
    index += 1;
    // Decrease the in-in_degree of all imported CSS files
    if let Some(style_sheet) = css_id_to_style_sheet.get(&css_id) {
      for imported_css_id in style_sheet.imports().iter() {
        let in_degree = in_degree_map.entry(*imported_css_id).or_insert(1);
        *in_degree -= 1;
        if *in_degree == 0 {
          sorted_css_ids.push(*imported_css_id);
        }
      }
    }
  }

  // Step 2. generate deps;
  for css_id in sorted_css_ids.iter() {
    if let Some(style_sheet) = css_id_to_style_sheet.get(css_id) {
      // mark it is imported by itself
      imported_by_map.entry(*css_id).or_default().insert(*css_id);
      let current_css_id_imported_by = imported_by_map.get(css_id).unwrap().clone();
      for importing_css_id in style_sheet.imports().iter() {
        let importing_css_id_imported_by = imported_by_map.entry(*importing_css_id).or_default();
        importing_css_id_imported_by.extend(current_css_id_imported_by.iter().cloned());
      }
    }
  }

  // Step 3. generate flattened style info
  for css_id in sorted_css_ids.iter() {
    if let Some(style_sheet) = css_id_to_style_sheet.remove(css_id) {
      let imported_by_set = imported_by_map.get(css_id).unwrap();
      let imported_by: Vec<i32> = imported_by_set.iter().cloned().collect();
      let flattened_style_sheet = FlattenedStyleSheet {
        imported_by,
        rules: style_sheet.into_rules(),
      };
      flattened_style_info
        .css_id_to_style_sheet
        .insert(*css_id, flattened_style_sheet);
    }
  }

  flattened_style_info
}

#[cfg(test)]
mod tests {
  use super::super::raw_style_info::StyleSheet;
  use super::{FlattenedStyleInfo, RawStyleInfo};
  use fnv::FnvHashSet;

  #[test]
  fn test_flatten_style_info() {
    let mut style_info: RawStyleInfo = RawStyleInfo::new();
    style_info.css_id_to_style_sheet.insert(
      1,
      StyleSheet {
        rules: vec![],
        imports: vec![2],
      },
    );
    style_info.css_id_to_style_sheet.insert(
      2,
      StyleSheet {
        rules: vec![],
        imports: vec![3],
      },
    );
    style_info.css_id_to_style_sheet.insert(
      3,
      StyleSheet {
        rules: vec![],
        imports: vec![],
      },
    );

    let flattened_info: FlattenedStyleInfo = style_info.into();

    // Since the output is a Vec, we need to find the items.
    // The order is not guaranteed, so we'll check for existence and properties.
    assert_eq!(flattened_info.css_id_to_style_sheet.len(), 3);

    let _sheet1 = flattened_info
      .css_id_to_style_sheet
      .iter()
      .find(|(_, s)| s.imported_by.contains(&1) && s.imported_by.len() == 1)
      .unwrap();
    let _sheet2 = flattened_info
      .css_id_to_style_sheet
      .iter()
      .find(|(_, s)| s.imported_by.contains(&2) && s.imported_by.len() == 2)
      .unwrap();
    let _sheet3 = flattened_info
      .css_id_to_style_sheet
      .iter()
      .find(|(_, s)| s.imported_by.contains(&3) && s.imported_by.len() == 3)
      .unwrap();

    let imported_by_1: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&1)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();
    let imported_by_2: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&2)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();
    let imported_by_3: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&3)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();

    let expected_imported_by_1: FnvHashSet<i32> = [1].iter().cloned().collect();
    let expected_imported_by_2: FnvHashSet<i32> = [1, 2].iter().cloned().collect();
    let expected_imported_by_3: FnvHashSet<i32> = [1, 2, 3].iter().cloned().collect();

    assert_eq!(imported_by_1, expected_imported_by_1);
    assert_eq!(imported_by_2, expected_imported_by_2);
    assert_eq!(imported_by_3, expected_imported_by_3);
  }

  #[test]
  fn test_flatten_style_info_empty() {
    let style_info: RawStyleInfo = RawStyleInfo::new();
    let flattened_info: FlattenedStyleInfo = style_info.into();
    assert!(flattened_info.css_id_to_style_sheet.is_empty());
  }

  #[test]
  fn test_flatten_style_info_diamond() {
    let mut style_info: RawStyleInfo = RawStyleInfo::new();
    // 1 -> 2, 1 -> 3
    style_info.css_id_to_style_sheet.insert(
      1,
      StyleSheet {
        rules: vec![],
        imports: vec![2, 3],
      },
    );
    // 2 -> 4
    style_info.css_id_to_style_sheet.insert(
      2,
      StyleSheet {
        rules: vec![],
        imports: vec![4],
      },
    );
    // 3 -> 4
    style_info.css_id_to_style_sheet.insert(
      3,
      StyleSheet {
        rules: vec![],
        imports: vec![4],
      },
    );
    // 4 -> []
    style_info.css_id_to_style_sheet.insert(
      4,
      StyleSheet {
        rules: vec![],
        imports: vec![],
      },
    );

    let flattened_info: FlattenedStyleInfo = style_info.into();

    let imported_by_4: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&4)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();
    let expected_imported_by_4: FnvHashSet<i32> = [1, 2, 3, 4].iter().cloned().collect();
    assert_eq!(imported_by_4, expected_imported_by_4);
  }

  #[test]
  fn test_flatten_style_info_disjoint() {
    let mut style_info: RawStyleInfo = RawStyleInfo::new();
    // 1 -> 2
    style_info.css_id_to_style_sheet.insert(
      1,
      StyleSheet {
        rules: vec![],
        imports: vec![2],
      },
    );
    style_info.css_id_to_style_sheet.insert(
      2,
      StyleSheet {
        rules: vec![],
        imports: vec![],
      },
    );
    // 3 -> 4
    style_info.css_id_to_style_sheet.insert(
      3,
      StyleSheet {
        rules: vec![],
        imports: vec![4],
      },
    );
    style_info.css_id_to_style_sheet.insert(
      4,
      StyleSheet {
        rules: vec![],
        imports: vec![],
      },
    );

    let flattened_info: FlattenedStyleInfo = style_info.into();

    let imported_by_2: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&2)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();
    let expected_imported_by_2: FnvHashSet<i32> = [1, 2].iter().cloned().collect();
    assert_eq!(imported_by_2, expected_imported_by_2);

    let imported_by_4: FnvHashSet<i32> = flattened_info
      .css_id_to_style_sheet
      .get(&4)
      .unwrap()
      .imported_by
      .iter()
      .cloned()
      .collect();
    let expected_imported_by_4: FnvHashSet<i32> = [3, 4].iter().cloned().collect();
    assert_eq!(imported_by_4, expected_imported_by_4);
  }

  #[test]
  fn test_flatten_style_info_cycle() {
    let mut style_info: RawStyleInfo = RawStyleInfo::new();
    // 1 -> 2
    style_info.css_id_to_style_sheet.insert(
      1,
      StyleSheet {
        rules: vec![],
        imports: vec![2],
      },
    );
    // 2 -> 1 (cycle)
    style_info.css_id_to_style_sheet.insert(
      2,
      StyleSheet {
        rules: vec![],
        imports: vec![1],
      },
    );

    let flattened_info: FlattenedStyleInfo = style_info.into();

    // In a cycle, topological sort might fail or produce partial results depending on implementation.
    // Kahn's algorithm will output nodes with 0 in-degree.
    // Here both 1 and 2 have in-degree 1.
    // So sorted_css_ids will be empty.
    // And flattened_info will be empty.

    assert!(flattened_info.css_id_to_style_sheet.is_empty());
  }
}

#[cfg(all(test, feature = "encode"))]
mod archived_tests {
  use super::super::raw_style_info::{RawStyleInfo, Rule, RulePrelude, Selector};
  use super::super::style_info_decoder::{DecodeOptions, StyleInfoDecoder};

  /// Decodes the archived form of a style sheet with the single rule
  /// `<sections> { width: 1px }`.
  fn decode_archived(sections: &[(&str, &str)], entry_name: Option<&str>) -> String {
    let mut selector = Selector::new();
    for (selector_type, value) in sections {
      selector
        .push_one_selector_section(selector_type.to_string(), value.to_string())
        .unwrap();
    }
    let mut prelude = RulePrelude::new();
    prelude.push_selector(selector);
    let mut rule = Rule::new("StyleRule".to_string()).unwrap();
    rule.set_prelude(prelude);
    rule.push_declaration("width".to_string(), "1px".to_string());
    let mut raw_style_info = RawStyleInfo::new();
    raw_style_info.push_rule(0, rule);

    let bytes = rkyv::to_bytes::<_, 1024>(&raw_style_info).unwrap();
    // SAFETY: the bytes were just written from a `RawStyleInfo`.
    let archived = unsafe { rkyv::archived_root::<RawStyleInfo>(&bytes) };
    StyleInfoDecoder::from_archived(
      archived,
      DecodeOptions {
        entry_name: entry_name.map(str::to_string),
        config_enable_css_selector: true,
        transform_vw: false,
        transform_vh: false,
        transform_rem: false,
        transform_sp: false,
        chunk_style_content: false,
      },
    )
    .unwrap()
    .style_content
  }

  #[test]
  fn attribute_selector_has_one_pair_of_brackets() {
    for content in [
      "data-x",
      "data-x=a",
      "data-x=\"1\"",
      "data-x~=\"1\"",
      "data-x|=\"1\"",
      "data-x^=\"1\"",
      "data-x$=\"1\"",
      "data-x*=\"1\"",
      "data-x=\"1\"i",
      "data-x=a s",
      "*|data-x",
      "data-x=\"[1]\"",
    ] {
      let expected = format!("[{content}]:not([l-e-name]){{width:1px;}}");
      // The value as `encodeCSS` stores it, and as the content alone.
      for stored in [format!("[{content}]"), content.to_string()] {
        assert_eq!(
          decode_archived(&[("AttributeSelector", &stored)], None),
          expected
        );
      }
    }
  }

  #[test]
  fn attribute_selector_in_a_complex_selector() {
    assert_eq!(
      decode_archived(
        &[
          ("PseudoClassSelector", "root"),
          ("Combinator", ">"),
          ("ClassSelector", "a"),
          ("AttributeSelector", "[data-x=\"1\"]"),
          ("AttributeSelector", "[data-y]"),
          ("PseudoClassSelector", "not([data-z])"),
          ("PseudoElementSelector", "before"),
        ],
        Some("lazy")
      ),
      "[part=\"page\"] > .a[data-x=\"1\"][data-y]:not([data-z])[l-e-name=\"lazy\"]::before{width:1px;}"
    );
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The Lynx tags whose document element has another name.
//!
//! `svg` is the component `lynx-svg` in the document, because the tag `svg` is
//! left for the SVG element itself. `input` and `textarea` are `x-input` and
//! `x-textarea`, web-core's element names.
//!
//! As in web-core, one table serves element creation, the tag read and a
//! `StyleInfo` type selector. Nothing else is mapped, also as in web-core: a
//! selector query's selector and a stylesheet that arrives as text reach the
//! document unchanged, so the type selector `svg` finds no element and
//! `lynx-svg` does.
//!
//! The table is read both ways, so a page that creates `x-input` itself reads
//! `input` back. web-core answers `x-input-ng` there and native Lynx the tag
//! the element was created under.
//!
//! The element names live here so that a bundle decoder and a runtime that
//! defines those elements name them from one definition; a list's and its
//! cell's because the Element PAPI's placeholders are made and freed by them
//! (`element.rs`).

pub(crate) const LIST_TAG: &str = "list";
pub(crate) const LIST_CELL_TAG: &str = "list-item";
pub const SVG_TAG: &str = "lynx-svg";
pub(crate) const INPUT_TAGS: [&str; 2] = ["x-input", "x-input-ng"];
pub(crate) const TEXTAREA_TAGS: [&str; 2] = ["x-textarea", "x-textarea-ng"];

const TAGS: [(&str, &str); 3] = [
  ("svg", SVG_TAG),
  ("input", INPUT_TAGS[0]),
  ("textarea", TEXTAREA_TAGS[0]),
];

#[must_use]
pub fn document_tag(lynx_tag: &str) -> &str {
  TAGS
    .iter()
    .find(|(lynx, _)| *lynx == lynx_tag)
    .map_or(lynx_tag, |&(_, document)| document)
}

#[must_use]
pub fn lynx_tag(document_tag: &str) -> &str {
  TAGS
    .iter()
    .find(|(_, document)| *document == document_tag)
    .map_or(document_tag, |&(lynx, _)| lynx)
}

#[cfg(test)]
mod tests {
  use super::{TAGS, document_tag, lynx_tag};

  #[test]
  fn svg_input_and_textarea_are_the_mapped_tags() {
    assert_eq!(TAGS.len(), 3);
    assert_eq!(document_tag("svg"), "lynx-svg");
    assert_eq!(lynx_tag("lynx-svg"), "svg");
    assert_eq!(document_tag("input"), "x-input");
    assert_eq!(lynx_tag("x-input"), "input");
    assert_eq!(document_tag("textarea"), "x-textarea");
    assert_eq!(lynx_tag("x-textarea"), "textarea");
    for tag in [
      "view",
      "image",
      "x-svg",
      "SVG",
      "lynx-svg",
      "x-input",
      "x-input-ng",
      "x-textarea",
      "x-textarea-ng",
      "INPUT",
    ] {
      assert_eq!(document_tag(tag), tag);
    }
    for tag in [
      "view",
      "svg",
      "x-svg",
      "input",
      "textarea",
      "x-input-ng",
      "x-textarea-ng",
    ] {
      assert_eq!(lynx_tag(tag), tag);
    }
  }
}

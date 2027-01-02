// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! [`ComputedTextReader`] serves a fixed list of longhands for many nodes in
//! one pass, for a caller that forwards computed values of a whole page.
//! Reading by name parses the name and serializes the value on every call,
//! while stylo's style sharing and rule cache leave a page of thousands of
//! elements with a few distinct `ComputedValues`. The reader resolves the
//! names once and answers a node with a handle to its `ComputedValues`, so
//! equal handles mean equal texts. A value is serialized when its text is
//! first asked for, once per style. Whether a value is the initial one is
//! answered by stylo's typed comparison, which the caller names beside the
//! longhand (stylo has one function per longhand and none that takes a
//! `LonghandId`), so a caller interested in what a style changes serializes
//! that alone. The reader keeps each style it has read alive, so an address
//! never names two styles while the reader exists, and it borrows the
//! document, so it cannot outlive a mutation.
//! Only longhands whose resolved value is a function of the computed style
//! alone are served: the layout-resolved lengths of `width`, `height`,
//! `margin-*` and `padding-*`, the position-try longhands and every logical
//! longhand (whose physical side can be one of those) read as `None`, as do
//! a shorthand, a custom property and a name `computed_style_text` refuses.

use std::borrow::Cow;

use rustc_hash::FxHashMap;
use stylo::properties::{ComputedValues, LonghandId, PropertyDeclarationId, PropertyId};
use stylo::servo_arc::Arc;
use stylo::values::resolved;

use super::{UsedBoxValue, accepts_position_try};
use crate::tree::document::{Document, NodeId};

const NO_TEXT: (u32, u32) = (1, 0);

#[derive(Debug)]
pub struct ResolvedLonghands(Vec<Option<(LonghandId, LonghandEquals)>>);

impl ResolvedLonghands {
  #[must_use]
  pub fn new(properties: impl IntoIterator<Item = (&'static str, LonghandEquals)>) -> Self {
    let longhands = properties
      .into_iter()
      .map(|(name, equals)| {
        let parsed = PropertyId::parse_enabled_for_all_content(name).ok()?;
        let PropertyDeclarationId::Longhand(longhand) = parsed.as_shorthand().err()? else {
          return None;
        };
        (!longhand.is_logical()
          && UsedBoxValue::of(longhand).is_none()
          && !accepts_position_try(longhand))
        .then_some((longhand, equals))
      })
      .collect();
    Self(longhands)
  }
}

fn serialize(style: &ComputedValues, longhand: LonghandId, texts: &mut String) -> (u32, u32) {
  let start = texts.len();
  let mut context = resolved::Context {
    style,
    for_property: PropertyId::NonCustom(longhand.into()),
    current_longhand: Some(longhand),
  };
  if style
    .computed_or_resolved_value(longhand, Some(&mut context), texts)
    .is_err()
  {
    return NO_TEXT;
  }
  match (u32::try_from(start), u32::try_from(texts.len())) {
    (Ok(start), Ok(end)) => (start, end),
    _ => NO_TEXT,
  }
}

impl Document {
  #[must_use]
  pub fn initial_style_text(&self, property: &str) -> Option<String> {
    let parsed = PropertyId::parse_enabled_for_all_content(property).ok()?;
    let PropertyDeclarationId::Longhand(longhand) = parsed.as_shorthand().err()? else {
      return None;
    };
    Some(
      self
        .device()
        .default_computed_values()
        .computed_value_to_string(PropertyDeclarationId::Longhand(longhand)),
    )
  }

  #[must_use]
  pub fn computed_text_reader(
    &self,
    properties: impl IntoIterator<Item = (&'static str, LonghandEquals)>,
  ) -> ComputedTextReader<'_> {
    let resolved = ResolvedLonghands::new(properties);
    ComputedTextReader {
      document: self,
      longhands: Cow::Owned(resolved.0),
      seen: FxHashMap::default(),
      styles: Vec::new(),
      spans: FxHashMap::default(),
      texts: String::new(),
    }
  }

  #[must_use]
  pub fn computed_text_reader_of<'a>(
    &'a self,
    resolved: &'a ResolvedLonghands,
  ) -> ComputedTextReader<'a> {
    ComputedTextReader {
      document: self,
      longhands: Cow::Borrowed(&resolved.0),
      seen: FxHashMap::default(),
      styles: Vec::new(),
      spans: FxHashMap::default(),
      texts: String::new(),
    }
  }
}

pub type LonghandEquals = fn(&ComputedValues, &ComputedValues) -> bool;

pub struct ComputedTextReader<'a> {
  document: &'a Document,
  longhands: Cow<'a, [Option<(LonghandId, LonghandEquals)>]>,
  seen: FxHashMap<usize, ReadStyle>,
  styles: Vec<Arc<ComputedValues>>,
  spans: FxHashMap<(ReadStyle, usize), (u32, u32)>,
  texts: String,
}

impl core::fmt::Debug for ComputedTextReader<'_> {
  fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    f.debug_struct("ComputedTextReader")
      .field("properties", &self.longhands.len())
      .field("styles", &self.styles.len())
      .finish_non_exhaustive()
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ReadStyle(u32);

impl ComputedTextReader<'_> {
  pub fn read(&mut self, id: NodeId) -> Option<ReadStyle> {
    let data = self.document.get(id)?.borrow_computed_style()?;
    let style = data.styles.primary.as_ref()?;
    let address = std::ptr::from_ref::<ComputedValues>(style).addr();
    if let Some(known) = self.seen.get(&address) {
      return Some(*known);
    }
    let read = ReadStyle(u32::try_from(self.styles.len()).ok()?);
    self.styles.push(Arc::clone(style));
    self.seen.insert(address, read);
    Some(read)
  }

  #[must_use]
  pub fn is_initial(&self, style: ReadStyle, property: usize) -> bool {
    let Some(Some((_, equals))) = self.longhands.get(property) else {
      return false;
    };
    self
      .styles
      .get(style.0 as usize)
      .is_some_and(|style| equals(style, self.document.device().default_computed_values()))
  }

  pub fn text(&mut self, style: ReadStyle, property: usize) -> Option<&str> {
    let (longhand, _) = (*self.longhands.get(property)?)?;
    let values = self.styles.get(style.0 as usize)?;
    let texts = &mut self.texts;
    let (start, end) = *self
      .spans
      .entry((style, property))
      .or_insert_with(|| serialize(values, longhand, texts));
    self.texts.get(start as usize..end as usize)
  }
}

#[cfg(test)]
mod tests {
  use stylo::properties::ComputedValues;

  use super::LonghandEquals;
  use crate::test_common::Doc;

  fn never(_: &ComputedValues, _: &ComputedValues) -> bool {
    false
  }

  #[test]
  fn an_initial_value_reads_like_the_computed_value_of_an_initial_element() {
    let mut doc = Doc::with_css("view { all: initial; }");
    let element = doc.el(doc.root, "view");
    doc.flush();
    for property in [
      "background-color",
      "background-position-x",
      "border-top-left-radius",
      "opacity",
      "transform",
      "transform-origin",
      "z-index",
      "object-fit",
      "will-change",
      "offset-path",
      "overflow-x",
    ] {
      assert_eq!(
        doc.dom.initial_style_text(property),
        doc.dom.computed_style_text(element, property, true),
        "{property}"
      );
    }
    assert_eq!(doc.dom.initial_style_text("background"), None);
    assert_eq!(doc.dom.initial_style_text("no-such-property"), None);
  }

  #[test]
  fn a_value_is_initial_by_its_computed_value_and_not_by_who_declared_it() {
    let mut doc = Doc::with_css(
      "page { visibility: hidden }
             .same { opacity: 1; transform: none; scroll-snap-type: none }
             .other { opacity: 0.5; transform: rotate(10deg) }",
    );
    let same = doc.el(doc.root, "view.same");
    let other = doc.el(doc.root, "view.other");
    doc.flush();

    let mut reader = doc.dom.computed_text_reader([
      ("opacity", ComputedValues::opacity_equals as LonghandEquals),
      ("transform", ComputedValues::transform_equals),
      ("scroll-snap-type", ComputedValues::scroll_snap_type_equals),
      ("visibility", ComputedValues::visibility_equals),
      ("margin-left", ComputedValues::margin_left_equals),
    ]);
    let mut initial = |node| {
      let style = reader.read(node).expect("styled");
      [0, 1, 2, 3, 4, 5].map(|at| reader.is_initial(style, at))
    };
    assert_eq!(initial(same), [true, true, true, false, false, false]);
    assert_eq!(initial(other), [false, false, true, false, false, false]);
  }

  #[test]
  fn the_text_reader_answers_as_computed_style_text_once_per_style() {
    let mut doc = Doc::with_css(
      "page { display: flex; width: 400px; height: 400px; color: rgb(0, 128, 0) }
             .a { width: 10px; height: 10px; background-color: rgb(1, 2, 3);
                  border-top-color: currentcolor; border-top-left-radius: 2px;
                  transform: rotate(10deg); opacity: 0.5 }
             .b { color: rgb(9, 9, 9); border-top-color: currentcolor }",
    );
    let first = doc.el(doc.root, "view.a");
    let second = doc.el(doc.root, "view.a");
    let other = doc.el(doc.root, "view.b");
    let unstyled = doc.dom.create_element("view");
    doc.flush();

    let properties = [
      "background-color",
      "border-top-color",
      "border-top-left-radius",
      "transform",
      "opacity",
      "visibility",
      "margin-left",
      "width",
      "top",
      "margin-inline-start",
      "border",
      "--x",
      "rotate",
      "nonesuch",
    ];
    let mut reader = doc
      .dom
      .computed_text_reader(properties.map(|name| (name, never as LonghandEquals)));
    let one = reader.read(first).expect("styled");
    let two = reader.read(second).expect("styled");
    let three = reader.read(other).expect("styled");
    let root = reader.read(doc.root).expect("styled");
    assert_eq!(one, two);
    assert_ne!(one, three);
    assert_eq!(reader.read(unstyled), None);
    assert_eq!(reader.text(one, properties.len()), None);

    for (node, read) in [(first, one), (other, three), (doc.root, root)] {
      for (at, property) in properties.iter().enumerate() {
        let served = !matches!(
          *property,
          "margin-left" | "width" | "top" | "margin-inline-start" | "--x"
        );
        let expected = served
          .then(|| doc.dom.computed_style_text(node, property, true))
          .flatten();
        assert_eq!(
          reader.text(read, at).map(str::to_owned),
          expected,
          "{property}"
        );
      }
    }
    assert_eq!(reader.text(three, 1), Some("rgb(9, 9, 9)"));
    assert_eq!(reader.text(one, 1), Some("rgb(0, 128, 0)"));
  }
}

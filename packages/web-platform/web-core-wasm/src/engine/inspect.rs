// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What an inspector asks of the engine beyond the element members: the kind
//! of a node, its box as numbers, its matched styles, and the style sheets the
//! inspector writes.
//!
//! The card is in the engine's document alone, so an inspector reads it here.
//! The answers are numbers, strings and flat arrays of them; the objects of the
//! inspector's protocol are made in TypeScript. They are those of the last
//! flush.
//!
//! `matched_styles` answers one flat list of strings, which
//! `ts/shared/matched-styles.ts` reads. A list in it is its length followed by
//! its entries, every number is in decimal, and a flag is `0` or `1`:
//!
//! ```text
//! declarations  the inline style's
//! rule*         to the end, in cascade order, the weakest first
//!
//! rule          origin, sheet, index, selectors, declarations
//! origin        `user-agent`, `user` or `author`
//! sheet         the number of an inspector sheet, or empty for any other
//! index         the rule's index in that sheet (`SheetRule`), or empty
//! selectors     length, then per selector: text, whether it matches
//! declarations  length, then per declaration: name, value, whether important
//! ```
//!
//! `inspector_sheet_rule` answers the `declarations` of one rule of an inspector
//! sheet, named by that index, whether it matches an element or not.
//!
//! Presentational hints, which a component sets on its own element, are not in
//! it.
//!
//! An inspector sheet is an author sheet of the document, after those mounted
//! before it and before the adopted ones. It is named by a number that no later
//! sheet gets. Creating one needs a loaded bundle, because loading may replace
//! the document, whose sheets no other document takes.

use web_core_engine::link::{
  BoxModelError, MatchedDeclaration, MountedSheet, Node, NodeId, StylesheetOrigin,
};

use super::{BundleError, Engine};

const DOCUMENT_NODE: u32 = 9;
const DOCUMENT_FRAGMENT_NODE: u32 = 11;
const ELEMENT_NODE: u32 = 1;
const TEXT_NODE: u32 = 3;

#[derive(Debug, Default)]
pub(super) struct InspectorSheets(Vec<Option<MountedSheet>>);

impl InspectorSheets {
  fn get(&self, sheet: u32) -> Result<&MountedSheet, String> {
    self
      .0
      .get(sheet as usize)
      .and_then(Option::as_ref)
      .ok_or_else(|| no_sheet(sheet))
  }

  fn take(&mut self, sheet: u32) -> Result<(&mut Option<MountedSheet>, MountedSheet), String> {
    self
      .0
      .get_mut(sheet as usize)
      .and_then(|slot| slot.take().map(|mounted| (slot, mounted)))
      .ok_or_else(|| no_sheet(sheet))
  }
}

fn no_sheet(sheet: u32) -> String {
  format!("no inspector sheet has the number {sheet}")
}

pub(crate) fn node_type(node: &Node) -> u32 {
  if node.is_element() {
    ELEMENT_NODE
  } else if node.is_text_node() {
    TEXT_NODE
  } else if node.is_shadow_root() {
    DOCUMENT_FRAGMENT_NODE
  } else {
    DOCUMENT_NODE
  }
}

fn flag(value: bool) -> String {
  u8::from(value).to_string()
}

fn write_declarations(fields: &mut Vec<String>, declarations: Vec<MatchedDeclaration>) {
  fields.push(declarations.len().to_string());
  for declaration in declarations {
    fields.extend([
      declaration.name,
      declaration.value,
      flag(declaration.important),
    ]);
  }
}

impl Engine {
  pub(crate) fn box_model(&self, node: NodeId) -> Result<Vec<f64>, BoxModelError> {
    let model = self.document.box_model(node)?;
    let quads = [model.content, model.padding, model.border, model.margin];
    #[expect(
      clippy::cast_precision_loss,
      reason = "a box size in CSS px is far inside f64's integers"
    )]
    let size = [model.width, model.height].map(|side| side as f64);
    Ok(
      quads
        .into_iter()
        .flatten()
        .map(f64::from)
        .chain(size)
        .collect(),
    )
  }

  pub(crate) fn matched_styles(&self, node: NodeId) -> Option<Vec<String>> {
    let (numbers, sheets): (Vec<usize>, Vec<&MountedSheet>) = self
      .inspector_sheets
      .0
      .iter()
      .enumerate()
      .filter_map(|(number, sheet)| Some((number, sheet.as_ref()?)))
      .unzip();
    let matched = self.document.matched_styles(node, &sheets)?;
    let mut fields = Vec::new();
    write_declarations(&mut fields, matched.inline.unwrap_or_default());
    for rule in matched.rules {
      let origin = match rule.origin {
        StylesheetOrigin::UserAgent => "user-agent",
        StylesheetOrigin::User => "user",
        StylesheetOrigin::Author => "author",
      };
      let [sheet, index] = rule.sheet.map_or_else(Default::default, |rule| {
        [numbers[rule.sheet], rule.index].map(|number| number.to_string())
      });
      fields.extend([origin.to_owned(), sheet, index]);
      fields.push(rule.selectors.len().to_string());
      for selector in rule.selectors {
        fields.extend([selector.text, flag(selector.matches)]);
      }
      write_declarations(&mut fields, rule.declarations);
    }
    Some(fields)
  }

  pub(crate) fn inspector_sheet_rule(
    &self,
    sheet: u32,
    index: usize,
  ) -> Result<Option<Vec<String>>, String> {
    let sheet = self.inspector_sheets.get(sheet)?;
    let rule = self.document.sheet_rule(sheet, index);
    Ok(rule.map(|declarations| {
      let mut fields = Vec::new();
      write_declarations(&mut fields, declarations);
      fields
    }))
  }

  pub(crate) fn create_inspector_sheet(&mut self, css: &str) -> Result<u32, BundleError> {
    if self.entry_sheet.is_none() {
      return Err(BundleError::NotLoaded);
    }
    let sheets = &mut self.inspector_sheets.0;
    let number = u32::try_from(sheets.len()).expect("an inspector writes fewer sheets");
    sheets.push(Some(self.document.append_stylesheet(css)));
    Ok(number)
  }

  pub(crate) fn replace_inspector_sheet(&mut self, sheet: u32, css: &str) -> Result<(), String> {
    let (slot, mounted) = self.inspector_sheets.take(sheet)?;
    *slot = Some(self.document.replace_stylesheet(mounted, css));
    Ok(())
  }

  pub(crate) fn remove_inspector_sheet(&mut self, sheet: u32) -> Result<(), String> {
    let (_, mounted) = self.inspector_sheets.take(sheet)?;
    self.document.remove_rules(mounted);
    Ok(())
  }
}

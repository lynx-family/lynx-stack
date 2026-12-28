// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What an inspector asks of a loaded card: the node of a wire id, the kinds of
//! nodes with the shadow tree and the text node of a field, the box model, the
//! matched styles as `ts/shared/matched-styles.ts` reads them, a rule of an
//! inspector's sheet by its index, and such a sheet, which changes the cascade and the layout until it is
//! removed.

use web_core_engine::link::NodeId;

use super::bundle::shown_card;
use super::{Page, ROOT};
use crate::engine::{BundleError, Engine, node_type};
use crate::fixtures;

fn card() -> (Page, NodeId) {
  shown_card(&fixtures::sections("basic-class-selector"))
}

fn styles(page: &Page, node: NodeId) -> Vec<String> {
  page.engine.matched_styles(node).expect("a styled element")
}

fn value(page: &Page, node: NodeId, property: &str) -> String {
  page
    .engine
    .document()
    .computed_style_text(node, property, false)
    .expect("a computed value")
}

fn type_of(page: &Page, node: NodeId) -> u32 {
  node_type(page.engine.document().get(node).expect("live"))
}

#[test]
fn a_node_and_its_wire_id_lead_to_each_other() {
  let (mut page, view) = card();
  let hidden = page.el(ROOT, "view", "display: none");
  page.flush();
  let wire = page.engine.wire_id(view).expect("a drawn element");
  assert_eq!(page.engine.node_of(wire), Some(view));
  assert_eq!(page.engine.wire_id(hidden), None);
  assert_eq!(page.engine.node_of(9999), None);
}

#[test]
fn the_shadow_tree_and_the_text_node_of_a_field_are_found() {
  let (mut page, _) = card();
  let field = page.el(ROOT, "x-input", "width: 50px; height: 20px");
  let loose = page.text(ROOT, "loose");
  page.flush();
  let document = page.engine.document();
  assert_eq!(type_of(&page, document.root_node().id()), 9);
  assert_eq!(type_of(&page, field), 1);
  assert_eq!(type_of(&page, loose), 3);
  let children = document.get(ROOT).expect("the page").child_ids();
  assert!(children.ends_with(&[field, loose]));

  let root = document
    .shadow_root(field)
    .expect("a field has a shadow root");
  assert_eq!(type_of(&page, root), 11);
  assert_eq!(document.shadow_host(root), Some(field));
  assert_eq!(document.shadow_root(ROOT), None);
  assert_eq!(document.shadow_host(field), None);
  let mut below = vec![root];
  let mut texts = 0;
  while let Some(node) = below.pop() {
    let node = document.get(node).expect("live");
    assert_eq!(node.text().is_some(), node_type(node) == 3);
    texts += usize::from(node.text().is_some());
    below.extend(node.child_ids());
  }
  assert!(
    texts > 0,
    "the field's text is a text node of its shadow tree"
  );
}

#[test]
fn the_box_model_is_four_quads_and_a_size() {
  let (mut page, view) = card();
  let boxed = page.el(
    view,
    "view",
    "position: absolute; left: 10px; top: 20px; width: 40px; height: 30px; \
     box-sizing: border-box; margin: 1px; border: 2px solid red; padding: 3px",
  );
  let hidden = page.el(view, "view", "display: none");
  page.flush();
  let quad = |left, top, right, bottom| [left, top, right, top, right, bottom, left, bottom];
  let mut expected = [
    quad(16.0, 26.0, 46.0, 46.0),
    quad(13.0, 23.0, 49.0, 49.0),
    quad(11.0, 21.0, 51.0, 51.0),
    quad(10.0, 20.0, 52.0, 52.0),
  ]
  .concat();
  expected.extend([40.0, 30.0]);
  assert_eq!(page.engine.box_model(boxed), Ok(expected));
  let error = page.engine.box_model(hidden).expect_err("no box");
  assert_eq!(error.to_string(), "Could not compute box model.");
}

#[test]
fn the_matched_styles_are_the_inline_ones_and_the_rules_in_cascade_order() {
  let (mut page, view) = card();
  let removed = page.engine.create_inspector_sheet("").expect("a sheet");
  let sheet = page
    .engine
    .create_inspector_sheet(".none {} .none, .basic { height: 7px; --gap: 2px !important }")
    .expect("a sheet");
  page
    .engine
    .remove_inspector_sheet(removed)
    .expect("mounted");
  page
    .engine
    .document_mut()
    .set_attribute(view, "style", "opacity: 0.5; width: 9px !important");
  page.flush();

  let fields = styles(&page, view);
  let inline = ["2", "opacity", "0.5", "0", "width", "9px", "1"];
  assert_eq!(fields[..7], inline);
  let own = [
    "author",
    &sheet.to_string(),
    "1",
    "2",
    ".none",
    "0",
    ".basic",
    "1",
    "2",
    "height",
    "7px",
    "0",
    "--gap",
    "2px",
    "1",
  ];
  let (rest, last) = fields[7..].split_at(fields.len() - 7 - own.len());
  assert_eq!(last, own, "the inspector's rule is the strongest");
  assert_eq!(rest[0], "user-agent");
  let card_rule = rest
    .iter()
    .rposition(|field| field == "author")
    .expect("the card's rule");
  assert_eq!(rest[card_rule + 1..card_rule + 3], ["", ""]);
  assert!(rest[card_rule + 4].contains(".basic"), "{rest:?}");

  let text = page.text(view, "x");
  page.flush();
  assert_eq!(page.engine.matched_styles(text), None);
}

#[test]
fn an_inspector_sheet_changes_the_style_and_the_layout_until_it_is_removed() {
  let (mut page, view) = card();
  let before = page.engine.box_model(view);
  let sheet = page
    .engine
    .create_inspector_sheet(".basic { width: 30px; opacity: 0.5 }")
    .expect("a sheet");
  let dump = page.flush().expect("the change");
  assert!(dump.contains("set-layout 1 x=0 y=0 w=30 h=100"), "{dump}");
  assert_eq!(value(&page, view, "opacity"), "0.5");

  page
    .engine
    .replace_inspector_sheet(sheet, ".basic { width: 20px }")
    .expect("mounted");
  let dump = page.flush().expect("the change");
  assert!(dump.contains("set-layout 1 x=0 y=0 w=20 h=100"), "{dump}");
  assert_eq!(value(&page, view, "opacity"), "1");

  page.engine.remove_inspector_sheet(sheet).expect("mounted");
  page.flush().expect("the change");
  assert_eq!(page.engine.box_model(view), before);
}

#[test]
fn a_rule_of_an_inspector_sheet_answers_its_declarations() {
  let (mut page, _) = card();
  let sheet = page
    .engine
    .create_inspector_sheet(".none {} .basic { width: 150rpx; --gap: 2px !important }")
    .expect("a sheet");
  let rule = |index| page.engine.inspector_sheet_rule(sheet, index);
  let texts = |fields: &[&str]| {
    let fields: Vec<String> = fields.iter().map(|field| (*field).to_owned()).collect();
    Ok(Some(fields))
  };
  assert_eq!(rule(0), texts(&["0"]));
  assert_eq!(
    rule(1),
    texts(&["2", "width", "150rpx", "0", "--gap", "2px", "1"])
  );
  assert_eq!(rule(2), Ok(None));
  assert_eq!(
    page.engine.inspector_sheet_rule(9, 0),
    Err("no inspector sheet has the number 9".to_owned())
  );
}

#[test]
fn an_inspector_sheet_is_named_by_a_number_no_other_gets() {
  let (mut page, _) = card();
  let first = page.engine.create_inspector_sheet("").expect("a sheet");
  page.engine.remove_inspector_sheet(first).expect("mounted");
  let second = page.engine.create_inspector_sheet("").expect("a sheet");
  assert_ne!(first, second);
  let gone = Err(format!("no inspector sheet has the number {first}"));
  assert_eq!(page.engine.remove_inspector_sheet(first), gone);
  assert_eq!(page.engine.replace_inspector_sheet(first, ""), gone);
  assert_eq!(page.engine.replace_inspector_sheet(second, ""), Ok(()));
}

#[test]
fn an_engine_without_a_card_takes_no_inspector_sheet() {
  let mut engine: Engine = Page::new("").engine;
  assert!(matches!(
    engine.create_inspector_sheet(""),
    Err(BundleError::NotLoaded)
  ));
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! HTML's popover UA rules ([`crate::link::html::popover`]) in the Lynx page:
//! under the Lynx UA sheet, against the Lynx tags' own rules, and with HTML's
//! `<dialog>` ([`crate::link::html::dialog`]).

#![allow(clippy::float_cmp)] // Authored pixel sizes lay out exactly.

use crate::link::html::dialog::{DIALOG_TAG, close, show_modal};
use crate::link::stylo::properties::PropertyId;
use crate::link::stylo::values::computed::Display;
use crate::link::{MethodCall, MethodOutcome, NodeId};

use super::test_support::{child, display, document, element_under, style_of, with_config};
use super::{LynxDocument, PageConfig};

fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
  let id = PropertyId::parse_enabled_for_all_content(property)
    .unwrap_or_else(|()| panic!("unknown property `{property}`"));
  let declaration = id
    .as_shorthand()
    .err()
    .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
  style_of(document, element).computed_value_to_string(declaration)
}

fn rect(document: &LynxDocument, element: NodeId) -> (f32, f32, f32, f32) {
  let rect = document
    .bounding_client_rect(element)
    .expect("a rendered element");
  (
    rect.origin.x,
    rect.origin.y,
    rect.size.width,
    rect.size.height,
  )
}

fn is_modal(document: &LynxDocument, dialog: NodeId) -> bool {
  document
    .top_layer()
    .any(|entry| entry.element() == dialog && entry.blocks_document())
}

fn popover_dialog(document: &mut LynxDocument) -> NodeId {
  let dialog = child(document, DIALOG_TAG, "font-size: 10px");
  document.set_attribute(dialog, "popover", "manual");
  element_under(
    document,
    dialog,
    "view",
    "width: 100px; height: 50px; flex-shrink: 0",
  );
  dialog
}

#[test]
fn a_showing_popover_dialog_gets_html_s_popover_box_on_the_top_layer() {
  for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
    let mut document = with_config(PageConfig {
      default_display_linear: linear,
      ..PageConfig::default()
    });
    let dialog = popover_dialog(&mut document);
    document.layout();
    assert_eq!(
      display(&document, dialog),
      Display::None,
      "linear: {linear}"
    );

    document
      .show_popover(dialog)
      .expect("a connected manual popover");
    document.layout();
    assert_eq!(display(&document, dialog), expected, "linear: {linear}");
    for (property, value_) in [
      ("position", "fixed"),
      ("top", "0px"),
      ("left", "0px"),
      ("width", "fit-content"),
      ("margin-top", "auto"),
      ("border-top-style", "solid"),
      ("border-top-width", "3px"),
      ("padding-top", "2.5px"),
      ("overflow-y", "scroll"),
      ("background-color", "rgb(255, 255, 255)"),
      ("color", "rgb(0, 0, 0)"),
    ] {
      assert_eq!(value(&document, dialog, property), value_, "{property}");
    }
    assert_eq!(rect(&document, dialog), (141.0, 333.0, 111.0, 61.0));
    assert!(document.in_top_layer(dialog));
    assert!(!is_modal(&document, dialog));

    document.hide_popover(dialog).expect("a showing popover");
    document.layout();
    assert_eq!(
      display(&document, dialog),
      Display::None,
      "linear: {linear}"
    );
  }
}

#[test]
fn a_lynx_tag_keeps_its_own_rules_over_html_s_popover_rules() {
  let mut document = document();
  let view = child(&mut document, "view", "");
  document.set_attribute(view, "popover", "");
  document.layout();
  assert_eq!(display(&document, view), Display::Linear);
  for (property, expected) in [
    ("position", "relative"),
    ("border-top-width", "0px"),
    ("overflow-y", "visible"),
    ("padding-top", "4px"),
    ("margin-top", "auto"),
    ("width", "fit-content"),
    ("background-color", "rgb(255, 255, 255)"),
  ] {
    assert_eq!(value(&document, view, property), expected, "{property}");
  }
}

#[test]
fn author_rules_win_over_the_popover_box() {
  let mut document = document();
  document.add_adopted_stylesheet("dialog { padding: 7px; background-color: rgb(1, 2, 3); }");
  let dialog = popover_dialog(&mut document);
  document
    .show_popover(dialog)
    .expect("a connected manual popover");
  document.layout();
  assert_eq!(value(&document, dialog, "padding-top"), "7px");
  assert_eq!(value(&document, dialog, "background-color"), "rgb(1, 2, 3)");
}

#[test]
fn a_dialog_is_modal_or_a_popover_never_both() {
  let mut document = document();
  let dialog = popover_dialog(&mut document);
  document
    .show_popover(dialog)
    .expect("a connected manual popover");
  assert!(show_modal(&mut document, dialog).is_err());
  assert!(!is_modal(&document, dialog));
  document.hide_popover(dialog).expect("a showing popover");

  show_modal(&mut document, dialog).expect("a closed, connected dialog");
  assert!(document.show_popover(dialog).is_err());
  assert!(!document.popover_showing(dialog));
}

#[test]
fn a_popover_dialog_shown_modally_is_a_modal_dialog_with_the_popover_box() {
  let mut document = document();
  let dialog = popover_dialog(&mut document);
  show_modal(&mut document, dialog).expect("a closed, connected dialog");
  document.layout();
  assert_eq!(display(&document, dialog), Display::Linear);
  for (property, expected) in [
    ("position", "fixed"),
    ("top", "0px"),
    ("bottom", "0px"),
    ("left", "0px"),
    ("overflow-y", "scroll"),
    ("padding-top", "2.5px"),
    ("border-top-width", "3px"),
  ] {
    assert_eq!(value(&document, dialog, property), expected, "{property}");
  }
  assert!(
    document
      .matches(dialog, ":modal")
      .expect("a valid selector")
  );
  assert_eq!(rect(&document, dialog), (141.0, 333.0, 111.0, 61.0));
  assert!(is_modal(&document, dialog));
}

#[test]
fn closing_a_dialog_shown_as_a_popover_leaves_the_popover_showing() {
  let mut document = document();
  let dialog = popover_dialog(&mut document);
  document
    .show_popover(dialog)
    .expect("a connected manual popover");
  let shown = document.invoke_element_method(
    dialog,
    MethodCall {
      name: "show",
      params: "{}",
    },
  );
  assert_eq!(shown, MethodOutcome::Done);
  document.layout();
  assert!(document.matches(dialog, ":open").expect("a valid selector"));
  close(&mut document, dialog);
  document.layout();
  assert!(document.popover_showing(dialog));
  assert!(document.in_top_layer(dialog));
  assert_ne!(display(&document, dialog), Display::None);
}

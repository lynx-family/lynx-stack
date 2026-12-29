// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The text fields: the node of the control, what it is sent to draw text
//! with, and what stays in the engine.

use std::collections::BTreeMap;

use web_core_engine::link::{MethodCall, MethodOutcome, NodeId};
use web_core_engine::lynx::{ComponentDetail, ComponentEvent};

use super::super::FieldEdit;
use super::model::ModelNode;
use super::{AHEM, Page, ROOT, TestDocument as _};
use crate::ops::{FieldBasis, Kind};

const TAGS: [(&str, Kind); 4] = [
  ("x-input", Kind::LineControl),
  ("x-input-ng", Kind::LineControl),
  ("x-textarea", Kind::AreaControl),
  ("x-textarea-ng", Kind::AreaControl),
];

fn page(css: &str) -> Page {
  let mut page = Page::new(css);
  page
    .engine
    .register_font("Face", &AHEM.to_vec().into())
    .expect("a font");
  page
}

fn control(page: &Page) -> NodeId {
  let mut controls = page
    .model
    .nodes
    .iter()
    .filter(|(_, node)| matches!(node.kind, Kind::LineControl | Kind::AreaControl));
  let (wire, node) = controls.next().expect("a control");
  assert!(controls.next().is_none(), "one control");
  assert!(node.children.is_empty() && node.text.is_empty());
  page.engine.node_of(*wire).expect("live")
}

fn sent<'a>(page: &'a Page, node: NodeId, name: &str) -> Option<&'a str> {
  let wire = page.engine.wire_id(node).expect("numbered");
  page.model.nodes[&wire].styles.get(name).map(String::as_str)
}

#[test]
fn the_editing_host_of_a_field_is_its_control() {
  for (tag, kind) in TAGS {
    let mut page = page("");
    let field = page.el(ROOT, tag, "color: rgb(1, 2, 3); width: 90px; padding: 5px");
    page
      .engine
      .document_mut()
      .set_attribute(field, "value", "typed");
    page.flush().expect("the first screen");
    let control = control(&page);
    let wire = page.engine.wire_id(control).expect("numbered");
    assert_eq!(page.model.nodes[&wire].kind, kind, "{tag}");
    assert_eq!(sent(&page, control, "color"), Some("rgb(1, 2, 3)"), "{tag}");
    assert_eq!(sent(&page, control, "font-size"), Some("14px"));
    assert_eq!(
      sent(&page, control, "font-family"),
      Some("\"Face\", sans-serif")
    );
    page.engine.document_mut().write_style(
      field,
      "color: rgb(1, 2, 3); width: 90px; padding: 5px; font-weight: 700",
    );
    let dump = page.flush().expect("a changed value");
    assert_eq!(sent(&page, control, "font-weight"), Some("700"));
    assert!(!dump.contains("rgb(1, 2, 3)"), "{dump}");
  }
}

#[test]
fn a_control_names_the_face_of_a_card_once_it_has_loaded() {
  let mut page = page("@font-face { font-family: Card; src: url(https://a.test/a.ttf); }");
  page
    .engine
    .register_font("Later", &AHEM.to_vec().into())
    .expect("a second font");
  let field = page.el(ROOT, "x-input", "font-family: Card, serif");
  page
    .engine
    .document_mut()
    .set_attribute(field, "value", "typed");
  page.flush();
  let control = control(&page);
  assert_eq!(
    sent(&page, control, "font-family"),
    Some("Card, \"Face\", serif, \"Later\"")
  );
  let loads = page.engine.take_font_loads();
  assert_eq!(loads.len(), 1);
  assert!(
    page
      .engine
      .answer_font_load(loads[0].key, "card-0", &AHEM.to_vec().into())
  );
  page.flush();
  assert_eq!(
    sent(&page, control, "font-family"),
    Some("\"card-0\", Card, \"Face\", serif, \"Later\"")
  );
}

fn drawn(page: &Page, node: NodeId) -> &ModelNode {
  &page.model.nodes[&page.engine.wire_id(node).expect("numbered")]
}

fn field_of(page: &mut Page, tag: &str, attributes: &[(&str, &str)]) -> (NodeId, NodeId, u32) {
  let field = page.el(ROOT, tag, "width: 90px; height: 60px");
  for (name, value) in attributes {
    page.engine.document_mut().set_attribute(field, name, value);
  }
  page.flush().expect("the first screen");
  let control = control(page);
  let wire = page.engine.wire_id(control).expect("numbered");
  (field, control, wire)
}

fn events(page: &Page) -> Vec<(&'static str, ComponentDetail)> {
  let events = page.engine.components().events.take();
  events
    .into_iter()
    .filter_map(|event| match event {
      ComponentEvent::Detailed { name, detail, .. } => Some((name, detail)),
      _ => None,
    })
    .collect()
}

fn typed(version: u32, seq: u32, value: &str) -> FieldEdit {
  let end = u32::try_from(value.encode_utf16().count()).unwrap();
  FieldEdit {
    version,
    seq,
    value: value.to_owned(),
    selection: end..end,
    line_break: false,
    composing: false,
  }
}

fn input(value: &str, end: u32, is_composing: bool) -> (&'static str, ComponentDetail) {
  let detail = ComponentDetail::Input {
    value: value.to_owned(),
    selection: end..end,
    is_composing,
  };
  ("input", detail)
}

fn basis(version: u32, seen: u32) -> FieldBasis {
  FieldBasis { version, seen }
}

fn invoke(page: &mut Page, field: NodeId, name: &str, params: &str) {
  let outcome = page
    .engine
    .document_mut()
    .invoke_element_method(field, MethodCall { name, params });
  assert_eq!(outcome, MethodOutcome::Done, "{name}");
}

#[test]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn the_control_lies_over_the_border_and_the_padding_of_its_field() {
  for (tag, _) in TAGS {
    let mut page = page("");
    let style = "width: 90px; height: 60px; border: 2px solid red; padding: 3px 4px 5px 6px";
    let field = page.el(ROOT, tag, style);
    page.flush();
    let control = control(&page);
    let layout = |page: &Page| drawn(page, control).layout.expect("placed").0;
    let first = layout(&page);
    assert_eq!((first.x, first.y), (-2.0, -2.0), "{tag}");
    assert_eq!((first.width, first.height), (90.0, 60.0));
    assert_eq!((first.border.top, first.border.left), (2.0, 2.0));
    assert_eq!((first.padding.top, first.padding.left), (3.0, 6.0));
    page.engine.document_mut().write_style(
      field,
      "width: 90px; height: 60px; border: 2px solid red; padding: 13px 4px 15px 6px",
    );
    page.flush();
    assert_eq!(layout(&page).padding.top, 13.0, "{tag}");
    page.model.assert_matches(&page.engine);
  }
}

#[test]
fn the_attributes_and_the_placeholder_reach_the_control() {
  let mut page = page(".hinted::placeholder { color: rgb(0, 0, 255) }");
  let (field, control, _) = field_of(
    &mut page,
    "x-input",
    &[
      ("class", "hinted"),
      ("placeholder", "hint"),
      ("placeholder-font-size", "20px"),
      ("type", "password"),
      ("confirm-type", "search"),
    ],
  );
  let attribute = |page: &Page, name: &str| drawn(page, control).attributes.get(name).cloned();
  assert_eq!(attribute(&page, "type").as_deref(), Some("password"));
  assert_eq!(attribute(&page, "enterkeyhint").as_deref(), Some("search"));
  assert_eq!(attribute(&page, "placeholder").as_deref(), Some("hint"));
  assert_eq!(attribute(&page, "disabled"), None);
  let color = "--l-placeholder-color";
  assert_eq!(sent(&page, control, color), Some("rgb(0, 0, 255)"));
  assert_eq!(
    sent(&page, control, "--l-placeholder-font-size"),
    Some("20px")
  );

  let document = page.engine.document_mut();
  document.set_attribute(field, "disabled", "");
  document.set_attribute(field, "type", "digit");
  document.set_attribute(field, "value", "x");
  page.flush();
  assert_eq!(attribute(&page, "disabled").as_deref(), Some(""));
  assert_eq!(attribute(&page, "type").as_deref(), Some("text"));
  assert_eq!(attribute(&page, "inputmode").as_deref(), Some("numeric"));
  assert_eq!(
    sent(&page, control, color),
    Some("rgb(0, 0, 255)"),
    "kept while the value hides it"
  );
  page.engine.document_mut().remove_attribute(field, "class");
  page.engine.document_mut().set_attribute(field, "value", "");
  page
    .engine
    .document_mut()
    .set_attribute(field, "disabled", "false");
  page.flush();
  assert_eq!(attribute(&page, "disabled"), None);
  assert_eq!(sent(&page, control, color), Some("rgb(128, 128, 128)"));
}

#[test]
fn the_control_has_the_limit_of_its_field() {
  for (attributes, limit) in [
    (vec![], Some("140")),
    (vec![("maxlength", "3.9")], Some("3")),
    (vec![("maxlength", "-1")], None),
    (vec![("maxlength", "none")], None),
  ] {
    let mut page = page("");
    let (field, control, _) = field_of(&mut page, "x-textarea", &attributes);
    let sent = |page: &Page| drawn(page, control).attributes.get("maxlength").cloned();
    assert_eq!(sent(&page).as_deref(), limit, "{attributes:?}");
    page
      .engine
      .document_mut()
      .set_attribute(field, "maxlength", "7");
    page.flush().expect("a new limit");
    assert_eq!(sent(&page).as_deref(), Some("7"));
  }
}

#[test]
fn the_hints_follow_the_field_as_web_core_has_them() {
  let given = [
    ("autocomplete", "email"),
    ("spell-check", "false"),
    ("show-soft-input-onfocus", ""),
  ];
  for (tag, names, on, off) in [
    (
      "x-input",
      ["autocomplete", "spellcheck"],
      [Some("email"), Some("true")],
      [None, Some("false")],
    ),
    (
      "x-textarea",
      ["virtualkeyboardpolicy", "spellcheck"],
      [Some("auto"), None],
      [Some("manual"), None],
    ),
  ] {
    let mut page = page("");
    let (field, control, _) = field_of(&mut page, tag, &[]);
    let read = |page: &Page| {
      let attributes = &drawn(page, control).attributes;
      names.map(|name| attributes.get(name).cloned())
    };
    assert_eq!(read(&page), [None, None], "{tag}");
    for (name, value) in given {
      page.engine.document_mut().set_attribute(field, name, value);
    }
    page.flush().expect("the hints");
    assert_eq!(read(&page), on.map(|value| value.map(str::to_owned)));
    for (name, _) in given {
      page.engine.document_mut().remove_attribute(field, name);
    }
    page.flush().expect("no hints");
    assert_eq!(read(&page), off.map(|value| value.map(str::to_owned)));
  }
}

#[test]
fn an_unsized_field_is_twenty_characters_wide() {
  const ROBOTO: &[u8] =
    include_bytes!("../../../../web-core-engine/tests/fixtures/Roboto-Regular.ttf");
  for (tag, height) in [("x-input", 18.47), ("x-textarea", 36.92)] {
    let mut page = Page::new("");
    page
      .engine
      .register_font("Roboto", &ROBOTO.to_vec().into())
      .expect("Roboto registers");
    let field = page.el(ROOT, tag, "align-self: flex-start");
    for value in ["", "a", &"a longer line than the field\n".repeat(9)] {
      page
        .engine
        .document_mut()
        .set_attribute(field, "value", value);
      page.flush();
      for node in [field, control(&page)] {
        let (layout, _) = drawn(&page, node).layout.expect("laid out");
        let size = (layout.width, layout.height);
        assert!((size.0 - 138.8).abs() < 0.05, "{tag} {value:?} {size:?}");
        assert!((size.1 - height).abs() < 0.05, "{tag} {value:?} {size:?}");
      }
    }
  }
}

#[test]
fn a_readonly_field_takes_the_focus_and_gives_back_an_edit() {
  let mut page = page("");
  let attributes = [("readonly", ""), ("value", "kept")];
  let (_, control, wire) = field_of(&mut page, "x-input", &attributes);
  page.engine.focus_field(wire, true);
  page.flush();
  assert_eq!(page.engine.document().focused(), Some(control));
  assert!(matches!(events(&page)[..], [("focus", _)]));
  let version = drawn(&page, control).field.as_ref().unwrap().2.version;
  page.engine.edit_field(wire, &typed(version, 1, "kept!"));
  page.flush().expect("the correction");
  assert_eq!(drawn(&page, control).field.as_ref().unwrap().0, "kept");
  assert_eq!(events(&page), []);
}

#[test]
fn an_edit_is_judged_by_the_component_and_only_a_correction_is_answered() {
  let mut page = page("");
  let attributes = [("maxlength", "3"), ("value", "a")];
  let (_, control, wire) = field_of(&mut page, "x-input", &attributes);
  assert_eq!(
    drawn(&page, control).field,
    Some(("a".to_owned(), 1..1, basis(1, 0))),
    "the value a card gave"
  );
  page.engine.focus_field(wire, true);
  assert!(page.flush().is_none(), "the control knows its own focus");
  let value = ComponentDetail::Value {
    value: "a".to_owned(),
  };
  assert_eq!(events(&page), [("focus", value.clone())]);

  page.engine.edit_field(wire, &typed(1, 1, "ab"));
  assert!(page.flush().is_none(), "an accepted edit is not answered");
  assert_eq!(events(&page), [input("ab", 2, false)]);

  page.engine.edit_field(wire, &typed(1, 2, "abcd"));
  page.flush().expect("a correction");
  let shown = |page: &Page| drawn(page, control).field.clone().expect("a value");
  assert_eq!(shown(&page), ("abc".to_owned(), 3..3, basis(1, 2)));
  page.engine.edit_field(wire, &typed(1, 3, "abcde"));
  page.flush().expect("a second correction");
  assert_eq!(shown(&page), ("abc".to_owned(), 3..3, basis(1, 3)));
  assert_eq!(events(&page), [input("abc", 3, false)]);

  let mut middle = typed(1, 4, "axyzbc");
  middle.selection = 4..4;
  page.engine.edit_field(wire, &middle);
  page.flush().expect("a correction");
  assert_eq!(shown(&page), ("abc".to_owned(), 1..1, basis(1, 4)));

  let mut enter = typed(1, 5, "abc");
  enter.line_break = true;
  page.engine.edit_field(wire, &enter);
  page.flush();
  let value = |text: &str| ComponentDetail::Value {
    value: text.to_owned(),
  };
  assert_eq!(events(&page), [("confirm", value("abc"))]);
  page.engine.focus_field(wire, false);
  assert!(page.flush().is_none());
  assert_eq!(events(&page), [("blur", value("abc"))]);
}

#[test]
fn a_script_write_has_a_new_version_and_an_older_report_is_ignored() {
  let mut page = page("");
  let (field, control, wire) = field_of(&mut page, "x-textarea", &[]);
  page.engine.focus_field(wire, true);
  page.engine.edit_field(wire, &typed(0, 1, "one"));
  let dump = page.flush().expect("the placeholder's box goes");
  assert!(!dump.contains("field"), "{dump}");
  events(&page);
  invoke(&mut page, field, "setValue", r#"{"value":"new","index":1}"#);
  let shown = |page: &Page| drawn(page, control).field.clone().expect("a value");
  page.flush().expect("the write");
  assert_eq!(shown(&page), ("new".to_owned(), 1..1, basis(1, 1)));
  events(&page);
  page.engine.edit_field(wire, &typed(0, 3, "one!!"));
  assert!(page.flush().is_none());
  assert!(events(&page).is_empty(), "a report of the older version");
  page.engine.edit_field(wire, &typed(1, 4, "newer"));
  page.flush();
  assert_eq!(events(&page), [input("newer", 5, false)]);
}

#[test]
fn a_composition_is_judged_whole_at_its_end() {
  let mut page = page("");
  let attributes = [("maxlength", "3"), ("send-composing-input", "")];
  let (_, control, wire) = field_of(&mut page, "x-input", &attributes);
  page.engine.focus_field(wire, true);
  page.engine.edit_field(wire, &typed(0, 1, "ab"));
  page.flush();
  events(&page);
  for (seq, value) in [(2, "abni"), (3, "abnih")] {
    let mut step = typed(0, seq, value);
    step.composing = true;
    page.engine.edit_field(wire, &step);
    assert!(page.flush().is_none(), "no answer while composing");
    let end = u32::try_from(value.len()).unwrap();
    assert_eq!(events(&page), [input(value, end, true)]);
    assert_eq!(
      page.engine.document().text_input_state().composition,
      Some(2..end)
    );
  }
  page.engine.edit_field(wire, &typed(0, 4, "ab你好"));
  page.flush().expect("a correction");
  let shown = drawn(&page, control).field.clone().expect("a value");
  assert_eq!(shown, ("ab你".to_owned(), 3..3, basis(0, 4)));
  assert_eq!(events(&page), [input("ab你", 3, false)]);
}

#[test]
fn the_engine_focuses_selects_and_blurs_the_control() {
  let mut page = page("");
  let (field, control, wire) = field_of(&mut page, "x-input", &[("value", "hello")]);
  invoke(&mut page, field, "focus", "{}");
  page.flush().expect("a focus");
  assert_eq!(page.model.focused, Some(wire));
  invoke(
    &mut page,
    field,
    "setSelectionRange",
    r#"{"selectionStart":1,"selectionEnd":3}"#,
  );
  page.flush().expect("a selection");
  let shown = |page: &Page| drawn(page, control).field.clone().expect("a value");
  assert_eq!(shown(&page), ("hello".to_owned(), 1..3, basis(1, 0)));
  page.engine.focus_field(wire, true);
  page.engine.select_in_field(wire, basis(1, 1), 0..2);
  assert!(page.flush().is_none(), "what the control reports");
  assert_eq!(page.engine.document().text_input_state().selection, 0..2);
  let names: Vec<_> = events(&page).into_iter().map(|(name, _)| name).collect();
  assert_eq!(names, ["focus", "selection", "selection"]);

  page
    .engine
    .document_mut()
    .set_attribute(field, "disabled", "");
  page.flush().expect("a blur");
  assert_eq!(page.model.focused, None);
  page.engine.focus_field(wire, true);
  page.flush().expect("the engine refuses the focus");
  assert_eq!(page.model.focused, None);
}

#[test]
fn a_focus_shows_the_range_selected_without_it() {
  let mut page = page("");
  let (field, control, wire) = field_of(&mut page, "x-input", &[("value", "hello")]);
  invoke(
    &mut page,
    field,
    "setSelectionRange",
    r#"{"selectionStart":1,"selectionEnd":3}"#,
  );
  invoke(&mut page, field, "focus", "{}");
  page.flush().expect("a focus");
  assert_eq!(page.model.focused, Some(wire));
  let shown = drawn(&page, control).field.clone().expect("a value");
  assert_eq!(shown, ("hello".to_owned(), 1..3, basis(1, 0)));
}

#[test]
fn the_filters_of_a_field_are_parameters_of_its_control() {
  let mut page = page("");
  let (field, control, _) = field_of(
    &mut page,
    "x-input",
    &[("type", "number"), ("input-filter", "[a-z]")],
  );
  let sent = |page: &Page| drawn(page, control).parameters.clone();
  let expected = |filters: &[(&str, &str)]| {
    filters
      .iter()
      .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
      .collect::<BTreeMap<String, String>>()
  };
  assert_eq!(
    sent(&page),
    expected(&[("number", ""), ("input-filter", "[a-z]")])
  );
  page
    .engine
    .document_mut()
    .set_attribute(field, "type", "digit");
  invoke(&mut page, field, "setInputFilter", "{\"pattern\":\"1\"}");
  page.flush();
  assert_eq!(sent(&page), expected(&[("input-filter", "1")]));
  invoke(&mut page, field, "setInputFilter", "{\"pattern\":\"\"}");
  page.flush();
  assert_eq!(sent(&page), expected(&[]));
}

#[test]
fn a_textarea_has_no_number_filter() {
  let mut page = page("");
  let (_, control, _) = field_of(&mut page, "x-textarea", &[("type", "number")]);
  assert!(drawn(&page, control).parameters.is_empty());
}

#[test]
fn the_component_keeps_what_the_cases_of_the_page_say() {
  let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/data/field-filters.json"
  )))
  .expect("cases");
  for case in cases {
    let mut page = page("");
    let mut attributes = Vec::new();
    if case["number"].is_boolean() {
      attributes.push(("type", "number"));
    }
    if let Some(pattern) = case["pattern"].as_str() {
      attributes.push(("input-filter", pattern));
    }
    let (_, _, wire) = field_of(&mut page, "x-input", &attributes);
    page.engine.focus_field(wire, true);
    let mut edit = typed(0, 1, case["value"].as_str().expect("a value"));
    if let Some(caret) = case["caret"].as_u64() {
      let caret = u32::try_from(caret).expect("a caret");
      edit.selection = caret..caret;
    }
    page.engine.edit_field(wire, &edit);
    let state = page.engine.document().text_input_state();
    assert_eq!(
      state.value,
      case["kept"].as_str().expect("a kept value"),
      "{case}"
    );
    if let Some(caret) = case["keptCaret"].as_u64() {
      assert_eq!(
        state.selection.end,
        u32::try_from(caret).expect("a caret"),
        "{case}"
      );
    }
  }
}

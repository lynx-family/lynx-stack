// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A document author sheet that is replaced or removed through its
//! `MountedSheet`.
//!
//! Two results are not what CSS says, and each is asserted as it is.
//! CSS Animations 2 §2 has a running animation end with the last `@keyframes`
//! rule of its name; here it goes on, because stylo does not cancel an
//! animation whose rule is gone. A loaded face whose `@font-face` rule is gone
//! goes on being used, because the text context gives no font back.
//! What a changed `@keyframes` rule does is in `keyframes_change`.

#![allow(clippy::float_cmp, reason = "Ahem gives exact integral layout numbers")]

use std::borrow::Cow;

use crate::layout_engine::text::{FontBlob, FontFaceId};
use crate::style::engine::{CssDeclaration, CssKeyframe, CssRule, MountedSheet};
use crate::style::font_face::FontFaceSource;
use crate::test_common::{Doc, rgb};
use crate::tree::document::NodeId;

fn declaration<'a>(property: &'a str, value: &'a str) -> CssDeclaration<'a> {
  CssDeclaration {
    property,
    value: Cow::Borrowed(value),
    important: false,
  }
}

fn rule(doc: &Doc, selector: &str, property: &str, value: &str) -> CssRule {
  doc
    .dom
    .build_style_rule(selector, [declaration(property, value)])
    .expect("a style rule")
}

fn slide(doc: &Doc, end: &str) -> CssRule {
  let frame = |selector, value| CssKeyframe {
    selector,
    declarations: vec![declaration("transform", value)],
  };
  doc
    .dom
    .build_keyframes_rule(
      "slide",
      [frame("from", "translateX(0px)"), frame("to", end)],
    )
    .expect("a keyframes rule")
}

const RED: &str = "rgb(255, 0, 0)";
const GREEN: &str = "rgb(0, 255, 0)";
const BLUE: &str = "rgb(0, 0, 255)";

fn sheet(doc: &mut Doc, selector: &str, property: &str, value: &str) -> MountedSheet {
  let rules = vec![rule(doc, selector, property, value)];
  doc.dom.append_rules(rules)
}

#[test]
fn a_replaced_sheet_keeps_its_place_in_the_cascade_order() {
  let mut doc = Doc::new();
  let _earlier = sheet(&mut doc, "view", "color", RED);
  let replaced = sheet(&mut doc, ".old", "width", "1px");
  let _later = sheet(&mut doc, ".later", "color", BLUE);
  doc
    .dom
    .add_adopted_stylesheet(".adopted { color: rgb(1, 2, 3) }");
  let root = doc.root;
  let [plain, later, adopted] =
    ["view", "view.later", "view.adopted"].map(|spec| doc.el(root, spec));
  doc.flush();
  assert_eq!(doc.color(plain), rgb(255, 0, 0));

  let rules = vec![rule(&doc, "view", "color", GREEN)];
  let replaced = doc.dom.replace_rules(replaced, rules);
  doc.flush();
  assert_eq!(
    doc.color(plain),
    rgb(0, 255, 0),
    "wins over the earlier sheet"
  );

  let rules = vec![rule(&doc, ".later, .adopted, view", "color", GREEN)];
  let replaced = doc.dom.replace_rules(replaced, rules);
  let _appended = sheet(&mut doc, ".adopted", "color", RED);
  doc.flush();
  assert_eq!(doc.color(plain), rgb(0, 255, 0));
  assert_eq!(doc.color(later), rgb(0, 0, 255), "loses to the later sheet");
  assert_eq!(
    doc.color(adopted),
    rgb(1, 2, 3),
    "loses to an adopted sheet"
  );

  doc.dom.remove_rules(replaced);
  doc.flush();
  assert_eq!(doc.color(plain), rgb(255, 0, 0));
}

#[test]
fn a_sheet_of_css_text_has_a_place_like_one_of_rules() {
  let mut doc = Doc::new();
  let _card = sheet(&mut doc, "view", "color", RED);
  doc
    .dom
    .add_adopted_stylesheet(".adopted { color: rgb(1, 2, 3) }");
  let text = doc
    .dom
    .append_stylesheet("view, .adopted { color: rgb(0, 255, 0); width: 7px }");
  let _later = sheet(&mut doc, ".later", "color", BLUE);
  let root = doc.root;
  let [plain, later, adopted] =
    ["view", "view.later", "view.adopted"].map(|spec| doc.el(root, spec));
  doc.flush();
  assert_eq!(doc.color(plain), rgb(0, 255, 0), "wins over the card's");
  assert_eq!(doc.color(later), rgb(0, 0, 255));
  assert_eq!(
    doc.color(adopted),
    rgb(1, 2, 3),
    "loses to an adopted sheet"
  );
  doc.dom.layout();
  let laid_out = |doc: &Doc| doc.dom.rounded_layout(plain).expect("laid out").size.width;
  assert_eq!(laid_out(&doc), 7.0);

  let text = doc
    .dom
    .replace_stylesheet(text, "view { color: rgb(9, 9, 9); width: 8px } } view {");
  doc.dom.layout();
  assert_eq!(doc.color(plain), rgb(9, 9, 9));
  assert_eq!(doc.color(later), rgb(0, 0, 255), "keeps its place");
  assert_eq!(laid_out(&doc), 8.0);

  doc.dom.remove_rules(text);
  doc.flush();
  assert_eq!(doc.color(plain), rgb(255, 0, 0));
  assert_eq!(doc.value(plain, "width"), "auto");
}

#[test]
fn declarations_of_rules_that_are_gone_stop_applying() {
  let mut doc = Doc::new();
  let rules = vec![
    rule(&doc, ".box", "width", "10px"),
    rule(&doc, ".box", "height", "10px"),
  ];
  let mounted = doc.dom.append_rules(rules);
  let root = doc.root;
  let node = doc.el(root, "view.box");
  doc.flush();
  assert_eq!(
    [doc.value(node, "width"), doc.value(node, "height")],
    ["10px", "10px"]
  );

  let rules = vec![rule(&doc, ".box", "height", "30px")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  doc.flush();
  assert_eq!(
    [doc.value(node, "width"), doc.value(node, "height")],
    ["auto", "30px"]
  );

  let mounted = doc.dom.replace_rules(mounted, Vec::new());
  doc.flush();
  assert_eq!(doc.value(node, "height"), "auto");

  let rules = vec![rule(&doc, ".box", "height", "40px")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  doc.flush();
  assert_eq!(
    doc.value(node, "height"),
    "40px",
    "an empty sheet keeps its place"
  );

  doc.dom.remove_rules(mounted);
  doc.flush();
  assert_eq!(
    doc.value(node, "height"),
    "auto",
    "a removed sheet matches nothing"
  );
}

#[test]
#[should_panic(expected = "MountedSheet belongs to another Document")]
fn a_sheet_of_another_document_is_not_replaced() {
  let mounted = sheet(&mut Doc::new(), ".a", "width", "1px");
  let _ = Doc::new().dom.replace_rules(mounted, Vec::new());
}

#[test]
#[should_panic(expected = "MountedSheet belongs to another Document")]
fn a_sheet_of_another_document_is_not_removed() {
  let mounted = sheet(&mut Doc::new(), ".a", "width", "1px");
  Doc::new().dom.remove_rules(mounted);
}

fn moving() -> (Doc, NodeId, MountedSheet) {
  let mut doc = Doc::with_css(".mover { animation: slide 10s linear; width: 20px; height: 20px }");
  let rules = vec![slide(&doc, "translateX(100px)")];
  let mounted = doc.dom.append_rules(rules);
  let root = doc.root;
  let mover = doc.el(root, "view.mover");
  doc.flush();
  doc.dom.advance_animations(0.0);
  doc.dom.advance_animations(5.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(50px)");
  (doc, mover, mounted)
}

#[test]
fn a_running_animation_takes_the_new_keyframes() {
  let (mut doc, mover, mounted) = moving();
  let rules = vec![slide(&doc, "translateX(200px)")];
  let _mounted = doc.dom.replace_rules(mounted, rules);
  let root = doc.root;
  let started_after = doc.el(root, "view.mover");
  doc.flush();
  doc.dom.advance_animations(5.0);
  doc.dom.advance_animations(6.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(120px)");
  assert_eq!(
    doc.value(started_after, "transform"),
    "translateX(20px)",
    "one that starts after the replacement has the new keyframes"
  );
}

#[test]
fn a_running_animation_goes_on_when_its_keyframes_rule_is_gone() {
  let (mut doc, mover, mounted) = moving();
  doc.dom.remove_rules(mounted);
  let root = doc.root;
  let created_after = doc.el(root, "view.mover");
  doc.flush();
  doc.dom.advance_animations(6.0);
  assert_eq!(doc.value(mover, "transform"), "translateX(60px)");
  assert_eq!(
    doc.value(created_after, "transform"),
    "none",
    "no animation starts from a rule that is gone"
  );
}

const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");
const ROBOTO: &[u8] = include_bytes!("../../tests/fixtures/Roboto-Regular.ttf");

fn face(doc: &Doc, family: &str, file: &str) -> CssRule {
  doc.dom.build_font_face_rule(&format!(
    "font-family: {family}; src: url(https://example.com/{file})"
  ))
}

fn lettered(rules: impl FnOnce(&Doc) -> Vec<CssRule>) -> (Doc, NodeId, MountedSheet) {
  let mut doc = Doc::with_css(
    "page { display: flex; align-items: flex-start; width: 800px; height: 100px;
            font-family: First, Second; font-size: 10px }",
  );
  doc.define_lynx_text("text");
  let rules = rules(&doc);
  let mounted = doc.dom.append_rules(rules);
  let root = doc.root;
  let label = doc.el(root, "text");
  let run = doc.dom.create_text_node("iiii");
  doc.dom.append_child(label, run);
  (doc, label, mounted)
}

fn requested(doc: &mut Doc) -> Vec<(FontFaceId, String)> {
  doc.dom.layout();
  let requests = doc.dom.take_font_face_requests();
  requests
    .into_iter()
    .map(|request| match &request.sources[..] {
      [FontFaceSource::Url(url)] => (request.id, url.rsplit('/').next().unwrap().to_owned()),
      sources => panic!("one URL: {sources:?}"),
    })
    .collect()
}

fn files(requests: &[(FontFaceId, String)]) -> Vec<&str> {
  requests.iter().map(|(_, file)| file.as_str()).collect()
}

fn width(doc: &Doc, label: NodeId) -> f32 {
  doc.dom.rounded_layout(label).expect("laid out").size.width
}

#[test]
fn the_declared_faces_follow_the_sheet() {
  let (mut doc, label, mounted) =
    lettered(|doc| vec![face(doc, "First", "old"), face(doc, "Second", "second")]);
  let old = requested(&mut doc);
  assert_eq!(files(&old), ["old"]);

  let rules = vec![face(&doc, "Second", "second")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  let second = requested(&mut doc);
  assert_eq!(
    files(&second),
    ["second"],
    "the face that is gone hides no other"
  );
  assert_eq!(
    doc
      .dom
      .register_font_face(old[0].0, FontBlob::from_static(ROBOTO)),
    0,
    "the file of a face that is gone comes too late"
  );

  let rules = vec![face(&doc, "First", "new"), face(&doc, "Second", "second")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  let new = requested(&mut doc);
  assert_eq!(files(&new), ["new"]);
  assert_eq!(
    doc
      .dom
      .register_font_face(new[0].0, FontBlob::from_static(AHEM)),
    1
  );
  doc.dom.layout();
  assert_eq!(width(&doc, label), 40.0);

  let _mounted = doc.dom.replace_rules(mounted, Vec::new());
  assert_eq!(files(&requested(&mut doc)), [""; 0]);
}

#[test]
fn a_face_inside_an_at_rule_of_a_removed_sheet_is_no_longer_declared() {
  let (mut doc, _, _card) = lettered(|doc| vec![face(doc, "Second", "second")]);
  let mounted = doc.dom.append_stylesheet(
    "@media all { @supports (color: red) {
       @font-face { font-family: First; src: url(https://example.com/first) } } }",
  );
  assert_eq!(files(&requested(&mut doc)), ["first"]);
  doc.dom.remove_rules(mounted);
  assert_eq!(files(&requested(&mut doc)), ["second"]);
}

#[test]
fn a_face_with_another_file_takes_the_place_of_the_loaded_one() {
  let (mut doc, label, mounted) = lettered(|doc| vec![face(doc, "First", "old")]);
  let old = requested(&mut doc);
  doc
    .dom
    .register_font_face(old[0].0, FontBlob::from_static(AHEM));
  doc.dom.layout();
  assert_eq!(width(&doc, label), 40.0);

  let rules = vec![face(&doc, "First", "new")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  let new = requested(&mut doc);
  assert_eq!(files(&new), ["new"]);
  assert_eq!(
    width(&doc, label),
    40.0,
    "the loaded face until the file comes"
  );
  doc
    .dom
    .register_font_face(new[0].0, FontBlob::from_static(ROBOTO));
  doc.dom.layout();
  let narrow = width(&doc, label);
  assert!(narrow < 40.0, "{narrow}");

  doc.dom.remove_rules(mounted);
  doc.dom.layout();
  assert_eq!(
    width(&doc, label),
    narrow,
    "a loaded face is not given back"
  );
}

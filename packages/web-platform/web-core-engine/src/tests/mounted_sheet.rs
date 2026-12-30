// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A document author sheet that is replaced or removed through its
//! `MountedSheet`.
//!
//! One result is not what CSS says, and is asserted as it is. CSS Animations 2
//! §2 has a running animation end with the last `@keyframes` rule of its name;
//! here it goes on, because stylo does not cancel an animation whose rule is
//! gone. What a changed `@keyframes` rule does is in `keyframes_change`.

#![allow(clippy::float_cmp, reason = "Ahem gives exact integral layout numbers")]

use std::borrow::Cow;

use crate::style::engine::{CssDeclaration, CssKeyframe, CssRule, MountedSheet};
use crate::style::font_face::{FontFaceChanges, FontFaceId, FontFaceSource};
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

fn face(doc: &Doc, family: &str, file: &str) -> CssRule {
  doc.dom.build_font_face_rule(&format!(
    "font-family: {family}; src: url(https://example.com/{file})"
  ))
}

fn changes(doc: &mut Doc) -> (Vec<(FontFaceId, String)>, Vec<FontFaceId>) {
  let FontFaceChanges { declared, removed } = doc.dom.take_font_face_changes();
  let declared = declared
    .into_iter()
    .map(|face| match &face.sources[..] {
      [FontFaceSource::Url { url, .. }] => (face.id, url.rsplit('/').next().unwrap().to_owned()),
      sources => panic!("one URL: {sources:?}"),
    })
    .collect();
  (declared, removed)
}

fn files(declared: &[(FontFaceId, String)]) -> Vec<&str> {
  declared.iter().map(|(_, file)| file.as_str()).collect()
}

#[test]
fn a_declared_face_is_data_a_font_face_constructor_takes() {
  let mut doc = Doc::new();
  let rules = vec![
    doc.dom.build_font_face_rule(
      "font-family: \"My Font\"; font-weight: 100 900; font-style: oblique 10deg;
       font-stretch: 75%; unicode-range: U+0-7F, U+4??;
       src: local(\"My Font Regular\"), url(https://example.com/a) format(\"woff2\"),
            url(https://example.com/b)",
    ),
    face(&doc, "Bare", "c"),
    doc.dom.build_font_face_rule("font-family: Sourceless"),
  ];
  let _mounted = doc.dom.append_rules(rules);
  let FontFaceChanges { declared, removed } = doc.dom.take_font_face_changes();
  assert_eq!(removed, []);
  let [full, bare] = &declared[..] else {
    panic!("a face without a source is none: {declared:?}");
  };
  let url = |url: &str, format: Option<&str>| FontFaceSource::Url {
    url: url.to_owned(),
    format: format.map(str::to_owned),
    tech: None,
  };
  assert_eq!(full.family, "My Font");
  assert_eq!(
    full.sources,
    [
      FontFaceSource::Local("My Font Regular".to_owned()),
      url("https://example.com/a", Some("\"woff2\"")),
      url("https://example.com/b", None),
    ]
  );
  assert_eq!(full.weight.as_deref(), Some("100 900"));
  assert_eq!(full.style.as_deref(), Some("oblique 10deg"));
  assert_eq!(full.stretch.as_deref(), Some("75%"));
  assert_eq!(full.unicode_range.as_deref(), Some("U+0-7F, U+400-4FF"));
  assert_eq!(bare.family, "Bare");
  assert_eq!(
    (
      &bare.weight,
      &bare.style,
      &bare.stretch,
      &bare.unicode_range
    ),
    (&None, &None, &None, &None)
  );
}

#[test]
fn the_declared_faces_follow_the_sheet() {
  let mut doc = Doc::new();
  let rules = vec![face(&doc, "First", "old"), face(&doc, "Second", "second")];
  let mounted = doc.dom.append_rules(rules);
  let (first, removed) = changes(&mut doc);
  assert_eq!((files(&first), removed), (vec!["old", "second"], vec![]));
  assert_eq!(changes(&mut doc), (vec![], vec![]), "each is reported once");

  let rules = vec![face(&doc, "First", "new")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  let (second, mut removed) = changes(&mut doc);
  assert_eq!(files(&second), ["new"]);
  removed.sort_by_key(|id| id.number());
  assert_eq!(removed, [first[0].0, first[1].0]);

  let rules = vec![face(&doc, "Third", "unseen")];
  let mounted = doc.dom.replace_rules(mounted, rules);
  doc.dom.remove_rules(mounted);
  assert_eq!(
    changes(&mut doc),
    (vec![], vec![second[0].0]),
    "a face that came and went between two calls is in neither list"
  );
}

#[test]
fn a_face_inside_an_at_rule_of_a_removed_sheet_is_no_longer_declared() {
  let mut doc = Doc::new();
  let rules = vec![face(&doc, "Second", "second")];
  let _card = doc.dom.append_rules(rules);
  let mounted = doc.dom.append_stylesheet(
    "@media all { @supports (color: red) {
       @font-face { font-family: First; src: url(https://example.com/first) } } }",
  );
  let (declared, _) = changes(&mut doc);
  assert_eq!(files(&declared), ["second", "first"]);
  doc.dom.remove_rules(mounted);
  assert_eq!(changes(&mut doc), (vec![], vec![declared[1].0]));
}

#[test]
fn a_face_of_a_media_query_is_reported_once_the_query_matches() {
  let mut doc = Doc::new();
  doc.dom.add_adopted_stylesheet(
    "@media (min-width: 5000px) {
       @font-face { font-family: Wide; src: url(https://example.com/wide) }
     }",
  );
  assert_eq!(changes(&mut doc), (vec![], vec![]));
  doc.dom.set_viewport(6000.0, 100.0);
  let (declared, removed) = changes(&mut doc);
  assert_eq!((files(&declared), removed), (vec!["wide"], vec![]));
}

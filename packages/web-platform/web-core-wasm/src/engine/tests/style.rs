// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Forwarded computed values: what a first screen sends, incremental
//! changes, inherited values across a box-less ancestor, and an animation
//! ticked by the engine, the scrolling properties a card declares on a
//! component over the component's own, and the base values the engine assumes, as
//! the fixture `scripts/applier-check.ts` compares with the browser.

use super::{Page, ROOT, TestDocument as _};
use crate::engine::style::{self, FORWARDED};

const CSS: &str = "page { display: flex; flex-direction: column; align-items: flex-start; }
view { display: flex; flex-direction: column; align-items: flex-start; width: 40px; height: 20px; }";

fn styles_of(dump: &str, wire: u32) -> Vec<String> {
  let prefix = format!("set-style {wire} ");
  let removed = format!("remove-style {wire} ");
  dump
    .lines()
    .filter(|line| line.starts_with(&prefix) || line.starts_with(&removed))
    .map(str::to_owned)
    .collect()
}

#[test]
fn a_painted_view_sends_what_it_paints_and_nothing_else() {
  let mut page = Page::new(CSS);
  page.el(
    ROOT,
    "view",
    "background-color: rgb(1, 2, 3); border-radius: 4px; opacity: 0.5; \
         transform: rotate(90deg); box-shadow: 1px 2px 3px red",
  );
  let dump = page.flush().expect("the first screen");
  assert_eq!(
    styles_of(&dump, 1),
    [
      r#"set-style 1 "background-color" "rgb(1, 2, 3)""#,
      r#"set-style 1 "border-top-left-radius" "4px""#,
      r#"set-style 1 "border-top-right-radius" "4px""#,
      r#"set-style 1 "border-bottom-right-radius" "4px""#,
      r#"set-style 1 "border-bottom-left-radius" "4px""#,
      r#"set-style 1 "box-shadow" "rgb(255, 0, 0) 1px 2px 3px 0px""#,
      r#"set-style 1 "opacity" "0.5""#,
      r#"set-style 1 "transform" "rotate(90deg)""#,
    ]
  );
}

#[test]
fn a_change_sends_only_the_values_that_changed() {
  let mut page = Page::new(CSS);
  let view = page.el(ROOT, "view", "background-color: red; opacity: 0.5");
  page.flush();
  page
    .engine
    .document_mut()
    .write_style(view, "background-color: blue; opacity: 0.5");
  page.expect(
    r#"flush 1
set-style 1 "background-color" "rgb(0, 0, 255)"
finish 0"#,
  );
  page.engine.document_mut().write_style(view, "opacity: 0.5");
  page.expect(
    r#"flush 2
remove-style 1 "background-color"
finish 0"#,
  );
  page.engine.document_mut().write_style(view, "opacity: 0.5");
  page.expect("none");
}

#[test]
fn an_inherited_value_set_on_a_wrapper_reaches_the_boxes_below_it() {
  let mut page = Page::new(CSS);
  let outer = page.el(ROOT, "view", "width: 100px; height: 100px");
  let wrapper = page.el(outer, "wrapper", "visibility: hidden");
  page.el(wrapper, "view", "");
  let sibling = page.el(outer, "view", "");
  let dump = page.flush().expect("the first screen");
  assert_eq!(
    styles_of(&dump, 2),
    [r#"set-style 2 "visibility" "hidden""#]
  );
  assert_eq!(styles_of(&dump, 3), [] as [String; 0]);

  page
    .engine
    .document_mut()
    .write_style(outer, "width: 100px; height: 100px; visibility: hidden");
  let dump = page.flush().expect("the parent's visibility changed");
  assert_eq!(
    styles_of(&dump, 1),
    [r#"set-style 1 "visibility" "hidden""#]
  );
  let _ = sibling;
}

#[test]
fn a_transition_of_another_property_is_ticked_by_the_engine() {
  let css = CSS.to_owned() + " view { transition: z-index 100ms linear; }";
  let mut page = Page::new(&css);
  let view = page.el(ROOT, "view", "z-index: 0");
  let first = page.engine.tick(0.0, 0.0).expect("the first screen");
  page.model.apply(&first);
  page.engine.document_mut().write_style(view, "z-index: 100");
  for now in [0.0, 16.0] {
    if let Some(buffer) = page.engine.tick(now, now) {
      page.model.apply(&buffer);
    }
  }
  assert!(page.engine.wants_frame() && page.engine.next_tick().is_none());
  let frame = page
    .engine
    .tick(66.0, 66.0)
    .expect("a frame changes the value");
  let dump = crate::ops::dump(&frame);
  page.model.apply(&frame);
  assert_eq!(
    dump
      .lines()
      .filter(|line| line.starts_with("set-style"))
      .collect::<Vec<_>>(),
    [r#"set-style 1 "z-index" "50""#],
    "{dump}"
  );
  assert_eq!(frame.len(), 76, "one animating value is one small flush");
  let last = page.engine.tick(200.0, 200.0).expect("the transition ends");
  page.model.apply(&last);
  page.model.assert_matches(&page.engine);
  assert!(!page.engine.wants_frame());
}

#[test]
fn a_transition_the_engine_ticks_reports_its_events() {
  let css = CSS.to_owned()
    + " view { transition: background-color linear 100ms; } .haha { background-color: #00e; }";
  let mut page = Page::new(&css);
  let view = page.el(ROOT, "view", "");
  page.engine.tick(0.0, 0.0);
  page.engine.document_mut().set_classes(view, "haha");
  let mut events = Vec::new();
  for now in [0.0, 16.0, 66.0, 200.0] {
    page.engine.tick(now, now);
    for event in page.engine.document_mut().take_animation_events() {
      assert_eq!((event.node, &*event.name), (view, "background-color"));
      events.push(event.kind.event_type());
    }
  }
  assert_eq!(
    events,
    ["transitionrun", "transitionstart", "transitionend"]
  );
}

#[test]
fn what_the_engine_keeps_per_node_is_only_what_it_sent() {
  let mut page = Page::new(CSS);
  for _ in 0..100 {
    page.el(ROOT, "view", "");
  }
  page.flush();
  let plain = page.engine.kept_style_bytes();
  let styled = page.el(ROOT, "view", "background-color: red");
  page.flush();
  let one = page.engine.kept_style_bytes() - plain;
  assert!(one > 0 && one < 64, "one forwarded value costs {one} bytes");
  let _ = styled;
}

#[test]
fn the_scroll_margins_are_sent_and_the_snap_values_are_not() {
  let mut page = Page::new(CSS);
  let swiper = page.el(ROOT, "x-swiper", "");
  let item = page.el(swiper, "x-swiper-item", "");
  let dump = page.flush().expect("the first screen");
  assert!(!dump.contains("scroll-snap"), "{dump}");
  let wire = page.engine.wire_id(item).expect("numbered");

  page
    .engine
    .document_mut()
    .write_style(item, "scroll-margin: 1px 2px; scroll-padding-left: 10%");
  let dump = page.flush().expect("other values");
  assert_eq!(
    styles_of(&dump, wire),
    [
      format!(r#"set-style {wire} "scroll-margin-top" "1px""#),
      format!(r#"set-style {wire} "scroll-margin-right" "2px""#),
      format!(r#"set-style {wire} "scroll-margin-bottom" "1px""#),
      format!(r#"set-style {wire} "scroll-margin-left" "2px""#),
      format!(r#"set-style {wire} "scroll-padding-left" "10%""#),
    ]
  );
}

#[test]
fn only_the_runs_of_an_inline_element_state_pointer_events() {
  let mut page = Page::new(CSS);
  page
    .engine
    .register_font("Ahem", &super::AHEM.to_vec().into())
    .expect("Ahem registers");
  let text = page.el(ROOT, "text", "pointer-events: none");
  page.text(text, "ab");
  let wire = |page: &Page| page.engine.wire_id(text).expect("a number");
  let dump = page.flush().expect("the first screen");
  let stated = format!("set-style {} \"pointer-events\" \"none\"", wire(&page));
  assert_eq!(dump.matches("pointer-events").count(), 1, "{dump}");
  assert!(dump.contains(&stated), "{dump}");
  let nested = page.el(text, "inline-text", "color: red");
  page.text(nested, "cd");
  let dump = page.flush().expect("a strict text");
  assert_eq!(dump.matches("; pointer-events: none").count(), 1, "{dump}");
}

#[test]
fn every_forwarded_property_is_stated_when_it_is_not_the_base_value() {
  const DECLARED: [(&str, &str); 15] = [
    ("border-", "border: 2px dashed red; border-radius: 3px"),
    (
      "border-image-",
      "border-image: linear-gradient(red, blue) 2 / 3px / 4px round",
    ),
    ("outline-", "outline: 4px dotted red"),
    (
      "background-",
      "background: linear-gradient(red, blue) 1px 2px / 3px 4px no-repeat fixed content-box padding-box red",
    ),
    (
      "mask-",
      "mask: linear-gradient(red, blue) 1px 2px / 3px 4px no-repeat content-box padding-box exclude luminance",
    ),
    ("overflow-", "overflow: hidden"),
    ("overscroll-behavior-", "overscroll-behavior: contain"),
    ("scroll-margin-", "scroll-margin: 1px"),
    ("scroll-padding-", "scroll-padding: 1px"),
    (
      "offset-",
      "offset-path: path('M 0 0 L 9 9'); offset-distance: 3px; offset-rotate: 5deg",
    ),
    ("object-", "object-fit: cover; object-position: 1px 2px"),
    (
      "transform",
      "transform: rotate(1deg); transform-origin: 1px 2px; transform-box: fill-box; transform-style: preserve-3d",
    ),
    (
      "perspective",
      "perspective: 9px; perspective-origin: 1px 2px",
    ),
    (
      "",
      "box-shadow: 1px 1px red; opacity: 0.5; filter: blur(1px); backdrop-filter: blur(1px); \
             backface-visibility: hidden; will-change: opacity; contain: paint; clip-path: circle(1px); \
             z-index: 3; image-rendering: pixelated; paint-order: stroke; visibility: hidden; \
             pointer-events: none; user-select: none; cursor: pointer",
    ),
    ("content-visibility", "content-visibility: hidden"),
  ];
  let mut page = Page::new(CSS);
  for (_, declared) in DECLARED {
    page.el(ROOT, "view", declared);
  }
  let dump = page.flush().expect("the first screen");
  for entry in &FORWARDED {
    let (at, _) = DECLARED
      .iter()
      .enumerate()
      .filter(|(_, (prefix, _))| entry.name.starts_with(prefix))
      .max_by_key(|(_, (prefix, _))| prefix.len())
      .expect("a declaration");
    let line = format!(r#"set-style {} "{}" "#, at + 1, entry.sent);
    assert!(dump.contains(&line), "{line}: {dump}");
  }
}

const BASE_FIXTURE: &str = concat!(
  env!("CARGO_MANIFEST_DIR"),
  "/tests/data/forwarded-base.json"
);

#[test]
fn a_border_of_the_text_colour_is_always_stated() {
  let mut page = Page::new(CSS);
  page.el(
    ROOT,
    "view",
    "border: 1px solid; outline: 1px solid; color: black",
  );
  let dump = page.flush().expect("the first screen");
  for name in ["border-top-color", "border-left-color", "outline-color"] {
    let line = format!(r#"set-style 1 "{name}" "rgb(0, 0, 0)""#);
    assert!(dump.contains(&line), "{line}: {dump}");
  }
}

#[test]
fn the_base_fixture_is_what_the_engine_assumes() {
  let page = Page::new("");
  let object = |values: Vec<(&str, String)>| {
    let values: Vec<_> = values
      .into_iter()
      .map(|(name, value)| format!("  {name:?}: {value}"))
      .collect();
    format!("{{\n{}\n}}", values.join(",\n"))
  };
  let base = FORWARDED
    .iter()
    .filter_map(|entry| {
      let text = style::forwarded_base(page.engine.document(), entry.name)?;
      Some((entry.sent, format!("{text:?}")))
    })
    .collect();
  let text = format!("{}\n", object(base));
  if std::env::var_os("WEB_CORE_WASM_UPDATE_FIXTURES").is_some() {
    std::fs::write(BASE_FIXTURE, &text).expect("the fixture is writable");
  }
  assert_eq!(
    std::fs::read_to_string(BASE_FIXTURE).unwrap_or_default(),
    text,
    "rerun with WEB_CORE_WASM_UPDATE_FIXTURES=1"
  );
}

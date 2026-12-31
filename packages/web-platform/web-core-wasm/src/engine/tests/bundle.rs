// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `Engine::load_bundle` over the compiled `ReactLynx` fixtures, and
//! `Engine::replace_entry_sheet` on a card they load.

use std::rc::Rc;

use web_core_engine::link::NodeId;
use web_core_engine::lynx::page::PageConfig;
use web_core_style_info::css_property::CSSPropertyEnum;
use web_core_style_info::css_tokenizer::token_types::{DIMENSION_TOKEN, IDENT_TOKEN, NUMBER_TOKEN};
use web_core_style_info::raw_style_info::{OneSimpleSelectorType, RawStyleInfo, Rule, RuleType};

use super::{Page, ROOT};
use crate::bundle::web::BundleSections;
use crate::engine::{BundleError, Engine, Viewport};
use crate::fixtures::{self, TestFonts, rule};

fn engine() -> Engine {
  Engine::new(
    Viewport {
      width: 300.0,
      height: 300.0,
      snap_ratio: 2.0,
      auto_height: false,
    },
    PageConfig::default(),
    Rc::new(TestFonts::default()),
  )
}

#[test]
fn a_bundle_mounts_its_sheet_and_hands_back_its_scripts() {
  let mut page = Page::new("");
  let loaded = page
    .engine
    .load_bundle(&fixtures::sections("basic-class-selector"))
    .expect("a fixture bundle decodes");
  assert!(loaded.lepus_code["root"].contains("use strict"));
  assert!(
    loaded
      .custom_sections
      .is_some_and(|sections| sections.is_object())
  );

  let root = ROOT;
  let view = page.el(root, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(view, "class", "basic");
  let dump = page.flush().expect("the first screen");
  assert!(
    dump.contains("set-layout 1 x=0 y=0 w=100 h=100"),
    "the bundle's `.basic` rule sizes the view: {dump}"
  );
}

#[test]
fn a_document_a_bundle_replaces_leaves_its_measurer_and_its_host_font() {
  let mut page = Page::clipping("");
  let started = page.engine.config;
  page.engine.set_host_font_family(r#""Page \"One\"", serif"#);
  page
    .engine
    .load_bundle(&fixtures::sections("basic-class-selector"))
    .expect("decodes");
  assert_ne!(
    started.default_overflow_visible, page.engine.config.default_overflow_visible,
    "the bundle's configuration selects another sheet"
  );
  let text = page.el(ROOT, "text", "font-size: 10px; position: absolute");
  page.text(text, "ab");
  let dump = page.flush().expect("the first screen");
  assert!(dump.contains("w=20 h=10"), "{dump}");
  assert!(dump.contains("set-loose-text 1 \"ab\""), "{dump}");
  let family = &page.model.nodes[&1].styles["font-family"];
  assert_eq!(family, r#""Page \"One\"", serif"#);
}

#[test]
fn every_fixture_bundle_loads() {
  for name in [
    "basic-bindtap",
    "basic-class-selector",
    "basic-mts-run-on-background",
    "basic-mts-run-on-main-thread",
    "basic-performance-large-css",
    "config-css-custom-sections",
  ] {
    let mut engine = engine();
    let loaded = engine
      .load_bundle(&fixtures::sections(name))
      .unwrap_or_else(|error| panic!("{name}: {error}"));
    assert!(!loaded.lepus_code.is_empty(), "{name}");
    assert!(
      engine.flush().is_some(),
      "{name}: the page root's first screen"
    );
  }
}

#[test]
fn named_sheets_wait_for_a_script_to_ask() {
  let mut page = Page::new("");
  let loaded = page
    .engine
    .load_bundle(&fixtures::sections("config-css-custom-sections"))
    .expect("decodes");
  let view = page.el(ROOT, "view", "");
  page
    .engine
    .document_mut()
    .set_classes(view, "from-css-section");
  let width = |page: &Page| {
    page
      .engine
      .document()
      .computed_style_text(view, "width", false)
      .expect("a computed value")
  };
  page.flush().expect("the first screen");
  assert_eq!(width(&page), "auto");
  page
    .engine
    .mount_style_sheet(&loaded.named_style_sheets["CSS"]);
  page.flush().expect("the change");
  assert_eq!(width(&page), "80px");
}

#[test]
fn a_bundle_loads_only_into_a_fresh_engine() {
  let mut engine = engine();
  assert!(engine.flush().is_some());
  assert!(matches!(
    engine.load_bundle(&fixtures::sections("basic-bindtap")),
    Err(BundleError::DocumentInUse)
  ));
  assert!(matches!(
    self::engine().load_bundle(&BundleSections {
      lepus_code: Some(b"no map".to_vec()),
      ..BundleSections::default()
    }),
    Err(BundleError::Decode(_))
  ));
}

fn style_info(rules: Vec<Rule>) -> Vec<u8> {
  let mut info = RawStyleInfo::default();
  for rule in rules {
    info.push_rule(0, rule);
  }
  info.to_bytes().expect("the sheet serializes").to_vec()
}

fn class_rule(class: &str, declarations: &[(CSSPropertyEnum, u8, &str)]) -> Vec<u8> {
  style_info(vec![rule(
    RuleType::Declaration,
    OneSimpleSelectorType::ClassSelector,
    class,
    declarations,
    vec![],
  )])
}

fn fades(ends: [(&str, &str); 2]) -> Vec<u8> {
  let frame = |selector, value| {
    rule(
      RuleType::Declaration,
      OneSimpleSelectorType::UnknownText,
      selector,
      &[(CSSPropertyEnum::Opacity, NUMBER_TOKEN, value)],
      vec![],
    )
  };
  let fade = |(name, end)| {
    rule(
      RuleType::KeyFrames,
      OneSimpleSelectorType::UnknownText,
      name,
      &[],
      vec![frame("from", "0"), frame("to", end)],
    )
  };
  style_info(ends.map(fade).into())
}

fn wide_and_translucent() -> Vec<u8> {
  class_rule(
    "basic",
    &[
      (CSSPropertyEnum::Width, DIMENSION_TOKEN, "40px"),
      (CSSPropertyEnum::Height, DIMENSION_TOKEN, "30px"),
      (CSSPropertyEnum::Opacity, NUMBER_TOKEN, "0.5"),
    ],
  )
}

pub(super) fn shown_card(sections: &BundleSections) -> (Page, NodeId) {
  let mut page = Page::new("");
  page.engine.load_bundle(sections).expect("decodes");
  let view = page.el(ROOT, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(view, "class", "basic");
  page.flush().expect("the first screen");
  (page, view)
}

fn opacity(page: &Page, node: NodeId) -> String {
  page
    .engine
    .document()
    .computed_style_text(node, "opacity", false)
    .expect("a computed value")
}

#[test]
fn lynx_rtl_is_rtl_in_a_style_sheet_and_in_an_inline_style() {
  let mut sections = fixtures::sections("basic-class-selector");
  sections.style_info = Some(class_rule(
    "basic",
    &[(CSSPropertyEnum::Direction, IDENT_TOKEN, "lynx-rtl")],
  ));
  let (mut page, by_sheet) = shown_card(&sections);
  let inline = page.el(ROOT, "view", "direction: lynx-rtl");
  let neither = page.el(ROOT, "view", "");
  page.flush().expect("the change");
  let directions = [by_sheet, inline, neither].map(|node| {
    page
      .engine
      .document()
      .computed_style_text(node, "direction", false)
      .expect("a computed value")
  });
  assert_eq!(directions, ["rtl", "rtl", "ltr"]);
}

#[test]
fn a_replaced_entry_sheet_restyles_and_lays_out_the_shown_card() {
  let (mut page, view) = shown_card(&fixtures::sections("basic-class-selector"));
  page
    .engine
    .replace_entry_sheet(&wide_and_translucent())
    .expect("a valid section");
  let dump = page.flush().expect("the change");
  assert!(dump.contains("set-layout 1 x=0 y=0 w=40 h=30"), "{dump}");
  assert!(dump.contains("opacity"), "{dump}");
  assert_eq!(opacity(&page, view), "0.5");
}

#[test]
fn bytes_that_are_no_style_info_leave_the_entry_sheet() {
  let (mut page, view) = shown_card(&fixtures::sections("basic-class-selector"));
  let whole = wide_and_translucent();
  for bytes in [&b"no archive"[..], &[], &whole[..whole.len() / 2]] {
    assert!(matches!(
      page.engine.replace_entry_sheet(bytes),
      Err(BundleError::Decode(_))
    ));
    assert_eq!(page.flush(), None, "nothing changed");
  }
  assert_eq!(opacity(&page, view), "1");
  page
    .engine
    .replace_entry_sheet(&whole)
    .expect("the sheet can still be replaced");
  page.flush().expect("the change");
  assert_eq!(opacity(&page, view), "0.5");
}

#[test]
fn a_replacement_without_rules_removes_the_styles_of_the_entry() {
  let mut sections = fixtures::sections("basic-class-selector");
  sections.style_info = Some(wide_and_translucent());
  let (mut page, view) = shown_card(&sections);
  assert_eq!(opacity(&page, view), "0.5");
  let none = RawStyleInfo::default()
    .to_bytes()
    .expect("the sheet serializes");
  page.engine.replace_entry_sheet(&none).expect("no rules");
  let dump = page.flush().expect("the change");
  assert!(dump.contains("set-layout 1 x=0 y=0 w=400 h=0"), "{dump}");
  assert_eq!(opacity(&page, view), "1");
}

#[test]
fn an_entry_without_style_info_takes_a_sheet_later() {
  let mut sections = fixtures::sections("basic-class-selector");
  sections.style_info = None;
  let (mut page, view) = shown_card(&sections);
  let bytes = wide_and_translucent();
  page.engine.replace_entry_sheet(&bytes).expect("a sheet");
  let dump = page.flush().expect("the change");
  assert!(dump.contains("set-layout 1 x=0 y=0 w=40 h=30"), "{dump}");
  assert_eq!(opacity(&page, view), "0.5");
}

#[test]
fn the_entry_sheet_is_replaced_only_in_an_engine_that_has_one() {
  assert!(matches!(
    engine().replace_entry_sheet(&wide_and_translucent()),
    Err(BundleError::NotLoaded)
  ));
}

#[test]
fn a_replaced_entry_sheet_sends_only_the_animations_whose_keyframes_changed() {
  let mut sections = fixtures::sections("basic-class-selector");
  sections.style_info = Some(fades([("fade", "0.5"), ("still", "0.5")]));
  let mut page = Page::new("");
  page.engine.load_bundle(&sections).expect("decodes");
  let [fading, still, over] = [
    "animation: fade 10s linear infinite alternate",
    "animation: still 10s linear infinite alternate",
    "animation: fade 1s linear",
  ]
  .map(|style| page.el(ROOT, "view", style));
  page.engine.document_mut().start_animation_event_reporting();
  page.engine.sync_clock(1000.0);
  page.flush().expect("the first screen");
  let tick = |page: &mut Page, now| {
    if let Some(buffer) = page.engine.tick(now) {
      page.model.apply(&buffer);
    }
  };
  for now in [1016.0, 3000.0, 26_016.0] {
    tick(&mut page, now);
  }
  let sent = |page: &Page, node| {
    let wire = page.engine.wire_id(node).expect("numbered");
    page.model.nodes[&wire].animations.clone()
  };
  let start_and_rest = |page: &Page| {
    let sent = sent(page, fading);
    assert_eq!(sent.len(), 1, "{sent:?}");
    let (start, rest) = sent[0].split_once(" duration=").expect("a clock effect");
    let start: f64 = start
      .strip_prefix("running from=")
      .and_then(|start| start.parse().ok())
      .expect("a start time");
    (start, rest.to_owned())
  };
  let (start, before) = start_and_rest(&page);
  assert!((start - 1016.0).abs() < 1e-3, "{start}");
  let _ = page.engine.document_mut().take_animation_events();

  let changed = fades([("fade", "1"), ("still", "0.5")]);
  page.engine.replace_entry_sheet(&changed).expect("a sheet");
  let dump = page.flush().expect("the change");
  assert_eq!(dump.matches("set-animations").count(), 1, "{dump}");
  let (start, after) = start_and_rest(&page);
  assert!((start - 1016.0).abs() < 1e-3, "{start}");
  assert_eq!(
    after,
    before.replace("\"0.5\"", "\"1\""),
    "only the last keyframe is another one"
  );
  assert_eq!(sent(&page, over), [] as [String; 0]);
  assert_eq!(sent(&page, still).len(), 1);
  assert_eq!(page.engine.document_mut().take_animation_events(), []);

  page
    .engine
    .replace_entry_sheet(&changed)
    .expect("the same again");
  assert_eq!(page.flush(), None, "nothing changed");
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The realm's state over real bundles and real documents: the sources and
//! boot text of a compiled fixture, the document claim, and dispatches
//! driven the way the engine's program drives them, with a stand-in realm that
//! answers each call, and which `tap` a `longpress` takes the place of.

use std::rc::Rc;

use std::sync::Arc;

use crate::bundle::section_url::named_style_url;
use crate::bundle::web::{self, BundleSections};
use url::Url;
use web_core_engine::link::event::{EventDetail, ListenerKinds};
use web_core_engine::link::input::Modifiers;
use web_core_engine::link::{Document, NodeId, Point2D};
use web_core_engine::lynx::page::PageConfig;
use web_core_engine::lynx::page::dispatch::{DISPATCH_BEGIN, OUTCOME_STOPPED};
use web_core_engine::lynx::page::value::HostArgument;
use web_core_style_info::css_property::CSSPropertyEnum;
use web_core_style_info::css_tokenizer::token_types::IDENT_TOKEN;
use web_core_style_info::raw_style_info::{OneSimpleSelectorType, RawStyleInfo, RuleType};
use web_core_style_info::raw_style_info_map::RawStyleInfoMap;

use super::{CardSources, Event, LONG_PRESS, Payload, Realm, Screen, StyleSheetAt};
use crate::engine::{Engine, Viewport};
use crate::fixtures::{self, TestFonts, rule};

const DISPATCH_END: u32 = 2;
const DISPATCH_GLOBAL: u32 = 4;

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

fn container() -> Url {
  Url::parse("https://cards.example/basic-bindtap.web.bundle").unwrap()
}

fn sources(engine: &mut Engine) -> CardSources {
  let mut loaded = engine
    .load_bundle(&fixtures::sections("basic-bindtap"))
    .expect("the fixture decodes");
  let config = loaded.page_config;
  let sheets = std::mem::take(&mut loaded.named_style_sheets);
  CardSources::new(
    container(),
    config,
    loaded.into_function_bodies(&container()).unwrap(),
    sheets,
  )
}

#[test]
fn a_bundle_answers_its_entry_and_writes_its_boot() {
  let mut engine = engine();
  let sources = sources(&mut engine);
  let entry = "https://cards.example/basic-bindtap.web.bundle/root.js";
  let body = sources
    .main_thread_body(entry)
    .expect("the entry is a main-thread body");
  assert!(
    body.starts_with("\"use strict\"; const navigator = void 0"),
    "{body}"
  );
  let boot = sources
    .boot_text(Screen {
      ratio: 2.0,
      width: 600.0,
      height: 1200.0,
    })
    .unwrap();
  assert!(boot.starts_with("const { lynx, "), "{boot}");
  assert!(boot.contains(&format!("__WebCoreWasmRunEntry(\"{entry}\");")));
  assert!(boot.contains("__WebCoreWasmConnectBackground(data);"));
  assert!(boot.contains("pixelWidth: 600"));
}

#[test]
fn an_installed_container_answers_its_bodies_and_named_sheets() {
  let mut engine = engine();
  let mut sources = sources(&mut engine);
  let url = Url::parse("https://cdn.example/lazy.bundle?v=1").unwrap();
  sources
    .install_container(&url, &fixtures::sections("css-custom-sections"))
    .expect("the container installs");
  assert!(
    sources
      .main_thread_body("https://cdn.example/lazy.bundle/root.js?v=1")
      .is_some()
  );
  assert!(
    sources
      .main_thread_body("https://cards.example/basic-bindtap.web.bundle/root.js")
      .is_some(),
    "the card's own bodies stay"
  );
}

#[test]
fn a_container_with_a_broken_section_installs_nothing() {
  let mut engine = engine();
  let mut sources = sources(&mut engine);
  let url = Url::parse("https://cdn.example/lazy.bundle").unwrap();
  let sections = fixtures::sections("css-custom-sections");
  let truncated = |bytes: &Option<Vec<u8>>| {
    let bytes = bytes.as_ref().expect("the fixture has the section");
    Some(bytes[..bytes.len() / 2].to_vec())
  };
  for broken in [
    BundleSections {
      lepus_code: truncated(&sections.lepus_code),
      ..sections.clone()
    },
    BundleSections {
      style_info: truncated(&sections.style_info),
      ..sections.clone()
    },
  ] {
    let error = sources.install_container(&url, &broken).unwrap_err();
    assert!(
      error.starts_with("https://cdn.example/lazy.bundle could not be decoded: "),
      "{error}"
    );
    assert!(
      sources
        .main_thread_body("https://cdn.example/lazy.bundle/root.js")
        .is_none()
    );
  }
}

#[test]
fn a_style_sheet_is_named_by_its_url() {
  let mut engine = engine();
  let mut sources = sources(&mut engine);
  let named: Vec<String> = web::decode(&fixtures::sections("css-custom-sections"))
    .unwrap()
    .named_style_sheets
    .into_keys()
    .collect();
  let lazy = Url::parse("https://cdn.example/lazy.bundle").unwrap();
  let sheet = named_style_url(&lazy, named.first().expect("a named sheet"));
  assert!(sources.style_sheet_at(sheet.as_str()).is_none());
  sources
    .install_container(&lazy, &fixtures::sections("css-custom-sections"))
    .unwrap();
  assert!(matches!(
    sources.style_sheet_at(sheet.as_str()),
    Some(StyleSheetAt::Named(_))
  ));
  assert!(matches!(
    sources.style_sheet_at("https://cards.example/basic-bindtap.web.bundle/style-info.css"),
    Some(StyleSheetAt::Mounted)
  ));
  assert!(
    sources
      .style_sheet_at("https://cdn.example/lazy.bundle/style-info.css")
      .is_none(),
    "a fetched container's StyleInfo is mounted, not kept"
  );
}

fn class_rules(colors: &[(&str, &str)]) -> RawStyleInfo {
  let mut info = RawStyleInfo::default();
  for &(class, color) in colors {
    info.push_rule(
      0,
      rule(
        RuleType::Declaration,
        OneSimpleSelectorType::ClassSelector,
        class,
        &[(CSSPropertyEnum::BackgroundColor, IDENT_TOKEN, color)],
        vec![],
      ),
    );
  }
  info
}

#[test]
fn a_container_answers_its_own_sheet_once_and_the_sections_it_covers_as_mounted() {
  let mut engine = engine();
  let mut sources = sources(&mut engine);
  let all = [("a", "red"), ("b", "green"), ("c", "blue")];
  let mut map = RawStyleInfoMap::default();
  map.insert("whole".to_owned(), class_rules(&all));
  map.insert("part".to_owned(), class_rules(&all[1..]));
  map.insert("empty".to_owned(), class_rules(&[]));
  map.insert("other".to_owned(), class_rules(&[("a", "blue")]));
  map.insert("apart".to_owned(), class_rules(&[all[0], all[2]]));
  let named = map.to_bytes().expect("the map serializes").to_vec();
  let sections = |own: &[(&str, &str)]| BundleSections {
    style_info: Some(class_rules(own).to_bytes().expect("serializes").to_vec()),
    custom_sections_style_info: Some(named.clone()),
    ..BundleSections::default()
  };
  let lazy = Url::parse("https://cdn.example/lazy.bundle").unwrap();
  let sheet = sources
    .install_container(&lazy, &sections(&all))
    .expect("the container installs")
    .expect("a sheet to mount");
  assert_eq!(sheet.rules.len(), 3);
  let mounted = |sources: &CardSources, container: &Url, name: &str| {
    let at = named_style_url(container, name);
    matches!(
      sources
        .style_sheet_at(at.as_str())
        .expect("an installed sheet"),
      StyleSheetAt::Mounted
    )
  };
  for name in ["whole", "part", "empty"] {
    assert!(mounted(&sources, &lazy, name), "{name}");
  }
  for name in ["other", "apart"] {
    assert!(!mounted(&sources, &lazy, name), "{name}");
  }

  let plain = Url::parse("https://cdn.example/plain.bundle").unwrap();
  let sheet = sources
    .install_container(&plain, &sections(&[]))
    .expect("the container installs");
  assert_eq!(sheet, None, "a sheet without rules is not mounted");
  assert!(!mounted(&sources, &plain, "whole"));
}

#[test]
fn the_document_is_claimed_once_with_the_bundles_configuration() {
  let engine = engine();
  let mut realm = Realm::default();
  let other = PageConfig {
    enable_css_selector: !engine.page_config().enable_css_selector,
    ..engine.page_config()
  };
  assert!(
    realm
      .create_document(engine.document(), engine.page_config(), other)
      .is_err()
  );
  let root = realm
    .create_document(
      engine.document(),
      engine.page_config(),
      engine.page_config(),
    )
    .unwrap();
  assert_eq!(root, engine.document().root_node().id());
  assert_eq!(
    realm.create_document(
      engine.document(),
      engine.page_config(),
      engine.page_config()
    ),
    Err("the realm already created its document".to_owned())
  );
}

struct Tree {
  engine: Engine,
  outer: NodeId,
  inner: NodeId,
}

fn tree() -> Tree {
  let mut engine = engine();
  let document = engine.document_mut();
  let page = document.document_element().id();
  let outer = document.create_element("view");
  let inner = document.create_element("view");
  document.append_child(page, outer);
  document.append_child(outer, inner);
  Tree {
    engine,
    outer,
    inner,
  }
}

fn tap(target: NodeId) -> Event {
  Event {
    target,
    name: Box::from("tap"),
    bubbles: true,
    composed: true,
    timestamp: 5.0,
    detail: Payload::Routed(EventDetail::Press {
      position: Point2D::new(10.0, 20.0),
      client: Point2D::new(40.0, 60.0),
      page: Point2D::new(40.0, 560.0),
    }),
  }
}

#[derive(Debug, PartialEq)]
enum Value {
  Number(f64),
  Text(String),
  Boolean(bool),
  Undefined,
  Other,
}

fn values(arguments: &[HostArgument<'_>]) -> Vec<Value> {
  arguments
    .iter()
    .map(|argument| match *argument {
      HostArgument::Number(number) => Value::Number(number),
      HostArgument::String(text) => Value::Text(text.to_owned()),
      HostArgument::Boolean(flag) => Value::Boolean(flag),
      HostArgument::Undefined => Value::Undefined,
      HostArgument::Null => Value::Other,
    })
    .collect()
}

fn mode(call: &[Value]) -> u32 {
  match call.first() {
    #[expect(
      clippy::cast_possible_truncation,
      clippy::cast_sign_loss,
      reason = "the mode is a small non-negative integer"
    )]
    Some(Value::Number(mode)) => *mode as u32,
    _ => panic!("a call starts with its mode: {call:?}"),
  }
}

fn drain(document: &mut Document, realm: &mut Realm, answer: u32) -> Vec<Vec<Value>> {
  let mut calls = Vec::new();
  while let Some(call) = realm.dispatches().next_call(document, values) {
    calls.push(call);
    realm.dispatches().answer(Some(answer));
  }
  realm.dispatches().end();
  calls
}

#[test]
fn an_unheard_event_opens_nothing() {
  let tree = tree();
  let mut realm = Realm::default();
  let event = Event {
    name: Box::from("unheard"),
    ..tap(tree.inner)
  };
  assert!(!realm.dispatches().begin(tree.engine.document(), event));
  assert_eq!(realm.dispatches().depth(), 0);
  let _ = tree.outer;
}

#[test]
fn a_tap_calls_the_realm_once_with_its_point() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  document.add_listener(tree.outer, "tap", ListenerKinds::from_bits(1));
  let mut realm = Realm::default();
  assert!(realm.dispatches().begin(document, tap(tree.inner)));
  let calls = drain(document, &mut realm, 0);
  assert_eq!(calls.len(), 1, "{calls:?}");
  let call = &calls[0];
  assert_eq!(mode(call), DISPATCH_BEGIN | DISPATCH_END);
  assert_eq!(call[1], Value::Text("tap".to_owned()));
  assert_eq!(
    call[call.len() - 7..],
    [12.0, 10.0, 20.0, 40.0, 60.0, 40.0, 560.0].map(Value::Number),
    "the point from the view, the viewport and the document: {call:?}"
  );
  assert_eq!(realm.dispatches().depth(), 0);
}

fn long_press(target: NodeId) -> Event {
  Event {
    name: Box::from(LONG_PRESS),
    ..tap(target)
  }
}

fn run_long_press(document: &mut Document, realm: &mut Realm, target: NodeId) {
  assert!(realm.dispatches().admits_press(LONG_PRESS, false, false));
  if realm.dispatches().begin(document, long_press(target)) {
    drain(document, realm, 0);
  }
}

#[test]
fn a_long_press_heard_on_its_path_takes_the_place_of_the_tap() {
  for (listener, kind, heard) in [
    ("inner", 1, true),
    ("outer", 1, true),
    ("outer", 2, true),
    ("outer", 4, false),
    ("beside", 1, false),
  ] {
    let mut tree = tree();
    let (_, document) = tree.engine.components_and_document();
    let beside = document.create_element("view");
    document.append_child(tree.outer, beside);
    let node = match listener {
      "inner" => tree.inner,
      "outer" => tree.outer,
      _ => beside,
    };
    document.add_listener(node, LONG_PRESS, ListenerKinds::from_bits(kind));
    let mut realm = Realm::default();
    run_long_press(document, &mut realm, tree.inner);
    assert_eq!(
      realm.dispatches().admits_press("tap", true, false),
      !heard,
      "a listener of the kind {kind} on {listener}"
    );
    assert!(
      realm.dispatches().admits_press("tap", false, false),
      "the tap of another press"
    );
  }
}

#[test]
fn a_long_press_nobody_hears_leaves_the_tap() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  let mut realm = Realm::default();
  assert!(realm.dispatches().admits_press("tap", true, false));
  run_long_press(document, &mut realm, tree.inner);
  assert!(realm.dispatches().admits_press("tap", true, false));

  document.add_listener(tree.inner, LONG_PRESS, ListenerKinds::from_bits(1));
  run_long_press(document, &mut realm, tree.inner);
  assert!(!realm.dispatches().admits_press("tap", true, false));
  run_long_press(document, &mut realm, tree.outer);
  assert!(
    realm.dispatches().admits_press("tap", true, false),
    "the last one counts, and no listener is on its path"
  );
}

#[test]
fn a_press_that_scrolled_makes_no_tap_and_no_long_press() {
  let mut realm = Realm::default();
  for name in ["tap", LONG_PRESS] {
    assert!(!realm.dispatches().admits_press(name, false, true));
    assert!(realm.dispatches().admits_press(name, false, false));
  }
}

#[test]
fn a_long_press_the_card_dispatches_leaves_the_tap() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  document.add_listener(tree.inner, LONG_PRESS, ListenerKinds::from_bits(1));
  let mut realm = Realm::default();
  let event = Event {
    detail: Payload::Dispatched,
    ..long_press(tree.inner)
  };
  assert!(realm.dispatches().begin(document, event));
  drain(document, &mut realm, 0);
  assert!(realm.dispatches().admits_press("tap", true, false));
}

#[test]
fn a_listener_may_dispatch_while_its_event_is_open() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  for node in [tree.outer, tree.inner] {
    document.add_listener(node, "tap", ListenerKinds::from_bits(1));
  }
  document.add_listener(tree.outer, "custom", ListenerKinds::from_bits(1));
  let mut realm = Realm::default();
  assert!(realm.dispatches().begin(document, tap(tree.inner)));
  let first = realm
    .dispatches()
    .next_call(document, values)
    .expect("the inner listener's segment");
  assert_eq!(mode(&first) & DISPATCH_BEGIN, DISPATCH_BEGIN);
  let nested = Event {
    target: tree.inner,
    name: Box::from("custom"),
    bubbles: true,
    composed: false,
    timestamp: 6.0,
    detail: Payload::Dispatched,
  };
  assert!(realm.dispatches().begin(document, nested));
  let calls = drain(document, &mut realm, 0);
  assert!(calls.iter().all(|call| mode(call) >> 3 == 1), "{calls:?}");
  assert_eq!(realm.dispatches().depth(), 1);
  realm.dispatches().answer(Some(OUTCOME_STOPPED));
  let rest = drain(document, &mut realm, 0);
  assert!(
    rest.iter().all(|call| mode(call) & DISPATCH_BEGIN == 0),
    "the stopped event is not opened again: {rest:?}"
  );
}

#[test]
fn a_component_event_hands_its_detail_over_and_stays_at_its_target() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  for node in [tree.outer, tree.inner] {
    document.add_listener(node, "layoutchange", ListenerKinds::from_bits(1));
  }
  document.add_listener(tree.outer, "layoutchange", ListenerKinds::from_bits(4));
  let mut realm = Realm::default();
  let event = Event {
    target: tree.inner,
    name: Box::from("layoutchange"),
    bubbles: false,
    composed: true,
    timestamp: 7.0,
    detail: Payload::Cloned,
  };
  assert!(realm.dispatches().begin(document, event));
  let calls = drain(document, &mut realm, 0);
  assert_eq!(calls.len(), 1, "{calls:?}");
  let call = &calls[0];
  assert_eq!(
    mode(call) & DISPATCH_GLOBAL,
    0,
    "a non-bubbling event runs no global pass"
  );
  assert_eq!(call[2], Value::Boolean(false));
  assert_eq!(
    call[call.len() - 2..],
    [Value::Number(8.0), Value::Undefined],
    "the detail is the cloned kind with its value last: {call:?}"
  );
}

#[test]
fn a_key_event_reaches_a_global_listener_anywhere() {
  let mut tree = tree();
  let (_, document) = tree.engine.components_and_document();
  document.add_listener(tree.inner, "keydown", ListenerKinds::from_bits(4));
  let page = document.document_element().id();
  let mut realm = Realm::default();
  let event = Event {
    target: page,
    name: Box::from("keydown"),
    bubbles: true,
    composed: true,
    timestamp: 8.0,
    detail: Payload::Routed(EventDetail::Key {
      key: Arc::from("a"),
      code: Arc::from("KeyA"),
      repeat: false,
      modifiers: Modifiers {
        shift: true,
        ..Modifiers::default()
      },
      text: None,
    }),
  };
  assert!(realm.dispatches().begin(document, event));
  let calls = drain(document, &mut realm, 0);
  assert_eq!(calls.len(), 1, "{calls:?}");
  let call = &calls[0];
  assert_eq!(mode(call) & DISPATCH_GLOBAL, DISPATCH_GLOBAL);
  assert_eq!(
    call[call.len() - 5..],
    [
      Value::Number(4.0),
      Value::Text("a".to_owned()),
      Value::Text("KeyA".to_owned()),
      Value::Boolean(false),
      Value::Number(8.0),
    ]
  );
}

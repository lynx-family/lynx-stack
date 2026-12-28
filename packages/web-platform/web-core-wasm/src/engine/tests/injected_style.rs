// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The owner of each property of an injected rule: the engine or the
//! browser, never both.
//!
//! The engine decides every property stylo's Lynx build parses, by layout,
//! text, the animations it runs or `FORWARDED`. `UNREAD` names the ones it
//! computes and nothing in this runtime reads, which the browser's list has
//! to hold, each with its reason; there is none at present.
//!
//! A property stylo does not parse has no value in the engine, so the
//! browser is the only side that can apply it, and `FORWARDED` has no row
//! for it. The document answers whether a property is parsed, so an update
//! of stylo that adds one of the browser's names fails here until the
//! browser's list lets go of it.
//!
//! `BROWSER_PROPERTIES` in `ts/runtime/injected-style.ts` is read from its
//! source text.

use super::Page;
use crate::engine::style::FORWARDED;

const UNREAD: [&str; 0] = [];

fn browser_properties() -> Vec<&'static str> {
  include_str!("../../../ts/runtime/injected-style.ts")
    .split_once("BROWSER_PROPERTIES: ReadonlySet<string> = new Set([")
    .and_then(|(_, rest)| rest.split_once("])"))
    .expect("the set")
    .0
    .split(',')
    .map(|name| name.trim().trim_matches('\''))
    .filter(|name| !name.is_empty())
    .collect()
}

#[test]
fn a_property_of_an_injected_rule_has_one_owner() {
  let page = Page::new("");
  let document = page.engine.document();
  let mut computed = browser_properties();
  computed.retain(|name| document.supports_style_property(name));
  computed.sort_unstable();
  assert_eq!(
    computed, UNREAD,
    "the browser's list holds exactly the parsed properties the engine does not decide"
  );
  for entry in FORWARDED {
    assert!(!UNREAD.contains(&entry.name), "{} is forwarded", entry.name);
    assert!(
      document.supports_style_property(entry.name),
      "{} has no computed value to forward",
      entry.name
    );
  }
}

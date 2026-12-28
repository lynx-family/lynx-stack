// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Every cause the document counts for an element being the containing block of
//! a fixed descendant reaches the browser element as a declaration that
//! makes it one there too, so the fixed box's coordinates against that
//! block hold on the main thread.

use web_core_engine::link::layout::FixedContainingBlock;

use super::{Page, ROOT};

const CSS: &str = "page { display: flex; flex-direction: column; align-items: flex-start; }
view { display: flex; flex-direction: column; align-items: flex-start; width: 100px; height: 100px; }
.fixed { position: fixed; left: 3px; top: 4px; width: 5px; height: 5px; }
@keyframes slide { from { transform: none; } to { transform: translateX(10px); } }";

const CAUSES: [&str; 18] = [
  "transform: translateX(1px)",
  "animation: slide 1s linear infinite",
  "perspective: 100px",
  "transform-style: preserve-3d",
  "offset-path: path('M 0 0 L 10 0')",
  "will-change: transform",
  "will-change: perspective",
  "will-change: contain",
  "will-change: filter",
  "contain: layout",
  "contain: paint",
  "contain: strict",
  "content-visibility: auto",
  "container-type: size",
  "container-type: inline-size",
  "filter: blur(1px)",
  "backdrop-filter: blur(1px)",
  "will-change: backdrop-filter",
];

fn browser_makes_a_block(text: impl Fn(&str) -> Option<String>) -> bool {
  let not = |name: &str, value: &str| text(name).is_some_and(|text| text != value);
  let will_change = text("will-change").unwrap_or_default();
  let contain = text("contain").unwrap_or_default();
  not("transform", "none")
    || not("perspective", "none")
    || text("transform-style").as_deref() == Some("preserve-3d")
    || not("offset-path", "none")
    || not("filter", "none")
    || not("backdrop-filter", "none")
    || will_change.split(',').any(|item| {
      matches!(
        item.trim(),
        "transform" | "perspective" | "contain" | "filter" | "backdrop-filter"
      )
    })
    || ["layout", "paint", "strict", "content"]
      .iter()
      .any(|word| contain.split(' ').any(|item| item == *word))
}

#[test]
fn every_cause_of_a_fixed_containing_block_reaches_the_browser_element() {
  for cause in CAUSES {
    let mut page = Page::new(CSS);
    let block = page.el(ROOT, "view", cause);
    let fixed = page.el(block, "view", "");
    page
      .engine
      .document_mut()
      .set_attribute(fixed, "class", "fixed");
    if let Some(buffer) = page.engine.tick(0.0, 0.0) {
      page.model.apply(&buffer);
    }
    if let Some(buffer) = page.engine.tick(16.0, 16.0) {
      page.model.apply(&buffer);
    }
    assert_eq!(
      page.engine.document().fixed_containing_block(fixed),
      Some(FixedContainingBlock::Element(block)),
      "{cause}: the document makes the view the block"
    );
    let wire = page.engine.wire_id(block).expect("a platform node");
    let document = page.engine.document();
    assert!(
      browser_makes_a_block(|name| page.model.browser_text(document, wire, name)),
      "{cause}: the browser element holds {:?}",
      page.model.nodes[&wire].styles
    );
  }
}

#[test]
fn a_plain_view_and_an_image_are_no_block_in_the_browser() {
  let mut page = Page::new(CSS);
  let view = page.el(ROOT, "view", "");
  let image = page.el(ROOT, "image", "width: 10px; height: 10px");
  page.flush();
  let document = page.engine.document();
  for node in [view, image] {
    let wire = page.engine.wire_id(node).expect("a platform node");
    assert!(
      !browser_makes_a_block(|name| page.model.browser_text(document, wire, name)),
      "{:?}",
      page.model.nodes[&wire]
    );
  }
}

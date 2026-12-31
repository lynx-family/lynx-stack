// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A `frame`: the box of a nested `LynxViewElement`, whose content height the
//! main thread reports.

use super::{Page, ROOT};

fn size(page: &Page, node: web_core_engine::link::NodeId) -> (f32, f32) {
  let wire = page.engine.wire_id(node).expect("a platform node");
  let (layout, _) = page.model.nodes[&wire].layout.expect("laid out");
  (layout.width, layout.height)
}

#[test]
fn an_automatic_height_is_the_reported_one() {
  let mut page = Page::new("");
  let auto = page.el(ROOT, "frame", "width: 300px");
  let own = page.el(ROOT, "frame", "");
  let after = page.el(ROOT, "view", "height: 10px");
  let document = page.engine.document_mut();
  document.set_attribute(auto, "auto-height", "true");
  page.flush();
  assert_eq!(size(&page, auto), (300.0, 0.0));
  assert_eq!(size(&page, own), (400.0, 0.0));

  for frame in [auto, own, after] {
    let wire = page.engine.wire_id(frame).expect("a platform node");
    page.engine.set_frame_height(wire, 57.0);
  }
  let dump = page.flush().expect("a flush");
  assert_eq!(size(&page, auto), (300.0, 57.0));
  assert_eq!(size(&page, own), (400.0, 0.0));
  assert!(!dump.contains("l-frame-height"), "{dump}");
  assert!(!dump.contains("contain"), "{dump}");
}

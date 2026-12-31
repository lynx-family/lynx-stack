// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A `LynxViewElement` whose height is `auto` (`height="auto"` or
//! `auto-height`): the sizes `packages/web-platform/web-core` gives the same
//! cards in Chrome in a 393 × 727 viewport, from the page root and its children
//! as the main thread receives them. The viewport height is the browser's, the basis of `vh`.

use web_core_engine::link::NodeId;

use super::super::Viewport;
use super::{Page, ROOT, TestDocument as _};

const WIDTH: f32 = 393.0;
const BROWSER_HEIGHT: f32 = 727.0;

fn auto(css: &str) -> Page {
  Page::in_viewport(
    Viewport {
      width: WIDTH,
      height: BROWSER_HEIGHT,
      snap_ratio: 1.0,
      auto_height: true,
    },
    css,
  )
}

fn sent(page: &Page, node: NodeId) -> (f32, f32, f32, f32) {
  let wire = page.engine.wire_id(node).expect("a platform node");
  let (layout, _) = page.model.nodes[&wire].layout.expect("laid out");
  (layout.x, layout.y, layout.width, layout.height)
}

fn near(actual: (f32, f32, f32, f32), expected: (f32, f32, f32, f32)) -> bool {
  let close = |a: f32, b: f32| (a - b).abs() <= 0.5;
  close(actual.0, expected.0)
    && close(actual.1, expected.1)
    && close(actual.2, expected.2)
    && close(actual.3, expected.3)
}

#[track_caller]
fn assert_near(actual: (f32, f32, f32, f32), expected: (f32, f32, f32, f32)) {
  assert!(near(actual, expected), "{actual:?} vs {expected:?}");
}

#[test]
fn the_page_root_takes_the_height_of_its_content() {
  for (child, height) in [
    ("width: 10px; height: 100px", 100.0),
    ("width: 10px; height: 1500px", 1500.0),
  ] {
    let mut page = auto("");
    let view = page.el(ROOT, "view", child);
    page.flush();
    assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, height));
    assert_near(sent(&page, view), (0.0, 0.0, 10.0, height));
  }
}

#[test]
fn a_percentage_height_behaves_as_auto() {
  let mut page = auto("");
  let sibling = page.el(ROOT, "view", "width: 10px; height: 100px");
  let percent = page.el(ROOT, "view", "width: 10px; height: 100%");
  page.el(percent, "view", "width: 10px; height: 30px");
  page.flush();
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 130.0));
  assert_near(sent(&page, sibling), (0.0, 0.0, 10.0, 100.0));
  assert_near(sent(&page, percent), (0.0, 100.0, 10.0, 30.0));
}

#[test]
fn a_growing_child_of_a_column_page_takes_its_content_height() {
  let mut page = auto("page { display: flex; flex-direction: column; }");
  page.el(ROOT, "view", "height: 100px");
  let grow = page.el(ROOT, "view", "flex: 1");
  page.el(grow, "view", "height: 30px");
  page.flush();
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 130.0));
  assert_near(sent(&page, grow), (0.0, 100.0, WIDTH, 30.0));
}

#[test]
fn viewport_and_rpx_units_keep_the_browser_and_host_bases() {
  let mut page = auto("");
  let vh = page.el(ROOT, "view", "width: 10px; height: 50vh");
  page.flush();
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 363.5));
  assert_near(sent(&page, vh), (0.0, 0.0, 10.0, 363.5));

  let mut page = auto("");
  let rpx = page.el(ROOT, "view", "height: 200rpx; width: 375rpx");
  page.flush();
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 104.8));
  assert_near(sent(&page, rpx), (0.0, 0.0, 196.5, 104.8));
}

#[test]
fn a_fixed_box_at_the_bottom_sits_at_the_bottom_of_the_content() {
  for (content, top) in [(100.0, 50.0), (1500.0, 1450.0)] {
    let mut page = auto("");
    page.el(ROOT, "view", &format!("width: 10px; height: {content}px"));
    let fixed = page.el(
      ROOT,
      "view",
      "position: fixed; bottom: 0; width: 100px; height: 50px",
    );
    page.flush();
    assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, content));
    assert_near(sent(&page, fixed), (0.0, top, 100.0, 50.0));
  }
}

#[test]
fn the_page_settles_after_its_first_flush_and_follows_the_flag() {
  let mut page = auto("");
  let view = page.el(ROOT, "view", "width: 10px; height: 100px");
  assert!(page.flush().is_some());
  let viewport = page.engine.viewport;
  page.engine.set_viewport(viewport);
  assert_eq!(page.flush(), None);

  page.engine.set_viewport(Viewport {
    auto_height: false,
    ..viewport
  });
  assert!(page.flush().is_some());
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, BROWSER_HEIGHT));

  page.engine.set_viewport(viewport);
  assert!(page.flush().is_some());
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 100.0));

  page
    .engine
    .document_mut()
    .write_style(view, "height: 240px");
  assert!(page.flush().is_some());
  assert_near(sent(&page, ROOT), (0.0, 0.0, WIDTH, 240.0));
}

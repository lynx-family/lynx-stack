// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Warm relayouts through the document's layout host after one style change.
//!
//! The box-layout suites time a cold layout of a fully invalidated tree. These
//! cases keep the previous layout and change one container's width, which is
//! what a page sees on a resize: every box under the container is re-laid out
//! under a new constraint while its content is unchanged.
//!
//! `paragraph_column_resize` holds 200 paragraphs in a flex column, a quarter
//! each of a plain Lynx `<text>`, a Lynx `<text>` with a nested styled run and
//! an atomic inline view, a CSS block container with plain text, and a CSS
//! block container with a padded inline box, so both paragraph kinds re-break.
//! `hoisted_boxes_resize` gives a positioned flex column `count` absolute boxes,
//! each under its own non-positioned row, so the column's absolute pass lays
//! all of them out after the resize.

use divan::counter::ItemsCount;
use web_core_engine::layout_engine::geometry::Size;
use web_core_engine::link::NodeId;

use crate::support::LayoutFixture;

const PARAGRAPHS: usize = 200;
const WIDTHS: [f32; 2] = [320.0, 280.0];

fn column_style(width: f32) -> String {
  format!("display:flex; flex-direction:column; align-items:stretch; width:{width}px")
}

fn build_paragraph_column() -> (LayoutFixture, NodeId) {
  let mut fixture = LayoutFixture::new(
    Size::new(400.0, 800.0),
    "display:flex; flex-direction:column; align-items:flex-start; width:400px",
  );
  let root = fixture.root();
  let column = fixture.container(root, &column_style(WIDTHS[0]));
  for index in 0..PARAGRAPHS {
    let font = format!("font-family:Ahem; font-size:{}px", 10 + index % 3 * 2);
    match index % 4 {
      0 => {
        let paragraph = fixture.paragraph(column, &font);
        fixture.text(
          paragraph,
          "Text layout shapes once and reflows under the inline constraint.",
        );
      }
      1 => {
        let paragraph = fixture.paragraph(column, &font);
        fixture.text(paragraph, "Responsive interfaces mix ");
        let scope = fixture.text_scope(paragraph, "font-size:16px");
        fixture.text(scope, "short labels");
        fixture.container(paragraph, "display:flex; width:12px; height:12px");
        fixture.text(paragraph, " with longer paragraphs.");
      }
      2 => {
        let block = fixture.container(column, &format!("display:block; {font}"));
        fixture.text(block, "The quick brown fox jumps over the lazy dog.");
      }
      _ => {
        let block = fixture.container(column, &format!("display:block; {font}"));
        fixture.text(block, "Settings with an ");
        let inline = fixture.container(block, "display:inline; padding:0 4px; margin:0 2px");
        fixture.text(inline, "inline box");
        fixture.text(block, " between two runs of text.");
      }
    }
  }
  let mut fixture = fixture.prepare();
  fixture.run();
  (fixture, column)
}

fn build_hoisted_boxes(count: usize) -> (LayoutFixture, NodeId) {
  let mut fixture = LayoutFixture::new(
    Size::new(400.0, 800.0),
    "display:flex; flex-direction:column; align-items:flex-start; width:400px",
  );
  let root = fixture.root();
  let block = fixture.container(root, &hoisted_block_style(WIDTHS[0]));
  let mut hoisted = Vec::with_capacity(count);
  for index in 0..count {
    let row = fixture.container(block, "display:flex; flex-direction:row; height:10px");
    fixture.leaf(row, "width:20px; height:10px", Size::new(20.0, 10.0), None);
    let boxed = fixture.leaf(
      row,
      &format!(
        "position:absolute; left:{}px; top:{}px; width:8px; height:6px",
        index % 40 * 6,
        index * 10
      ),
      Size::new(8.0, 6.0),
      None,
    );
    hoisted.push(boxed);
  }
  let mut fixture = fixture.prepare();
  fixture.run();
  for (index, &boxed) in hoisted.iter().enumerate() {
    let location = fixture.node_layout(boxed).location;
    assert_eq!(
      (location.x, location.y),
      (f32::from(u8::try_from(index % 40 * 6).unwrap()), 0.0),
      "each absolute box is placed against the positioned column, not its row"
    );
  }
  (fixture, block)
}

fn hoisted_block_style(width: f32) -> String {
  format!("display:flex; flex-direction:column; position:relative; width:{width}px")
}

#[divan::bench]
fn paragraph_column_resize(bencher: divan::Bencher<'_, '_>) {
  let (mut fixture, column) = build_paragraph_column();
  let nodes = fixture.node_count();
  let mut turn = 0;
  bencher.counter(ItemsCount::new(nodes)).bench_local(|| {
    turn += 1;
    fixture.set_style(column, &column_style(WIDTHS[turn % 2]));
    divan::black_box(fixture.run());
  });
}

#[divan::bench(args = [4, 64])]
fn hoisted_boxes_resize(bencher: divan::Bencher<'_, '_>, count: usize) {
  let (mut fixture, block) = build_hoisted_boxes(count);
  let mut turn = 0;
  bencher.counter(ItemsCount::new(count)).bench_local(|| {
    turn += 1;
    fixture.set_style(block, &hoisted_block_style(WIDTHS[turn % 2]));
    divan::black_box(fixture.run());
  });
}

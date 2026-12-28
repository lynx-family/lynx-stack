// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Inline extents in source units: the walk a range query over a laid-out
//! paragraph line is built on.

use core::ops::Range;

use parley::{Line, PositionedLayoutItem};

use super::shape::Objects;
use super::{Additions, Paragraph};
use crate::layout_engine::style::TextBrush;

impl<S, A: Additions> Paragraph<S, A> {
  pub(in crate::layout_engine::text) fn for_each_extent(
    &self,
    line: &Line<'_, TextBrush>,
    objects: &Objects,
    cut_byte: usize,
    content_slots: usize,
    mut visit: impl FnMut(Range<u32>, f32, f32),
  ) {
    let block = &self.content.block;
    let text = &block.text;
    let mut walked_run = None;
    for item in line.items() {
      match item {
        PositionedLayoutItem::GlyphRun(glyph_run) => {
          let run = glyph_run.run();
          if walked_run == Some(run.index()) {
            continue;
          }
          walked_run = Some(run.index());
          let mut x = glyph_run.offset();
          for cluster in run.visual_clusters() {
            let advance = cluster.advance();
            let layout_bytes = cluster.text_range();
            let bytes = objects.text_byte(layout_bytes.start) as usize
              ..objects.text_byte(layout_bytes.end) as usize;
            if bytes.start < cut_byte {
              let first = block
                .map
                .byte_to_unit(text, u32::try_from(bytes.start).expect("text fits u32"));
              let last = block.map.unit_before(
                text,
                u32::try_from(bytes.end.min(cut_byte)).expect("text fits u32"),
              );
              if first < last {
                visit(first..last, x, x + advance);
              }
            }
            x += advance;
          }
        }
        PositionedLayoutItem::InlineBox(inline_box) => {
          let slot = usize::try_from(inline_box.id).expect("slot ids are table indexes");
          if slot < content_slots {
            let unit = block.boxes[slot].unit;
            let (before, after) = self.content.additions.box_advance(slot);
            visit(
              unit..unit + 1,
              inline_box.x + before,
              inline_box.x + inline_box.width - after,
            );
          }
        }
      }
    }
  }
}

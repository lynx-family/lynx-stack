// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a host that draws a paragraph's text itself has to ask of the
//! computed styles and the lines, apart from the glyphs (`text_runs`).
//!
//! A gradient `color` of an inline element paints one gradient over the union
//! of that element's runs, each one line box tall; `gradient_tiles` is that
//! union per source element.
//!
//! A `text-decoration` is not inherited: the decorating element's own line,
//! style and colour are drawn on all text below it, up to an absolutely
//! positioned element. `decorating_elements` is that walk.

use euclid::default::{Box2D, Point2D};
use parley::PositionedLayoutItem;
use smallvec::SmallVec;
use stylo::computed_values::position::T as Position;
use stylo::computed_values::text_decoration_style::T as TextDecorationStyle;
use stylo::properties::ComputedValues;
use stylo::values::computed::{ColorPropertyValue, TextDecorationLine};

use crate::layout::paragraph::PaintedParagraph;
use crate::tree::document::{Document, NodeId};

pub(crate) type GradientTiles = SmallVec<[(NodeId, Box2D<f64>); 2]>;

pub(crate) fn has_gradient_color(style: &ComputedValues) -> bool {
  matches!(
    style.get_inherited_text().color,
    ColorPropertyValue::Gradient(..)
  )
}

pub(crate) fn is_decorated(style: &ComputedValues) -> bool {
  let text = style.get_text();
  text
    .text_decoration_line
    .intersects(TextDecorationLine::UNDERLINE | TextDecorationLine::LINE_THROUGH)
    && !matches!(text.text_decoration_style, TextDecorationStyle::None)
}

pub(crate) fn gradient_tiles(
  paragraph: &PaintedParagraph<'_>,
  nested: &[(usize, NodeId)],
) -> GradientTiles {
  let mut tiles = GradientTiles::new();
  if nested.is_empty() {
    return tiles;
  }
  for line in paragraph.layout.lines() {
    let metrics = line.metrics();
    let top = f64::from(metrics.block_min_coord);
    let bottom = f64::from(metrics.block_max_coord);
    for item in line.items() {
      let PositionedLayoutItem::GlyphRun(glyph_run) = item else {
        continue;
      };
      if glyph_run.glyphs().next().is_none() {
        continue;
      }
      let index = usize::from(glyph_run.style_index());
      let Some(&(_, node)) = nested.iter().find(|(wanted, _)| *wanted == index) else {
        continue;
      };
      let x = f64::from(glyph_run.offset());
      let min = Point2D::new(x, top);
      let max = Point2D::new(x + f64::from(glyph_run.advance()), bottom);
      match tiles.iter_mut().find(|(seen, _)| *seen == node) {
        Some((_, tile)) => {
          *tile = Box2D::new(tile.min.min(min), tile.max.max(max));
        }
        None => tiles.push((node, Box2D::new(min, max))),
      }
    }
  }
  tiles
}

impl Document {
  pub fn decorating_elements(&self, id: NodeId) -> impl Iterator<Item = NodeId> + '_ {
    let styled = move |id: NodeId| {
      self
        .get(id)
        .filter(|node| node.is_element())
        .and_then(|_| Some((id, self.paint_style(id)?)))
    };
    std::iter::successors(styled(id), move |(id, style)| {
      if matches!(
        style.get_box().position,
        Position::Absolute | Position::Fixed
      ) {
        return None;
      }
      styled(self.get(*id)?.flat_parent_id()?)
    })
    .filter(|(_, style)| is_decorated(style))
    .map(|(id, _)| id)
  }
}

#[cfg(test)]
mod tests {}

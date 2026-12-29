// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A sticky box's constraints, unsampled, for a host whose own elements
//! something else scrolls: the box and its containing block against the
//! nearest boxed ancestor (`layout::boxes`), the used insets, and the scroll
//! container each axis sticks to.

use crate::layout_engine::geometry::Edges;
use crate::layout_engine::style::PositionProperty;
use euclid::default::{Point2D, Rect};

use super::{axes, containing_block, scrollers};
use crate::layout::box_parent;
use crate::tree::document::{Document, NodeId};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StickyBox {
  pub rect: Rect<f32>,
  pub containing_block: Rect<f32>,
  pub insets: Edges<Option<f32>>,
}

impl Document {
  #[must_use]
  pub fn sticky_box(&self, id: NodeId) -> Option<StickyBox> {
    let position = *self.paint_style(id)?.get_box().get_position();
    if position != PositionProperty::Sticky || self.arenas().top_layer().places_against_viewport(id)
    {
      return None;
    }
    let rect = self.layout_box_rect(id, self.layout_box_parent(id))?;
    let location = self.rounded_layout(id)?.location;
    let containing = containing_block(self, id, box_parent(self.get(id)?));
    let [scroller_x, scroller_y] = scrollers(self, id);
    let [x, y] = axes(self, id, scroller_x, scroller_y);
    Some(StickyBox {
      rect,
      containing_block: Rect::from_points([
        Point2D::new(containing.left, containing.top),
        Point2D::new(containing.right, containing.bottom),
      ])
      .translate(rect.origin - Point2D::new(location.x, location.y)),
      insets: Edges {
        left: x.inset_start,
        right: x.inset_end,
        top: y.inset_start,
        bottom: y.inset_end,
      },
    })
  }
}

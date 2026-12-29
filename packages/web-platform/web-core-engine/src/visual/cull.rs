// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

#![allow(
  clippy::cast_lossless,
  clippy::cast_possible_truncation,
  reason = "CSS geometry is f32 while Kurbo geometry is f64"
)]

//! Where a box of the visual order can be seen: the region each clip chain,
//! scroll container, moving subtree and projective plane admits of the
//! viewport.
//!
//! The answer errs to one side. A box is out of reach only when its border
//! box maps entirely outside the admitted region; a bound that is not finite,
//! or a curve whose reach is not known, admits.
//!
//! - **Scrolling.** The order is built unscrolled, and each scroll container contributes the window
//!   of offsets it can take before the page is laid out again
//!   (`Document::scroll_relevance_window`).
//! - **Blur.** A `filter: blur()` draws its content 3σ wide of its box, so inside such a group the
//!   viewport is grown by the sum of 3σ over the enclosing blurred groups, and of a box's clip
//!   chain only the links below the innermost blurred group's own chain cut it: the links further
//!   out cut what the blur has already spread.
//! - **Moving content.** A node with a transform curve pulls the region above it back through every
//!   delta the curve can take ([`super::reach`]).
//! - **Projective planes.** Inside a stacking context whose transform is not affine relative to the
//!   plane around it, the region is in the plane's own coordinates: the bounds of the region at the
//!   plane's root pulled back through the inverse homography when all four corners lie in front of
//!   the eye, and unbounded otherwise. A plane that holds a node which moves its content by
//!   viewport-space vectors is judged in viewport space through the affine map that agrees with its
//!   matrix at three corners.

use euclid::default::{Point2D, Size2D, Transform3D, Vector2D};
use kurbo::{Affine, Point, Rect};
use smallvec::SmallVec;
use stylo::values::computed::effects::Filter;

use super::transform::{item_affine, map_rect, planar};
use super::{AutoBox, ClipNode, SpaceKind, VisualOrder, space};
use crate::tree::document::Document;

const PULL_BACK_SLACK_CSS_PX: f64 = 1.0;
const VIEWPORT_SLACK_DEVICE_PX: f64 = 2.0;
const BLUR_INK_SIGMAS: f64 = 3.0;

type Window = (Vector2D<f32>, Vector2D<f32>);

#[derive(Debug)]
pub(super) struct CullPlan {
  viewport: Rect,
  windows: Vec<Window>,
  clip_bounds: Vec<Admitted>,
  layer_inflate: Vec<f64>,
  blur_roots: Vec<Option<usize>>,
  inner_blurs: Vec<Option<usize>>,
  layer_plane: Vec<Option<usize>>,
  planes: Vec<Plane>,
}

impl Default for CullPlan {
  fn default() -> Self {
    Self {
      viewport: Rect::ZERO,
      windows: Vec::new(),
      clip_bounds: Vec::new(),
      layer_inflate: Vec::new(),
      blur_roots: Vec::new(),
      inner_blurs: Vec::new(),
      layer_plane: Vec::new(),
      planes: Vec::new(),
    }
  }
}

#[derive(Debug)]
struct Plane {
  layer: usize,
  inverse: Transform3D<f64>,
  admitted: Admitted,
}

impl CullPlan {
  pub(super) fn resolve(&mut self, document: &Document, order: &VisualOrder) {
    let device = document.device();
    let ratio = f64::from(device.device_pixel_ratio().get());
    self.viewport = cull_rect(device.viewport_size(), ratio);
    self.windows.clear();
    self.windows.extend(order.slots.iter().map(|slot| {
      document
        .scroll_relevance_window(slot.node)
        .unwrap_or_default()
    }));
    self.resolve_clips(order);
    self.layer_inflate.clear();
    self.blur_roots.clear();
    self.inner_blurs.clear();
    self.layer_plane.clear();
    self.planes.clear();
    for (index, layer) in order.layers.iter().enumerate() {
      let enclosing = self.plane_of(layer.parent);
      let own = layer
        .plane
        .then(|| self.open_plane(order, index, enclosing))
        .flatten();
      self.layer_plane.push(own.or(enclosing));
      let (inflate, root, inner) = match layer.parent {
        Some(parent) if own.is_none() => (
          self.layer_inflate[parent],
          self.blur_roots[parent],
          self.inner_blurs[parent],
        ),
        _ => (0.0, None, None),
      };
      let sigma = self.layer_blur_sigma(document, order, index);
      let blurs = (sigma > 0.0).then_some(index);
      self.layer_inflate.push(inflate + BLUR_INK_SIGMAS * sigma);
      self.blur_roots.push(root.or(blurs));
      self.inner_blurs.push(blurs.or(inner));
    }
  }

  fn resolve_clips(&mut self, order: &VisualOrder) {
    self.clip_bounds.clear();
    for clip in &order.clips {
      let inherited = self.admitted_under(order, clip.space, clip.parent);
      let resolved = match clip_bounds(clip) {
        None => Admitted::Nothing,
        Some(own) if !is_finite(own) => inherited,
        Some(own) => Admitted::Region(own).meet(inherited),
      };
      self.clip_bounds.push(resolved);
    }
  }

  fn open_plane(
    &mut self,
    order: &VisualOrder,
    index: usize,
    enclosing: Option<usize>,
  ) -> Option<usize> {
    if moves_inside(order, index) {
      return None;
    }
    let layer = &order.layers[index];
    let world = layer.transform.cast::<f64>();
    let inverse = world.inverse()?;
    let homography = match enclosing {
      Some(outer) => world.then(&self.planes[outer].inverse),
      None => world,
    };
    let back = homography.inverse()?;
    let admitted = match self.admitted_for(order, layer.clip, layer.space, layer.parent) {
      Admitted::Region(region) => {
        pull_back_plane(&back, region).map_or(Admitted::Everything, Admitted::Region)
      }
      other => other,
    };
    self.planes.push(Plane {
      layer: index,
      inverse,
      admitted,
    });
    Some(self.planes.len() - 1)
  }

  fn plane_of(&self, layer: Option<usize>) -> Option<usize> {
    layer.and_then(|layer| self.layer_plane[layer])
  }

  fn geometry(
    &self,
    plane: Option<usize>,
    matrix: &Transform3D<f32>,
    size: Size2D<f32>,
  ) -> Option<Affine> {
    let Some(plane) = plane else {
      return item_affine(matrix, size);
    };
    if !matrix.is_invertible() {
      return None;
    }
    let relative = matrix.cast::<f64>().then(&self.planes[plane].inverse);
    let depth = relative.m44;
    (depth.is_finite() && depth > 0.0).then(|| Affine::scale(1.0 / depth) * planar(&relative))
  }

  fn layer_blur_sigma(&self, document: &Document, order: &VisualOrder, index: usize) -> f64 {
    let layer = &order.layers[index];
    let Some(style) = document.paint_style(layer.node) else {
      return 0.0;
    };
    let sigma = blur_sigma(&style.get_effects().filter.0);
    if sigma == 0.0 {
      return 0.0;
    }
    let Some(affine) = self.geometry(self.layer_plane[index], &layer.transform, layer.size) else {
      return 0.0;
    };
    let scaled = f64::from(sigma) * mean_scale(affine);
    if scaled.is_finite() && scaled > 0.0 {
      scaled
    } else {
      0.0
    }
  }

  fn admitted_for(
    &self,
    order: &VisualOrder,
    clip: Option<usize>,
    space: Option<u32>,
    layer: Option<usize>,
  ) -> Admitted {
    let Some(layer) = layer else {
      return self.admitted_under(order, space, clip);
    };
    if let Some(plane) = self.layer_plane[layer] {
      return self.admitted_in_plane(order, clip, space, layer, plane);
    }
    let Some(root) = self.blur_roots[layer] else {
      return self.admitted_under(order, space, clip);
    };
    let clips = self.chain_below(order, clip, space, layer);
    let viewport = match inverse_norm_within(order, space, order.layers[root].space) {
      Some(norm) => self
        .pull_back(order, Admitted::Region(self.viewport), None, space)
        .grown(self.layer_inflate[layer] * norm),
      None => Admitted::Everything,
    };
    clips.meet(viewport)
  }

  fn admitted_under(
    &self,
    order: &VisualOrder,
    space: Option<u32>,
    clip: Option<usize>,
  ) -> Admitted {
    let (base, outer) = match clip {
      Some(clip) => (self.clip_bounds[clip], order.clips[clip].space),
      None => (Admitted::Region(self.viewport), None),
    };
    self.pull_back(order, base, outer, space)
  }

  fn chain_below(
    &self,
    order: &VisualOrder,
    clip: Option<usize>,
    space: Option<u32>,
    layer: usize,
  ) -> Admitted {
    let floor = self.inner_blurs[layer].map(|blurred| order.layers[blurred].clip);
    self.met_with_links(
      order,
      Admitted::Everything,
      std::iter::successors(clip, |&index| order.clips[index].parent)
        .take_while(|&index| floor != Some(Some(index))),
      space,
      clip_bounds,
    )
  }

  fn admitted_in_plane(
    &self,
    order: &VisualOrder,
    clip: Option<usize>,
    space: Option<u32>,
    layer: usize,
    plane: usize,
  ) -> Admitted {
    let record = &self.planes[plane];
    let root = &order.layers[record.layer];
    let floor = self.inner_blurs[layer].map_or(root.clip, |blurred| order.layers[blurred].clip);
    let region = self
      .pull_back(order, record.admitted, root.space, space)
      .grown(self.layer_inflate[layer]);
    self.met_with_links(
      order,
      region,
      std::iter::successors(clip, |&index| order.clips[index].parent)
        .take_while(|&index| floor != Some(index)),
      space,
      |node| {
        self
          .geometry(Some(plane), &node.transform, node.rect.size)
          .map(|local| clip_area(local, node))
      },
    )
  }

  fn met_with_links(
    &self,
    order: &VisualOrder,
    mut region: Admitted,
    links: impl Iterator<Item = usize>,
    space: Option<u32>,
    bounds_of: impl Fn(&ClipNode) -> Option<Rect>,
  ) -> Admitted {
    for index in links {
      let node = &order.clips[index];
      let Some(bounds) = bounds_of(node) else {
        return Admitted::Nothing;
      };
      if is_finite(bounds) {
        let pulled = self.pull_back(order, Admitted::Region(bounds), node.space, space);
        region = region.meet(pulled);
      }
      if matches!(region, Admitted::Nothing) {
        break;
      }
    }
    region
  }

  fn pull_back(
    &self,
    order: &VisualOrder,
    region: Admitted,
    outer: Option<u32>,
    space: Option<u32>,
  ) -> Admitted {
    let Admitted::Region(mut region) = region else {
      return region;
    };
    let mut path: SmallVec<[SpaceKind; 8]> = SmallVec::new();
    let mut current = space;
    while current != outer {
      let Some(index) = current else {
        debug_assert!(
          false,
          "a region's space encloses the space it is pulled into"
        );
        return Admitted::Everything;
      };
      let node = order.spaces[index as usize];
      path.push(node.kind);
      current = node.parent;
    }
    let mut low = Vector2D::zero();
    let mut high = Vector2D::zero();
    for kind in path.into_iter().rev() {
      match kind {
        SpaceKind::Scroll(slot) => {
          let slot = slot as usize;
          let (window_low, window_high) = self.windows[slot];
          let (window_low, window_high) =
            space::linear_range(order.slots[slot].viewport_axes, window_low, window_high);
          low += window_low;
          high += window_high;
        }
        SpaceKind::Sticky(slot) => {
          let (sticky_low, sticky_high) = order.stickies[slot as usize].range();
          low -= sticky_high;
          high -= sticky_low;
        }
        SpaceKind::Anchored(slot) => {
          let (shift_low, shift_high) = order.anchored[slot as usize].range(order, &self.windows);
          low -= shift_high;
          high -= shift_low;
        }
        SpaceKind::AnchoredVisibility => {}
        SpaceKind::Animation(slot) => {
          let Some(track) = &order.animations[slot as usize].transform else {
            continue;
          };
          let Some(pulled) = track.reach.pull_back(expand_region(region, low, high)) else {
            return Admitted::Everything;
          };
          region = pulled;
          if !is_finite(region) {
            return Admitted::Everything;
          }
          low = Vector2D::zero();
          high = Vector2D::zero();
        }
      }
    }
    Admitted::Region(expand_region(region, low, high))
  }

  pub(super) fn admits(&self, order: &VisualOrder, auto: &AutoBox) -> bool {
    let Some(local) = self.geometry(self.plane_of(auto.layer), &auto.transform, auto.size) else {
      return true;
    };
    self
      .admitted_for(order, auto.clip, auto.space, auto.layer)
      .reached_by(affine_rect(
        local,
        Rect::new(0.0, 0.0, auto.size.width as f64, auto.size.height as f64),
      ))
  }
}

fn moves_inside(order: &VisualOrder, index: usize) -> bool {
  let spaces = &order.spaces;
  let layer = &order.layers[index];
  let moves = |node: super::Space| match node.kind {
    SpaceKind::Scroll(slot) => !order.slots[slot as usize].is_fixed_at_zero(),
    SpaceKind::Sticky(_) | SpaceKind::Anchored(_) | SpaceKind::AnchoredVisibility => true,
    SpaceKind::Animation(slot) => order.animations[slot as usize].transform.is_some(),
  };
  order.content[layer.content.clone()]
    .iter()
    .filter(|content| content.space != layer.space && order.is_within(content.layer, index))
    .any(|content| {
      let common = space::common_ancestor(spaces, content.space, layer.space);
      space::path_below(spaces, content.space, common).any(moves)
        || space::path_below(spaces, layer.space, common).any(moves)
    })
}

#[derive(Clone, Copy, Debug)]
enum Admitted {
  Everything,
  Region(Rect),
  Nothing,
}

impl Admitted {
  fn meet(self, other: Self) -> Self {
    match (self, other) {
      (Self::Nothing, _) | (_, Self::Nothing) => Self::Nothing,
      (Self::Everything, other) | (other, Self::Everything) => other,
      (Self::Region(a), Self::Region(b)) => {
        let both = a.intersect(b);
        if both.width() > 0.0 && both.height() > 0.0 {
          Self::Region(both)
        } else {
          Self::Nothing
        }
      }
    }
  }

  fn grown(self, reach: f64) -> Self {
    match self {
      Self::Region(region) => Self::Region(inflate_rect(region, reach)),
      other => other,
    }
  }

  fn reached_by(self, bounds: Rect) -> bool {
    match self {
      Self::Everything => true,
      Self::Region(region) => !is_finite(bounds) || bounds.overlaps(region),
      Self::Nothing => false,
    }
  }
}

fn blur_sigma(filters: &[Filter]) -> f32 {
  filters
    .iter()
    .filter_map(|filter| match filter {
      Filter::Blur(radius) => Some(radius.0.px()),
      _ => None,
    })
    .filter(|sigma| *sigma > 0.0 && sigma.is_finite())
    .map(|sigma| sigma * sigma)
    .sum::<f32>()
    .sqrt()
}

fn mean_scale(affine: Affine) -> f64 {
  affine.nuclear_norm_squared().sqrt() / 2.0
}

fn inverse_norm_within(
  order: &VisualOrder,
  content: Option<u32>,
  group: Option<u32>,
) -> Option<f64> {
  space::curves_within(&order.spaces, &order.animations, content, group)
    .try_fold(1.0, |norm, reach| {
      Some(norm * reach.inverse_norm()?.max(1.0))
    })
}

fn cull_rect(viewport: euclid::Size2D<f32, stylo_traits::CSSPixel>, ratio: f64) -> Rect {
  let slack = if ratio.is_finite() && ratio > 0.0 {
    VIEWPORT_SLACK_DEVICE_PX / ratio
  } else {
    f64::INFINITY
  };
  Rect::new(
    -slack,
    -slack,
    f64::from(viewport.width) + slack,
    f64::from(viewport.height) + slack,
  )
}

fn clip_bounds(clip: &ClipNode) -> Option<Rect> {
  let affine = item_affine(&clip.transform, clip.rect.size)?;
  Some(clip_area(affine, clip))
}

fn clip_area(local: Affine, clip: &ClipNode) -> Rect {
  affine_rect(
    local,
    Rect::new(
      clip.rect.origin.x as f64,
      clip.rect.origin.y as f64,
      (clip.rect.origin.x + clip.rect.size.width) as f64,
      (clip.rect.origin.y + clip.rect.size.height) as f64,
    ),
  )
}

fn is_finite(rect: Rect) -> bool {
  rect.x0.is_finite() && rect.y0.is_finite() && rect.x1.is_finite() && rect.y1.is_finite()
}

fn expand_region(region: Rect, low: Vector2D<f32>, high: Vector2D<f32>) -> Rect {
  Rect::new(
    region.x0 + f64::from(low.x),
    region.y0 + f64::from(low.y),
    region.x1 + f64::from(high.x),
    region.y1 + f64::from(high.y),
  )
}

fn inflate_rect(rect: Rect, reach: f64) -> Rect {
  if reach <= 0.0 {
    return rect;
  }
  Rect::new(
    rect.x0 - reach,
    rect.y0 - reach,
    rect.x1 + reach,
    rect.y1 + reach,
  )
}

fn affine_rect(affine: Affine, rect: Rect) -> Rect {
  let corners = [
    affine * Point::new(rect.x0, rect.y0),
    affine * Point::new(rect.x1, rect.y0),
    affine * Point::new(rect.x0, rect.y1),
    affine * Point::new(rect.x1, rect.y1),
  ];
  let mut mapped = Rect::from_points(corners[0], corners[0]);
  for corner in &corners[1..] {
    mapped = mapped.union_pt(*corner);
  }
  mapped
}

fn pull_back_plane(back: &Transform3D<f64>, region: Rect) -> Option<Rect> {
  let rect = euclid::default::Rect::new(
    Point2D::new(region.x0 as f32, region.y0 as f32),
    Size2D::new(region.width() as f32, region.height() as f32),
  );
  let mapped = map_rect(&back.cast::<f32>(), &rect)?;
  let pulled = Rect::new(
    f64::from(mapped.min_x()) - PULL_BACK_SLACK_CSS_PX,
    f64::from(mapped.min_y()) - PULL_BACK_SLACK_CSS_PX,
    f64::from(mapped.max_x()) + PULL_BACK_SLACK_CSS_PX,
    f64::from(mapped.max_y()) + PULL_BACK_SLACK_CSS_PX,
  );
  is_finite(pulled).then_some(pulled)
}

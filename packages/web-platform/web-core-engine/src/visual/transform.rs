// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Matrix construction for stacking-context roots.
//!
//! Every matrix here is in euclid's row-vector convention (`a.then(&b)`
//! applies `a` first), matching how stylo composes transform lists. A
//! stacking context's local matrix is composed unflattened
//! ([`ContextMatrix::with_list_unflattened`]) and flattened once
//! ([`flatten`]) before descendants compose onto it, so world matrices stay
//! 2D-projective (z fully decoupled) even when 3D functions (`matrix3d`,
//! `translateZ`, `rotateX`…) appear in a list. Inside a 3D rendering context
//! (`transform-style: preserve-3d`) the builder composes the unflattened
//! matrices of the context's members instead and flattens their product once,
//! into the plane the context is in. `perspective-origin` places the
//! vanishing point of a parent's `perspective` in its border box. The order is
//! built unscrolled, so a parent that scrolls contributes no offset to the fold.
//!
//! A context with no transform input (no `transform`, individual transform, offset path or parent
//! perspective) folds to the translation by its offset, so the builder takes that translation
//! without the fold. It keeps the fold's bits: the fold turns a `-0.0` offset into `+0.0`, which
//! `0.0 + offset` repeats, and a non-finite origin makes the fold NaN, so such an origin goes
//! through the fold. The translation is the unflattened fold as well, bit for bit, so a member of
//! a 3D rendering context with no transform input takes it as its unflattened local matrix.

use euclid::default::{Point2D, Rect, Size2D, Transform3D, Vector2D};
use kurbo::Affine;
use stylo::properties::ComputedValues;
use stylo::properties::style_structs::Box as BoxStyle;
use stylo::values::computed::CSSPixelLength;
use stylo::values::computed::motion::OffsetPath;
use stylo::values::computed::transform::{
  Rotate, Scale, Transform as ComputedTransform, Translate,
};
use stylo::values::generics::transform::{
  create_perspective_matrix, get_normalized_vector_and_angle,
};

#[derive(Debug, Clone, Copy)]
pub(crate) struct ParentPerspective {
  pub(crate) depth: f32,
  pub(crate) center: Point2D<f32>,
}

impl ParentPerspective {
  pub(crate) fn of(style: &ComputedValues, border_box: Size2D<f32>) -> Option<Self> {
    let box_style = style.get_box();
    match box_style.perspective {
      stylo::values::generics::box_::Perspective::None => None,
      stylo::values::generics::box_::Perspective::Length(ref depth) => {
        let origin = &box_style.perspective_origin;
        Some(Self {
          depth: depth.0.px(),
          center: Point2D::new(
            origin
              .horizontal
              .resolve(CSSPixelLength::new(border_box.width))
              .px(),
            origin
              .vertical
              .resolve(CSSPixelLength::new(border_box.height))
              .px(),
          ),
        })
      }
    }
  }

  fn matrix(&self) -> Transform3D<f32> {
    Transform3D::translation(-self.center.x, -self.center.y, 0.0)
      .then(&create_perspective_matrix(self.depth))
      .then(&Transform3D::translation(self.center.x, self.center.y, 0.0))
  }
}

pub(crate) fn flatten(mut matrix: Transform3D<f32>) -> Transform3D<f32> {
  matrix.m13 = 0.0;
  matrix.m23 = 0.0;
  matrix.m43 = 0.0;
  matrix.m31 = 0.0;
  matrix.m32 = 0.0;
  matrix.m34 = 0.0;
  matrix.m33 = 1.0;
  matrix
}

#[derive(Debug, Clone)]
pub(crate) struct ContextMatrix {
  reference: Rect<CSSPixelLength>,
  origin: Point2D<f32>,
  after: [Transform3D<f32>; 6],
  perspective: Option<Transform3D<f32>>,
  origin_z: f32,
}

impl ContextMatrix {
  pub(crate) fn of(
    style: &ComputedValues,
    border_box: Size2D<f32>,
    offset_in_parent: Point2D<f32>,
    parent_perspective: Option<ParentPerspective>,
  ) -> Self {
    let box_style = style.get_box();
    let (origin_x, origin_y, origin_z) = transform_origin(box_style, border_box);

    let offset = super::motion::offset_sample(style, border_box).map_or_else(
      Transform3D::identity,
      |sample| {
        Transform3D::rotation(0.0, 0.0, 1.0, euclid::Angle::radians(sample.angle)).then(
          &Transform3D::translation(
            sample.position.x - origin_x,
            sample.position.y - origin_y,
            0.0,
          ),
        )
      },
    );
    Self {
      reference: Rect::new(
        Point2D::origin(),
        Size2D::new(
          CSSPixelLength::new(border_box.width),
          CSSPixelLength::new(border_box.height),
        ),
      ),
      origin: Point2D::new(origin_x, origin_y),
      after: [
        offset,
        individual_scale(&box_style.scale),
        individual_rotate(&box_style.rotate),
        individual_translate(&box_style.translate, border_box),
        Transform3D::translation(origin_x, origin_y, origin_z),
        Transform3D::translation(offset_in_parent.x, offset_in_parent.y, 0.0),
      ],
      perspective: parent_perspective.map(|perspective| perspective.matrix()),
      origin_z,
    }
  }

  pub(crate) fn untransformed(
    style: &ComputedValues,
    border_box: Size2D<f32>,
    offset_in_parent: Point2D<f32>,
    parent_perspective: Option<ParentPerspective>,
  ) -> Option<Transform3D<f32>> {
    let box_style = style.get_box();
    if parent_perspective.is_some()
      || !box_style.transform.0.is_empty()
      || !matches!(box_style.translate, Translate::None)
      || !matches!(box_style.rotate, Rotate::None)
      || !matches!(box_style.scale, Scale::None)
      || !matches!(box_style.offset_path, OffsetPath::None)
    {
      return None;
    }
    let (x, y, z) = transform_origin(box_style, border_box);
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
      return None;
    }
    Some(Transform3D::translation(
      0.0 + offset_in_parent.x,
      0.0 + offset_in_parent.y,
      0.0,
    ))
  }

  pub(crate) fn with_list_unflattened(&self, list: &ComputedTransform) -> Transform3D<f32> {
    let mut matrix = Transform3D::translation(-self.origin.x, -self.origin.y, -self.origin_z)
      .then(&self.list_matrix(list).0);
    for factor in &self.after {
      matrix = matrix.then(factor);
    }
    if let Some(perspective) = &self.perspective {
      matrix = matrix.then(perspective);
    }
    matrix
  }

  pub(crate) fn list_matrix(&self, list: &ComputedTransform) -> (Transform3D<f32>, bool) {
    list
      .to_transform_3d_matrix(Some(&self.reference))
      .expect("computed transform lists with a reference box always convert")
  }

  #[expect(
    clippy::float_cmp,
    reason = "exactly the entries `Transform3D::is_2d` requires of a 2D matrix"
  )]
  pub(crate) fn projective(&self, list: &ComputedTransform) -> bool {
    let (matrix, has_3d) = self.list_matrix(list);
    (self.perspective.is_some() && has_3d)
      || matrix.m14 != 0.0
      || matrix.m24 != 0.0
      || matrix.m34 != 0.0
      || matrix.m44 != 1.0
  }

  pub(crate) fn reference_size(&self) -> Size2D<f32> {
    Size2D::new(
      self.reference.size.width.px(),
      self.reference.size.height.px(),
    )
  }

  pub(crate) fn origin(&self) -> Affine {
    Affine::translate((f64::from(self.origin.x), f64::from(self.origin.y)))
  }
}

#[cfg(test)]
impl ContextMatrix {}

fn transform_origin(box_style: &BoxStyle, border_box: Size2D<f32>) -> (f32, f32, f32) {
  let origin = &box_style.transform_origin;
  (
    origin
      .horizontal
      .resolve(CSSPixelLength::new(border_box.width))
      .px(),
    origin
      .vertical
      .resolve(CSSPixelLength::new(border_box.height))
      .px(),
    origin.depth.px(),
  )
}

pub(crate) fn planar<T: Copy + Into<f64>>(matrix: &Transform3D<T>) -> Affine {
  Affine::new([
    matrix.m11.into(),
    matrix.m12.into(),
    matrix.m21.into(),
    matrix.m22.into(),
    matrix.m41.into(),
    matrix.m42.into(),
  ])
}

pub(crate) fn is_projective(matrix: &Transform3D<f32>) -> bool {
  matrix.m14 != 0.0 || matrix.m24 != 0.0
}

pub(crate) fn leaves_plane(matrix: &Transform3D<f32>) -> bool {
  matrix.m13 != 0.0
    || matrix.m23 != 0.0
    || matrix.m43 != 0.0
    || matrix.m14 != 0.0
    || matrix.m24 != 0.0
}

pub(crate) fn item_affine(transform: &Transform3D<f32>, size: Size2D<f32>) -> Option<Affine> {
  if !transform.is_invertible() {
    return None;
  }
  let has_perspective =
    transform.m14 != 0.0 || transform.m24 != 0.0 || (transform.m44 - 1.0).abs() > 1e-6;
  if !has_perspective {
    return Some(planar(transform));
  }
  let [origin, right, down] = [(0.0, 0.0), (size.width, 0.0), (0.0, size.height)]
    .map(|(x, y)| transform.transform_point2d(Point2D::new(x, y)));
  let (origin, right, down) = (origin?, right?, down?);
  let place = (f64::from(origin.x), f64::from(origin.y));
  if size.width <= 0.0 || size.height <= 0.0 {
    return Some(Affine::translate(place));
  }
  let (width, height) = (f64::from(size.width), f64::from(size.height));
  Some(Affine::new([
    f64::from(right.x - origin.x) / width,
    f64::from(right.y - origin.y) / width,
    f64::from(down.x - origin.x) / height,
    f64::from(down.y - origin.y) / height,
    place.0,
    place.1,
  ]))
}

pub(crate) fn map_rect(matrix: &Transform3D<f32>, rect: &Rect<f32>) -> Option<Rect<f32>> {
  if is_translation(matrix) {
    return Some(rect.translate(Vector2D::new(matrix.m41, matrix.m42)));
  }
  let corners = [
    rect.min(),
    Point2D::new(rect.max_x(), rect.min_y()),
    rect.max(),
    Point2D::new(rect.min_x(), rect.max_y()),
  ];
  let mut projected = [Point2D::zero(); 4];
  for (point, corner) in projected.iter_mut().zip(corners) {
    *point = matrix.transform_point2d(corner)?;
  }
  Some(Rect::from_points(projected))
}

#[expect(
  clippy::float_cmp,
  reason = "exactly the entries a translation leaves at 0 and 1"
)]
fn is_translation(matrix: &Transform3D<f32>) -> bool {
  matrix.m11 == 1.0
    && matrix.m12 == 0.0
    && matrix.m14 == 0.0
    && matrix.m21 == 0.0
    && matrix.m22 == 1.0
    && matrix.m24 == 0.0
    && matrix.m44 == 1.0
}

fn individual_translate(translate: &Translate, border_box: Size2D<f32>) -> Transform3D<f32> {
  match translate {
    Translate::None => Transform3D::identity(),
    Translate::Translate(x, y, z) => Transform3D::translation(
      x.resolve(CSSPixelLength::new(border_box.width)).px(),
      y.resolve(CSSPixelLength::new(border_box.height)).px(),
      z.px(),
    ),
  }
}

fn individual_rotate(rotate: &Rotate) -> Transform3D<f32> {
  match *rotate {
    Rotate::None => Transform3D::identity(),
    Rotate::Rotate(angle) => {
      Transform3D::rotation(0.0, 0.0, 1.0, euclid::Angle::radians(angle.radians()))
    }
    Rotate::Rotate3D(x, y, z, angle) => {
      let (x, y, z, radians) = get_normalized_vector_and_angle(x, y, z, angle.radians());
      Transform3D::rotation(x, y, z, euclid::Angle::radians(radians))
    }
  }
}

fn individual_scale(scale: &Scale) -> Transform3D<f32> {
  match *scale {
    Scale::None => Transform3D::identity(),
    Scale::Scale(x, y, z) => Transform3D::scale(x, y, z),
  }
}

#[cfg(test)]
mod tests {
  use euclid::default::{Point2D, Size2D};

  use super::{ContextMatrix, ParentPerspective};
  use crate::test_common::Doc;

  fn styled(declarations: &[&str]) -> (Doc, Vec<crate::tree::document::NodeId>) {
    let mut doc = Doc::new();
    let root = doc.root;
    let ids = declarations
      .iter()
      .map(|declaration| {
        let id = doc.el(root, "view");
        doc.set_inline(id, declaration);
        id
      })
      .collect();
    doc.flush();
    (doc, ids)
  }

  #[test]
  fn any_transform_input_takes_the_full_fold() {
    let declarations: Vec<_> = [
      ("transform", "translateX(1px)"),
      ("translate", "1px"),
      ("rotate", "1deg"),
      ("scale", "2"),
      ("offset-path", "path('M 0 0 L 10 10')"),
      ("transform-origin", "1e30% 0"),
    ]
    .into_iter()
    .filter(|(property, value)| crate::test_common::parses(property, value))
    .map(|(property, value)| format!("{property}: {value}"))
    .collect();
    assert!(
      declarations.len() >= 3,
      "the transform list, the offset path and the origin parse: {declarations:?}",
    );
    let (doc, ids) = styled(&declarations.iter().map(String::as_str).collect::<Vec<_>>());
    let (size, offset) = (Size2D::new(1.0e11, 10.0), Point2D::new(3.0, 4.0));
    for (id, declaration) in ids.into_iter().zip(declarations) {
      assert_eq!(
        ContextMatrix::untransformed(&doc.style(id), size, offset, None),
        None,
        "{declaration}",
      );
    }
    let (doc, ids) = styled(&[""]);
    let perspective = ParentPerspective {
      depth: 100.0,
      center: Point2D::new(5.0, 5.0),
    };
    assert_eq!(
      ContextMatrix::untransformed(&doc.style(ids[0]), size, offset, Some(perspective)),
      None,
    );
  }
}

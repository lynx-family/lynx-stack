// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The reach of an exported transform track: the range each op's parameters
//! take over the curve's whole domain, and a region pulled back through every
//! delta that range allows.
//!
//! Culling reads the pullback, so one answer serves the whole domain. Each
//! op's parameters range independently, which only widens the set: the ranges
//! are a superset of what one progress value produces.
//!
//! The ranges exist where stylo interpolates op by op. A list holding an op
//! the reach does not model (matrix, skew, 3D rotation) or a mismatched
//! remainder stylo decomposes has no reach: its pullback admits everything.
//! A track whose matrix is projective ([`super::curves::TransformTrack::live`])
//! has none either.

use euclid::default::Size2D;
use kurbo::{Affine, Point, Rect};
use stylo::values::computed::transform::{
  Transform as ComputedTransform, TransformOperation as ComputedTransformOperation,
};
use stylo::values::computed::{CSSPixelLength, TimingFunction};
use stylo::values::generics::transform::GenericTransformOperation;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Interval {
  pub(crate) low: f64,
  pub(crate) high: f64,
}

impl Interval {
  const fn point(value: f64) -> Self {
    Self {
      low: value,
      high: value,
    }
  }

  pub(crate) fn union(self, other: Self) -> Self {
    Self {
      low: self.low.min(other.low),
      high: self.high.max(other.high),
    }
  }

  fn lerp(self, from: f64, to: f64) -> Self {
    let a = from + (to - from) * self.low;
    let b = from + (to - from) * self.high;
    Self {
      low: a.min(b),
      high: a.max(b),
    }
  }

  pub(crate) fn flipped(self) -> Self {
    Self {
      low: 1.0 - self.high,
      high: 1.0 - self.low,
    }
  }

  fn contains_zero(self) -> bool {
    self.low <= 0.0 && self.high >= 0.0
  }

  fn least_magnitude(self) -> f64 {
    self.low.abs().min(self.high.abs())
  }
}

pub(crate) fn eased_range(timing: &TimingFunction) -> Option<Interval> {
  let hull = |y1: f32, y2: f32| Interval {
    low: 0.0_f64.min(f64::from(y1)).min(f64::from(y2)),
    high: 1.0_f64.max(f64::from(y1)).max(f64::from(y2)),
  };
  Some(match *timing {
    TimingFunction::Keyword(_) | TimingFunction::Steps(..) => Interval {
      low: 0.0,
      high: 1.0,
    },
    TimingFunction::CubicBezier { y1, y2, .. } => hull(y1, y2),
    TimingFunction::SquareBezier { y, .. } => hull(y * (2.0 / 3.0), 1.0 + (y - 1.0) * (2.0 / 3.0)),
    TimingFunction::LinearFunction(_) => return None,
  })
}

#[derive(Clone, Copy)]
pub(crate) struct Segment<'a> {
  pub(crate) from: &'a ComputedTransform,
  pub(crate) to: &'a ComputedTransform,
  pub(crate) eased: Option<Interval>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
  Translate,
  Scale,
  Rotate,
}

impl Kind {
  const fn identity(self) -> [f64; 2] {
    match self {
      Self::Translate | Self::Rotate => [0.0, 0.0],
      Self::Scale => [1.0, 1.0],
    }
  }
}

#[derive(Debug, Clone, Copy)]
struct Op {
  kind: Kind,
  params: [f64; 2],
}

impl Op {
  fn of(op: &ComputedTransformOperation, reference: Size2D<f32>) -> Option<Self> {
    use GenericTransformOperation as T;
    let width = |length: &stylo::values::computed::LengthPercentage| {
      f64::from(length.resolve(CSSPixelLength::new(reference.width)).px())
    };
    let height = |length: &stylo::values::computed::LengthPercentage| {
      f64::from(length.resolve(CSSPixelLength::new(reference.height)).px())
    };
    let (kind, params) = match op {
      T::TranslateX(x) => (Kind::Translate, [width(x), 0.0]),
      T::TranslateY(y) => (Kind::Translate, [0.0, height(y)]),
      T::Translate(x, y) | T::Translate3D(x, y, _) => (Kind::Translate, [width(x), height(y)]),
      T::TranslateZ(_) => (Kind::Translate, [0.0, 0.0]),
      T::ScaleX(x) => (Kind::Scale, [f64::from(*x), 1.0]),
      T::ScaleY(y) => (Kind::Scale, [1.0, f64::from(*y)]),
      T::Scale(x, y) | T::Scale3D(x, y, _) => (Kind::Scale, [f64::from(*x), f64::from(*y)]),
      T::ScaleZ(_) => (Kind::Scale, [1.0, 1.0]),
      T::Rotate(angle) | T::RotateZ(angle) => (Kind::Rotate, [f64::from(angle.degrees()), 0.0]),
      _ => return None,
    };
    Some(Self { kind, params })
  }

  const fn identity(kind: Kind) -> Self {
    Self {
      kind,
      params: kind.identity(),
    }
  }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct OpReach {
  kind: Kind,
  ranges: [Interval; 2],
}

impl OpReach {
  fn between(from: Op, to: Op, eased: Interval) -> Self {
    debug_assert_eq!(from.kind, to.kind, "the shape pairs kinds");
    Self {
      kind: from.kind,
      ranges: [
        eased.lerp(from.params[0], to.params[0]),
        eased.lerp(from.params[1], to.params[1]),
      ],
    }
  }

  fn union(self, other: Self) -> Self {
    Self {
      kind: self.kind,
      ranges: [
        self.ranges[0].union(other.ranges[0]),
        self.ranges[1].union(other.ranges[1]),
      ],
    }
  }

  fn pull_back(self, region: Rect) -> Rect {
    let [x, y] = self.ranges;
    match self.kind {
      Kind::Translate => Rect::new(
        region.x0 - x.high,
        region.y0 - y.high,
        region.x1 - x.low,
        region.y1 - y.low,
      ),
      Kind::Scale => {
        let (x0, x1) = unscale(region.x0, region.x1, x);
        let (y0, y1) = unscale(region.y0, region.y1, y);
        Rect::new(x0, y0, x1, y1)
      }
      Kind::Rotate => swept(
        region,
        Interval {
          low: -x.high.to_radians(),
          high: -x.low.to_radians(),
        },
      ),
    }
  }
}

fn unscale(low: f64, high: f64, scale: Interval) -> (f64, f64) {
  let ends = [
    low / scale.low,
    low / scale.high,
    high / scale.low,
    high / scale.high,
  ];
  (
    ends.into_iter().fold(f64::INFINITY, f64::min),
    ends.into_iter().fold(f64::NEG_INFINITY, f64::max),
  )
}

fn swept(region: Rect, angles: Interval) -> Rect {
  let corners = [
    Point::new(region.x0, region.y0),
    Point::new(region.x1, region.y0),
    Point::new(region.x0, region.y1),
    Point::new(region.x1, region.y1),
  ];
  corners
    .into_iter()
    .map(|corner| arc_bounds(corner, angles))
    .reduce(|united, arc| united.union(arc))
    .expect("a rect has corners")
}

fn arc_bounds(point: Point, angles: Interval) -> Rect {
  let radius = point.to_vec2().hypot();
  let span = angles.high - angles.low;
  if span.is_nan() || span >= std::f64::consts::TAU {
    return Rect::new(-radius, -radius, radius, radius);
  }
  let start = Affine::rotate(angles.low) * point;
  let end = Affine::rotate(angles.high) * point;
  let mut bounds = Rect::from_points(start, end);
  let from = start.y.atan2(start.x);
  let quarter = std::f64::consts::FRAC_PI_2;
  let first = (from / quarter).ceil();
  for step in (0_u8..4).map(|offset| first + f64::from(offset)) {
    if step * quarter > from + span {
      break;
    }
    #[expect(
      clippy::cast_possible_truncation,
      reason = "a quarter-turn count in [−2, 5]"
    )]
    let axis = match (step as i64).rem_euclid(4) {
      0 => Point::new(radius, 0.0),
      1 => Point::new(0.0, radius),
      2 => Point::new(-radius, 0.0),
      _ => Point::new(0.0, -radius),
    };
    bounds = bounds.union_pt(axis);
  }
  bounds
}

#[derive(Debug, Clone)]
pub(crate) struct Reach(Option<Bounded>);

#[derive(Debug, Clone)]
struct Bounded {
  pre_inverse: Affine,
  ops: Vec<OpReach>,
  lift: Affine,
  inverse_norm: Option<f64>,
}

impl Reach {
  pub(crate) fn of<'a>(
    segments: impl IntoIterator<Item = Segment<'a>>,
    committed: &'a ComputedTransform,
    reference: Size2D<f32>,
    pre: Affine,
    committed_matrix: Affine,
  ) -> Self {
    let still = Segment {
      from: committed,
      to: committed,
      eased: Some(Interval::point(0.0)),
    };
    let ops = op_ranges(still, segments, reference);
    Self(ops.map(|ops| Bounded::new(ops, pre, committed_matrix)))
  }

  pub(crate) const fn unmodelled() -> Self {
    Self(None)
  }

  pub(crate) fn is_bounded(&self) -> bool {
    self.0.is_some()
  }

  pub(crate) fn pull_back(&self, region: Rect) -> Option<Rect> {
    let reach = self.0.as_ref()?;
    reach.inverse_norm?;
    let mut region = reach.pre_inverse.transform_rect_bbox(region);
    for op in &reach.ops {
      region = op.pull_back(region);
    }
    Some(reach.lift.transform_rect_bbox(region))
  }

  pub(crate) fn inverse_norm(&self) -> Option<f64> {
    self.0.as_ref()?.inverse_norm
  }
}

impl Bounded {
  fn new(ops: Vec<OpReach>, pre: Affine, committed: Affine) -> Self {
    let pre_inverse = pre.inverse();
    let conjugate = pre.spectral_norm() * pre_inverse.spectral_norm();
    let inverse_norm = ops
      .iter()
      .try_fold(conjugate * committed.spectral_norm(), |norm, op| {
        match op.kind {
          Kind::Scale if op.ranges.iter().any(|range| range.contains_zero()) => None,
          Kind::Scale => Some(
            norm
              / op.ranges[0]
                .least_magnitude()
                .min(op.ranges[1].least_magnitude()),
          ),
          Kind::Translate | Kind::Rotate => Some(norm),
        }
      });
    let lift = pre * committed;
    Self {
      pre_inverse,
      ops,
      lift,
      inverse_norm,
    }
  }
}

fn paired(segment: &Segment<'_>, reference: Size2D<f32>) -> Option<(Vec<(Op, Op)>, Interval)> {
  let eased = segment.eased?;
  let (from, to) = (&segment.from.0, &segment.to.0);
  let mut pairs = Vec::with_capacity(from.len().max(to.len()));
  for index in 0..from.len().max(to.len()) {
    let at = |list: &[ComputedTransformOperation]| match list.get(index) {
      Some(op) => Op::of(op, reference).map(Some),
      None => Some(None),
    };
    pairs.push(match (at(from)?, at(to)?) {
      (Some(from), Some(to)) if from.kind == to.kind => (from, to),
      (Some(from), None) => (from, Op::identity(from.kind)),
      (None, Some(to)) => (Op::identity(to.kind), to),
      _ => return None,
    });
  }
  Some((pairs, eased))
}

fn op_ranges<'a>(
  committed: Segment<'a>,
  segments: impl IntoIterator<Item = Segment<'a>>,
  reference: Size2D<f32>,
) -> Option<Vec<OpReach>> {
  let (pairs, eased) = paired(&committed, reference)?;
  let mut ops: Vec<OpReach> = pairs
    .into_iter()
    .map(|(from, to)| OpReach::between(from, to, eased))
    .collect();
  for segment in segments {
    let (pairs, eased) = paired(&segment, reference)?;
    for (index, op) in ops.iter_mut().enumerate() {
      let identity = Op::identity(op.kind);
      let (from, to) = pairs.get(index).copied().unwrap_or((identity, identity));
      if from.kind != op.kind {
        return None;
      }
      *op = op.union(OpReach::between(from, to, eased));
    }
    let known = ops.len();
    for &(from, to) in pairs.iter().skip(known) {
      let identity = Op::identity(from.kind);
      let before = OpReach::between(identity, identity, Interval::point(0.0));
      ops.push(before.union(OpReach::between(from, to, eased)));
    }
  }
  Some(ops)
}

#[cfg(test)]
mod tests {
  use stylo::values::computed::{Angle, LengthPercentage};
  use stylo::values::generics::easing::StepPosition;

  use super::*;
  use crate::test_common::Doc;
  use crate::tree::document::NodeId;

  type Operation = ComputedTransformOperation;

  fn translate(x: f32, y: f32) -> Operation {
    GenericTransformOperation::Translate(
      LengthPercentage::new_length(CSSPixelLength::new(x)),
      LengthPercentage::new_length(CSSPixelLength::new(y)),
    )
  }

  fn translate_x(x: f32) -> Operation {
    GenericTransformOperation::TranslateX(LengthPercentage::new_length(CSSPixelLength::new(x)))
  }

  fn rotate(degrees: f32) -> Operation {
    GenericTransformOperation::Rotate(Angle::from_degrees(degrees))
  }

  fn scale(x: f32, y: f32) -> Operation {
    GenericTransformOperation::Scale(x, y)
  }

  fn list(ops: Vec<Operation>) -> ComputedTransform {
    stylo::values::generics::transform::Transform(ops.into())
  }

  const LINEAR: Interval = Interval {
    low: 0.0,
    high: 1.0,
  };

  fn reach_of(
    segments: &[(ComputedTransform, ComputedTransform, Interval)],
    pre: Affine,
    committed: Affine,
  ) -> Reach {
    Reach::of(
      segments.iter().map(|(from, to, eased)| Segment {
        from,
        to,
        eased: Some(*eased),
      }),
      &segments[0].0,
      Size2D::new(100.0, 50.0),
      pre,
      committed,
    )
  }

  fn reach(segments: &[(ComputedTransform, ComputedTransform, Interval)]) -> Reach {
    reach_of(segments, Affine::IDENTITY, Affine::IDENTITY)
  }

  fn ops(reach: &Reach) -> &[OpReach] {
    &reach.0.as_ref().expect("a bounded reach").ops
  }

  fn translation(x: Interval, y: Interval) -> OpReach {
    OpReach {
      kind: Kind::Translate,
      ranges: [x, y],
    }
  }

  fn assert_rect(got: Rect, want: Rect) {
    let error = (got.x0 - want.x0)
      .abs()
      .max((got.y0 - want.y0).abs())
      .max((got.x1 - want.x1).abs())
      .max((got.y1 - want.y1).abs());
    assert!(error < 1e-9, "got {got:?}, want {want:?}");
  }

  #[test]
  fn an_easing_reaches_its_control_point_hull() {
    let overshoot = TimingFunction::CubicBezier {
      x1: 0.5,
      y1: -0.5,
      x2: 0.5,
      y2: 1.5,
    };
    assert_eq!(
      eased_range(&overshoot),
      Some(Interval {
        low: -0.5,
        high: 1.5
      })
    );
    for unit in [
      TimingFunction::Steps(4, StepPosition::JumpBoth),
      TimingFunction::Keyword(stylo::values::generics::easing::TimingKeyword::Ease),
    ] {
      assert_eq!(eased_range(&unit), Some(LINEAR));
    }
    let square =
      eased_range(&TimingFunction::SquareBezier { x: 0.5, y: 2.5 }).expect("a cubic in disguise");
    assert!(
      (square.high - 2.0).abs() < 1e-6 && square.low == 0.0,
      "{square:?}"
    );
  }

  #[test]
  fn a_bezier_segment_reaches_its_control_point_overshoot() {
    let reach = reach(&[(
      list(vec![translate_x(0.0)]),
      list(vec![translate_x(100.0)]),
      Interval {
        low: -0.5,
        high: 1.5,
      },
    )]);
    assert_eq!(
      ops(&reach),
      [translation(
        Interval {
          low: -50.0,
          high: 150.0
        },
        Interval::point(0.0),
      )],
    );
    let region = Rect::new(240.0, 0.0, 250.0, 10.0);
    assert_rect(
      reach.pull_back(region).expect("bounded"),
      Rect::new(90.0, 0.0, 300.0, 10.0),
    );
  }

  #[test]
  fn primitives_pair_and_pad_as_stylo_interpolates_them() {
    let half = GenericTransformOperation::TranslateY(LengthPercentage::new_percent(
      stylo::values::computed::Percentage(0.5),
    ));
    let reach = reach(&[
      (
        list(vec![translate_x(10.0)]),
        list(vec![translate(-20.0, 0.0), rotate(90.0)]),
        LINEAR,
      ),
      (list(vec![]), list(vec![half]), LINEAR),
    ]);
    assert_eq!(
      ops(&reach),
      [
        translation(
          Interval {
            low: -20.0,
            high: 10.0
          },
          Interval {
            low: 0.0,
            high: 25.0
          },
        ),
        OpReach {
          kind: Kind::Rotate,
          ranges: [
            Interval {
              low: 0.0,
              high: 90.0
            },
            Interval::point(0.0)
          ],
        },
      ],
    );
  }

  #[test]
  fn unmodeled_ops_and_decomposed_remainders_have_no_reach() {
    let matrix = GenericTransformOperation::Matrix(stylo::values::generics::transform::Matrix {
      a: 1.0,
      b: 0.0,
      c: 0.0,
      d: 1.0,
      e: 10.0,
      f: 0.0,
    });
    let skew = GenericTransformOperation::SkewX(Angle::from_degrees(10.0));
    let tilt = GenericTransformOperation::RotateX(Angle::from_degrees(10.0));
    for (from, to) in [
      (vec![translate_x(0.0)], vec![rotate(90.0)]),
      (vec![matrix.clone()], vec![matrix]),
      (vec![skew.clone()], vec![skew]),
      (vec![tilt.clone()], vec![tilt]),
    ] {
      let reach = reach(&[(list(from), list(to), LINEAR)]);
      assert!(!reach.is_bounded());
      assert!(reach.pull_back(Rect::new(0.0, 0.0, 1.0, 1.0)).is_none());
      assert!(reach.inverse_norm().is_none());
    }
  }

  #[test]
  fn a_pullback_undoes_the_last_applied_op_first() {
    let turned = || list(vec![translate(100.0, 0.0), rotate(90.0)]);
    let reach = reach(&[(turned(), turned(), LINEAR)]);
    let region = Rect::new(99.0, 49.0, 101.0, 51.0);
    assert_rect(
      reach.pull_back(region).expect("bounded"),
      Rect::new(49.0, -1.0, 51.0, 1.0),
    );
  }

  #[test]
  fn a_rotation_crossing_an_axis_reaches_the_axis_extreme() {
    let reach = reach(&[(
      list(vec![rotate(-120.0)]),
      list(vec![rotate(-30.0)]),
      LINEAR,
    )]);
    let pulled = reach
      .pull_back(Rect::new(10.0, 0.0, 10.0, 0.0))
      .expect("bounded");
    let (sin30, cos30) = 30_f64.to_radians().sin_cos();
    assert_rect(
      pulled,
      Rect::new(-10.0 * sin30, 10.0 * sin30, 10.0 * cos30, 10.0),
    );
  }

  #[test]
  fn a_full_turn_sweeps_the_whole_circle() {
    let reach = reach(&[(list(vec![rotate(0.0)]), list(vec![rotate(360.0)]), LINEAR)]);
    assert_rect(
      reach
        .pull_back(Rect::new(3.0, 4.0, 3.0, 4.0))
        .expect("bounded"),
      Rect::new(-5.0, -5.0, 5.0, 5.0),
    );
  }

  #[test]
  fn a_scale_range_divides_the_region_at_both_ends() {
    let reach = reach(&[(
      list(vec![scale(0.5, 1.0)]),
      list(vec![scale(2.0, 1.0)]),
      LINEAR,
    )]);
    assert_rect(
      reach
        .pull_back(Rect::new(-10.0, -10.0, 40.0, 10.0))
        .expect("bounded"),
      Rect::new(-20.0, -10.0, 80.0, 10.0),
    );
  }

  #[test]
  fn a_scale_range_reaching_zero_is_unbounded() {
    let region = Rect::new(0.0, 0.0, 10.0, 10.0);
    let scale_y = |y| GenericTransformOperation::ScaleY(y);
    for (from, to) in [(0.0, 1.0), (-1.0, 1.0)] {
      let reach = reach(&[(list(vec![scale_y(from)]), list(vec![scale_y(to)]), LINEAR)]);
      assert!(
        reach.is_bounded() && reach.pull_back(region).is_none() && reach.inverse_norm().is_none(),
        "scaleY({from}) to scaleY({to})",
      );
    }
    assert!(
      reach(&[(
        list(vec![scale(0.1, 0.1)]),
        list(vec![scale(1.0, 1.0)]),
        Interval {
          low: -0.5,
          high: 1.0
        },
      )])
      .pull_back(region)
      .is_none()
    );
  }

  #[test]
  fn the_fixed_maps_conjugate_the_op_ranges() {
    let reach = reach_of(
      &[(list(vec![rotate(0.0)]), list(vec![rotate(90.0)]), LINEAR)],
      Affine::translate((50.0, 50.0)),
      Affine::IDENTITY,
    );
    assert_rect(
      reach
        .pull_back(Rect::new(50.0, 60.0, 50.0, 60.0))
        .expect("bounded"),
      Rect::new(50.0, 50.0, 60.0, 60.0),
    );
  }

  #[test]
  fn a_curve_committed_mid_scale_lifts_through_the_committed_scale() {
    let reach = reach_of(
      &[(
        list(vec![scale(1.0, 1.0)]),
        list(vec![scale(2.0, 2.0)]),
        LINEAR,
      )],
      Affine::IDENTITY,
      Affine::scale(1.5),
    );
    assert_rect(
      reach
        .pull_back(Rect::new(10.0, 10.0, 30.0, 30.0))
        .expect("bounded"),
      Rect::new(7.5, 7.5, 45.0, 45.0),
    );
  }

  #[test]
  fn a_huge_constant_rotation_reaches_its_own_rotation() {
    let region = Rect::new(3.0, -4.0, 6.0, 8.0);
    for degrees in [1e18_f32, 1e20, -1e20, 3.6e22] {
      let turned = || list(vec![rotate(degrees)]);
      let reach = reach(&[(turned(), turned(), LINEAR)]);
      assert_rect(
        reach.pull_back(region).expect("bounded"),
        Affine::rotate(-f64::from(degrees).to_radians()).transform_rect_bbox(region),
      );
    }
  }

  #[test]
  fn a_sweep_after_many_turns_reaches_the_axis_it_passes() {
    let turns = 10_000.0 * 360.0;
    let reach = reach(&[(
      list(vec![rotate(-turns - 120.0)]),
      list(vec![rotate(-turns - 30.0)]),
      LINEAR,
    )]);
    let pulled = reach
      .pull_back(Rect::new(10.0, 0.0, 10.0, 0.0))
      .expect("bounded");
    let (sin30, cos30) = 30_f64.to_radians().sin_cos();
    assert_rect(
      pulled,
      Rect::new(-10.0 * sin30, 10.0 * sin30, 10.0 * cos30, 10.0),
    );
  }

  fn exported<R>(
    keyframes: &str,
    animation: &str,
    read: impl FnOnce(&Reach, &mut Doc, NodeId) -> R,
  ) -> R {
    let mut doc = Doc::with_css(&format!(
      "page {{ display: flex; width: 800px; height: 600px; }}
             .parent {{ display: flex; margin: 100px; width: 300px; height: 200px;
                        transform: matrix(1.5, 0.2, -0.3, 0.8, 60, -15); }}
             .mover {{ display: flex; width: 80px; height: 40px; background-color: teal;
                       transform-origin: 20px 10px; animation: {animation}; }}
             .auto {{ content-visibility: auto; width: 1px; height: 1px; }}
             @keyframes move {{ {keyframes} }}"
    ));
    let parent = doc.el(doc.root, "view.parent");
    let mover = doc.el(parent, "view.mover");
    let auto = doc.el(mover, "view.auto");
    doc.flush();
    doc.dom.advance_animations(0.0);
    assert!(doc.dom.advance_animations(0.3).needs_next_frame);
    doc.flush();
    let mut visual = crate::visual::VisualState::default();
    doc
      .dom
      .build_visual_order(&mut visual, &std::iter::once(auto).collect());
    let track = visual.order.animations[0]
      .transform
      .as_ref()
      .expect("a transform track");
    read(&track.reach, &mut doc, mover)
  }

  fn world(doc: &Doc, mover: NodeId) -> Affine {
    let (list, _) = doc
      .style(mover)
      .get_box()
      .transform
      .to_transform_3d_matrix(None)
      .expect("lengths resolve without a reference box");
    let [m11, m12, m21, m22, m41, m42] =
      [list.m11, list.m12, list.m21, list.m22, list.m41, list.m42].map(f64::from);
    Affine::translate((250.0, 200.0))
      * Affine::new([1.5, 0.2, -0.3, 0.8, 60.0, -15.0])
      * Affine::translate((-130.0, -90.0))
      * Affine::new([m11, m12, m21, m22, m41, m42])
      * Affine::translate((-20.0, -10.0))
  }

  #[test]
  fn every_sampled_delta_stays_inside_the_reach() {
    for (keyframes, animation) in [
      (
        "from { transform: translate(0px, 0px) rotate(-30deg) scale(0.5, 1.2); }
                 to { transform: translate(40px, -20px) rotate(90deg) scale(1.4, 0.8); }",
        "move 1s linear infinite",
      ),
      (
        "from { transform: translateX(-30px) scale(1.2); }
                 50% { transform: translate(16px, 10px) scale(0.6);
                       animation-timing-function: cubic-bezier(0.3, -0.6, 0.7, 1.6); }
                 to { transform: translateX(30px); }",
        "move 1s ease-in-out infinite alternate-reverse",
      ),
    ] {
      exported(keyframes, animation, |reach, doc, mover| {
        let region = Rect::new(10.0, -30.0, 290.0, 220.0);
        let pulled = reach.pull_back(region).expect("bounded");
        let norm = reach.inverse_norm().expect("bounded");
        let committed = world(doc, mover);
        let corners = [
          Point::new(region.x0, region.y0),
          Point::new(region.x1, region.y0),
          Point::new(region.x0, region.y1),
          Point::new(region.x1, region.y1),
        ];
        for step in 0_u8..=80 {
          let t = 0.3 + f64::from(step) / 40.0;
          doc.dom.advance_animations(t);
          doc.flush();
          let back = committed * world(doc, mover).inverse();
          for corner in corners {
            let point = back * corner;
            assert!(
              pulled.inflate(1e-3, 1e-3).contains(point),
              "t = {t}: pullback misses {point:?}"
            );
          }
          assert!(
            back.spectral_norm() <= norm + 1e-5,
            "t = {t}: {} past {norm}",
            back.spectral_norm(),
          );
        }
      });
    }
  }

  #[test]
  fn a_reversed_segment_eases_by_its_upper_keyframe() {
    let keyframes = "from { transform: translateX(0px); }
                         to { transform: translateX(100px);
                              animation-timing-function: cubic-bezier(0.5, -1, 0.5, 1); }";
    let reaches = |direction: &str| {
      exported(
        keyframes,
        &format!("move 1s linear infinite {direction}"),
        |reach, _, _| ops(reach)[0].ranges[0],
      )
    };
    assert_eq!(
      reaches("normal"),
      Interval {
        low: 0.0,
        high: 100.0
      }
    );
    assert_eq!(
      reaches("reverse"),
      Interval {
        low: 0.0,
        high: 200.0
      }
    );
  }
}

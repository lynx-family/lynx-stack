// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a host that runs scroll-driven animations with its own engine tells
//! the timelines and reads from them.
//!
//! Such a host draws each item of a circular container once, in the copy
//! nearest the middle of the scrollport, so the cascade samples that one
//! (`Document::set_circular_items_drawn_once`). The elements it runs
//! (`Document::set_animations_run_by_host`) are sampled again after the
//! cascade, so a scroll does not recascade them. `described_timeline` gives a timeline as it is
//! declared, with its source and insets resolved, for the host to build its
//! own.

use stylo::servo::animation::Animation;
use stylo_traits::ToCss;

use super::{Axis, Timeline};
use crate::style::composite_animations::{CompositeTimeline, ProgressAxis};
use crate::tree::document::{Document, NodeId};

impl From<Axis> for ProgressAxis {
  fn from(axis: Axis) -> Self {
    match axis {
      Axis::X => Self::X,
      Axis::Y => Self::Y,
    }
  }
}

impl Document {
  pub const fn set_circular_items_drawn_once(&mut self) {
    self.animations_mut().output.circular_items_drawn_once = true;
  }

  pub fn set_animations_run_by_host(&mut self, id: NodeId, by_host: bool) {
    let sampled_elsewhere = &mut self.animations_mut().timelines.sampled_elsewhere;
    if by_host {
      sampled_elsewhere.insert(id);
    } else {
      sampled_elsewhere.remove(&id);
    }
    self.animations_mut().output.note_moved([id]);
  }

  pub(crate) fn described_timeline(
    &self,
    id: NodeId,
    animation: &Animation,
  ) -> Option<(CompositeTimeline, Option<f64>, f64)> {
    let (timeline, ui, index) = self.declared_timeline(id, animation)?;
    let range = [
      ui.animation_range_start_mod(index).to_css_string(),
      ui.animation_range_end_mod(index).to_css_string(),
    ];
    let timeline = match timeline {
      Timeline::Scroll { source, axis } => CompositeTimeline::Scroll {
        source,
        axis: axis.into(),
        range,
      },
      Timeline::View {
        subject,
        axis,
        inset,
      } => {
        let source = self.nearest_scroll_container(subject)?;
        CompositeTimeline::View {
          source,
          subject,
          axis: axis.into(),
          inset: self.view_insets(source, axis, &inset)?,
          range,
        }
      }
    };
    let duration = ui.animation_duration_mod(index);
    Some((
      timeline,
      (!duration.is_auto()).then(|| f64::from(duration.seconds())),
      f64::from(ui.animation_delay_mod(index).seconds()),
    ))
  }
}

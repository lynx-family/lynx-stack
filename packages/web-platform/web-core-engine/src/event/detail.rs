// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What an event carries beside its type and its target: one shape per kind
//! of payload, shared by every layer that names an event.
//!
//! [`EventDetail`] is the one description of an event's payload in the
//! engine: the runtime fills it in from what the browser reports, an engine
//! component reads it, and the script boundary encodes it. No layer has a second model of it.
//!
//! A `Press` is one point three times: from the view, from the browser's
//! viewport and from its document. The other positions are from the view.
//!
//! One variant per *shape*, never per event name: a consumer that needs to
//! know which event it is reads the event's type. The enum is
//! `#[non_exhaustive]` so a consumer outside this crate keeps compiling when
//! a new shape arrives.

use std::sync::Arc;

use euclid::default::{Point2D, Vector2D};
use smallvec::SmallVec;

use crate::input::{Modifiers, PointerId, PointerKind};
use crate::tree::document::NodeId;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TouchPoint {
  pub identifier: PointerId,
  pub position: Point2D<f32>,
  pub flags: u8,
}

pub(crate) type TouchPoints = SmallVec<[TouchPoint; 2]>;

#[derive(Clone, Debug, Default, PartialEq)]
#[non_exhaustive]
pub enum EventDetail {
  #[default]
  None,
  Pointer {
    position: Point2D<f32>,
    id: PointerId,
    device: PointerKind,
    button: i16,
    buttons: u16,
  },
  Wheel {
    position: Point2D<f32>,
    delta: Vector2D<f32>,
  },
  Touch {
    position: Point2D<f32>,
    points: TouchPoints,
  },
  Press {
    position: Point2D<f32>,
    client: Point2D<f32>,
    page: Point2D<f32>,
  },
  Key {
    key: Arc<str>,
    code: Arc<str>,
    repeat: bool,
    modifiers: Modifiers,
    text: Option<Arc<str>>,
  },
  Input {
    input_type: &'static str,
    data: Option<Arc<str>>,
    is_composing: bool,
  },
  Composition {
    data: Arc<str>,
  },
  Focus {
    related_target: Option<NodeId>,
  },
  Exposure,
  ContentVisibility {
    skipped: bool,
  },
  Animation {
    name: Arc<str>,
  },
}

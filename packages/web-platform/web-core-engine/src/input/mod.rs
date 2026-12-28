// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The pointer vocabulary the host hands to the runtime, and the presses that
//! are active on a page.
//!
//! The browser owns the pointer and its hit test: an event reaches the runtime
//! with the element it happened at, so nothing here routes one. What is left is
//! which device and which phase, the modifier keys, and [`ActivePress`]: the
//! `:hover` and `:active` states a press puts on a chain of elements.

mod press;

pub use self::press::ActivePress;

pub type PointerId = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum PointerKind {
  Mouse,
  Touch,
  Pen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum PointerPhase {
  Down,
  Move,
  Up,
  Cancel,
}

impl PointerPhase {
  #[must_use]
  pub const fn event_name(self) -> &'static str {
    match self {
      Self::Down => "pointerdown",
      Self::Move => "pointermove",
      Self::Up => "pointerup",
      Self::Cancel => "pointercancel",
    }
  }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
#[allow(
  clippy::struct_excessive_bools,
  reason = "the four independent booleans `KeyboardEvent` itself reports"
)]
pub struct Modifiers {
  pub alt: bool,
  pub ctrl: bool,
  pub meta: bool,
  pub shift: bool,
}

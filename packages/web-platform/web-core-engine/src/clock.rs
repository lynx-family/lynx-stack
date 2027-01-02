// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The monotonic instant a component's own motion is timed with.
//!
//! Native targets use `std::time::Instant`. On `wasm32-unknown-unknown`,
//! `std::time::Instant` panics and pulling `web-time` / `js-sys` would emit a
//! host import when the embedder already syncs the monotonic clock on entry
//! (`sync_clock`).

#[cfg(not(target_arch = "wasm32"))]
pub use std::time::Instant as ClockInstant;

#[cfg(not(target_arch = "wasm32"))]
pub const fn sync_clock(_now_ms: f64) {}

#[cfg(target_arch = "wasm32")]
mod wasm_clock {
  use core::cell::Cell;
  use core::ops::Add;
  use core::time::Duration;

  std::thread_local! {
    static NOW: Cell<Duration> = const { Cell::new(Duration::ZERO) };
  }

  pub fn sync_clock(now_ms: f64) {
    if now_ms.is_finite() && now_ms > 0.0 {
      NOW.with(|cell| cell.set(Duration::from_secs_f64(now_ms / 1000.0)));
    }
  }

  #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
  pub struct ClockInstant(Duration);

  impl ClockInstant {
    #[must_use]
    pub fn now() -> Self {
      Self(NOW.with(Cell::get))
    }

    #[must_use]
    pub fn saturating_duration_since(self, earlier: Self) -> Duration {
      self.0.saturating_sub(earlier.0)
    }
  }

  impl Add<Duration> for ClockInstant {
    type Output = Self;

    fn add(self, rhs: Duration) -> Self::Output {
      Self(self.0.saturating_add(rhs))
    }
  }
}

#[cfg(target_arch = "wasm32")]
pub use wasm_clock::{ClockInstant, sync_clock};

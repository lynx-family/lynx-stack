// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a replaced box presents, named by a key.
//!
//! A picture is either a URL the page wrote, shared by every box that
//! presents it, or an id one element owns (a `video`'s). The browser draws
//! both; the document only needs to know that the box is a replaced one and
//! when its picture became another.

use std::num::NonZeroU64;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PictureId(NonZeroU64);

impl PictureId {
  #[must_use]
  #[expect(
    clippy::new_without_default,
    reason = "every call answers a different id, which `Default` would hide"
  )]
  pub fn new() -> Self {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    Self(NonZeroU64::new(id).expect("the counter starts at one and does not wrap"))
  }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum PictureKey {
  Url(Arc<str>),
  Id(PictureId),
}

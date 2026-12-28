// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Retained font bytes shared with Parley without copying the payload.

use std::sync::{Arc, Mutex, PoisonError, Weak};

use parley::fontique::{Blob, FontInfo, SourceId, SourceInfo, SourceKind};

type Payload = dyn AsRef<[u8]> + Send + Sync;

#[derive(Clone, Debug)]
pub struct FontBlob(Blob<u8>);

struct Shared {
  address: usize,
  len: usize,
  payload: Weak<Payload>,
  id: u64,
}

static SHARED: Mutex<Vec<Shared>> = Mutex::new(Vec::new());

impl FontBlob {
  pub(crate) fn new<Data>(data: Data) -> Self
  where
    Data: AsRef<[u8]> + Send + Sync + 'static,
  {
    let bytes = data.as_ref();
    let (address, len) = (bytes.as_ptr().addr(), bytes.len());
    let mut shared = SHARED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(blob) = shared
      .iter()
      .filter(|entry| entry.address == address && entry.len == len)
      .find_map(|entry| {
        let payload = entry.payload.upgrade()?;
        Some(Blob::from_raw_parts(payload, entry.id))
      })
    {
      return Self(blob);
    }
    shared.retain(|entry| entry.payload.strong_count() > 0);
    let blob = Blob::new(Arc::new(data));
    let (payload, id) = blob.clone().into_raw_parts();
    shared.push(Shared {
      address: blob.as_ref().as_ptr().addr(),
      len,
      payload: Arc::downgrade(&payload),
      id,
    });
    Self(blob)
  }

  #[must_use]
  pub fn from_static(data: &'static [u8]) -> Self {
    Self::new(data)
  }

  pub(super) fn into_inner(self) -> Blob<u8> {
    self.0
  }

  #[must_use]
  pub fn id(&self) -> u64 {
    self.0.id()
  }

  #[must_use]
  pub fn static_weight(&self) -> Option<f32> {
    let source = SourceInfo::new(SourceId::new(), SourceKind::Memory(self.0.clone()));
    let info = FontInfo::from_source(source, 0)?;
    (!info.has_weight_axis()).then(|| info.weight().value())
  }
}

impl AsRef<[u8]> for FontBlob {
  fn as_ref(&self) -> &[u8] {
    self.0.as_ref()
  }
}

impl From<Vec<u8>> for FontBlob {
  fn from(data: Vec<u8>) -> Self {
    Self::new(data)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn owned_vector_keeps_its_payload_allocation() {
    let data = vec![1, 2, 3, 4];
    let original = data.as_ptr();

    let blob = FontBlob::new(data);

    assert_eq!(blob.as_ref().as_ptr(), original);
  }

  #[test]
  fn handles_to_one_payload_share_one_blob() {
    static BYTES: [u8; 4] = [1, 2, 3, 4];
    let shared: Arc<[u8]> = Arc::from(vec![5, 6, 7, 8]);

    let first = FontBlob::new(Arc::clone(&shared));
    let second = FontBlob::new(Arc::clone(&shared));
    assert_eq!(first.id(), second.id());
    assert_eq!(
      FontBlob::from_static(&BYTES).id(),
      FontBlob::from_static(&BYTES).id()
    );

    let prefix = FontBlob::from_static(&BYTES[..2]);
    assert_ne!(prefix.id(), FontBlob::from_static(&BYTES).id());
  }

  #[test]
  fn equal_bytes_elsewhere_are_another_blob() {
    let first = FontBlob::new(vec![1, 2, 3, 4]);
    let second = FontBlob::new(vec![1, 2, 3, 4]);

    assert_ne!(first.id(), second.id());
  }

  #[test]
  fn a_file_without_a_weight_axis_has_the_weight_it_states() {
    let roboto = include_bytes!("../../../tests/fixtures/Roboto-Regular.ttf");

    assert_eq!(FontBlob::from_static(roboto).static_weight(), Some(400.0));
    assert_eq!(FontBlob::from_static(b"no font").static_weight(), None);
  }

  #[test]
  fn a_dropped_blob_is_not_revived() {
    let shared: Arc<[u8]> = Arc::from(vec![9, 9, 9]);
    let first = FontBlob::new(Arc::clone(&shared)).id();

    assert_ne!(FontBlob::new(shared).id(), first);
  }

  #[test]
  fn inline_payloads_with_different_bytes_are_different_blobs() {
    let blobs: Vec<FontBlob> = (0..4_u8).map(|byte| FontBlob::new([byte; 4])).collect();

    for (byte, blob) in (0..4_u8).zip(&blobs) {
      assert_eq!(blob.as_ref(), [byte; 4]);
    }
  }
}

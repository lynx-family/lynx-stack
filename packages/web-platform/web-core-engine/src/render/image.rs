// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The images a page names, and what the host has said about each.
//!
//! The host loads, decodes and draws; the document only names images. A
//! source is asked for once ([`ImageRegistry::take_wanted`]), and what the
//! host answers settles it: a natural size, or a failure. A settled source
//! never moves again, so its natural size, layout and `load`/`error` events
//! do not either. That a source is ready to be shown only adds to that, and
//! is the business of the elements that present it.
//!
//! Markup a page hands over directly (the Lynx `<svg content>`) is filed
//! under a synthetic source made from a hash of the bytes, so identical
//! markup is one entry and one request however many elements show it. Its
//! entry is forgotten when the last replaced box presenting it lets go: the
//! one removal the registry makes.

use std::sync::Arc;

use rustc_hash::FxHashMap;

#[derive(Clone, Debug)]
pub enum ImageEvent {
  Loaded {
    source: Arc<str>,
    width: u32,
    height: u32,
  },
  Failed {
    source: Arc<str>,
  },
  Ready {
    source: Arc<str>,
  },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ImageStatus {
  #[default]
  Pending,
  Bitmap {
    width: u32,
    height: u32,
  },
  Failed,
}

impl ImageStatus {
  #[must_use]
  pub const fn natural_size(self) -> Option<(u32, u32)> {
    match self {
      Self::Bitmap { width, height } => Some((width, height)),
      Self::Pending | Self::Failed => None,
    }
  }
}

const SYNTHETIC_SOURCE_PREFIX: &str = "svg-content:";

fn is_synthetic_source(source: &str) -> bool {
  source.starts_with(SYNTHETIC_SOURCE_PREFIX)
}

fn synthetic_source(markup: &[u8]) -> String {
  let hash = siphasher::sip128::SipHasher13::new().hash(markup).as_u128();
  format!("{SYNTHETIC_SOURCE_PREFIX}{hash:032x}")
}

pub(crate) type DocumentRequest = (Arc<str>, Box<[u8]>);

#[derive(Debug, Default)]
struct Entry {
  status: ImageStatus,
  presenters: u32,
}

#[derive(Debug, Default)]
pub(crate) struct ImageRegistry {
  entries: FxHashMap<Arc<str>, Entry>,
  wanted: Vec<Arc<str>>,
  document_requests: Vec<DocumentRequest>,
}

impl ImageRegistry {
  pub(crate) fn request(&mut self, source: &str) -> (Arc<str>, ImageStatus) {
    if let Some((key, entry)) = self.entries.get_key_value(source) {
      return (Arc::clone(key), entry.status);
    }
    let key = Arc::<str>::from(source);
    if !is_synthetic_source(source) {
      self.wanted.push(Arc::clone(&key));
      self.entries.insert(Arc::clone(&key), Entry::default());
    }
    (key, ImageStatus::Pending)
  }

  pub(crate) fn status(&self, source: &str) -> ImageStatus {
    self
      .entries
      .get(source)
      .map_or(ImageStatus::Pending, |entry| entry.status)
  }

  pub(crate) fn bind(&mut self, source: &str) -> Arc<str> {
    let (key, _) = self.request(source);
    if let Some(entry) = self.entries.get_mut(source) {
      entry.presenters += 1;
    }
    key
  }

  pub(crate) fn unbind(&mut self, source: &str) {
    let Some(entry) = self.entries.get_mut(source) else {
      return;
    };
    entry.presenters = entry.presenters.saturating_sub(1);
    if entry.presenters == 0 && is_synthetic_source(source) {
      self.entries.remove(source);
      self
        .document_requests
        .retain(|(requested, ..)| &**requested != source);
    }
  }

  pub(crate) fn insert_document(&mut self, markup: &[u8]) -> Arc<str> {
    let source = synthetic_source(markup);
    if let Some((known, _)) = self.entries.get_key_value(source.as_str()) {
      return Arc::clone(known);
    }
    let source = Arc::<str>::from(source);
    self.entries.insert(Arc::clone(&source), Entry::default());
    self
      .document_requests
      .push((Arc::clone(&source), Box::from(markup)));
    source
  }

  pub(crate) fn take_document_requests(&mut self) -> Vec<DocumentRequest> {
    std::mem::take(&mut self.document_requests)
  }

  pub(crate) fn take_wanted(&mut self) -> Vec<Arc<str>> {
    std::mem::take(&mut self.wanted)
  }

  pub(crate) fn apply(&mut self, event: &ImageEvent) -> Option<(Arc<str>, ImageStatus)> {
    let (source, status) = match event {
      ImageEvent::Loaded {
        source,
        width,
        height,
      } if *width > 0 && *height > 0 => (
        source,
        ImageStatus::Bitmap {
          width: *width,
          height: *height,
        },
      ),
      ImageEvent::Loaded { source, .. } | ImageEvent::Failed { source } => {
        (source, ImageStatus::Failed)
      }
      ImageEvent::Ready { .. } => return None,
    };
    if is_synthetic_source(source) && !self.entries.contains_key(&**source) {
      return None;
    }
    let entry = self.entries.entry(Arc::clone(source)).or_default();
    if entry.status != ImageStatus::Pending {
      return None;
    }
    entry.status = status;
    Some((Arc::clone(source), status))
  }

  pub(crate) fn knows(&self, source: &str) -> bool {
    self.entries.contains_key(source)
  }
}

#[cfg(test)]
mod tests {
  use std::sync::Arc;

  use super::{
    ImageEvent, ImageRegistry, ImageStatus, SYNTHETIC_SOURCE_PREFIX, is_synthetic_source,
    synthetic_source,
  };

  const ICON: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"/>"#;
  const OTHER: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" width="6" height="6"/>"#;

  fn settled(registry: &mut ImageRegistry, event: &ImageEvent) -> Option<ImageStatus> {
    registry.apply(event).map(|(_, status)| status)
  }

  fn loaded(source: &str, width: u32, height: u32) -> ImageEvent {
    ImageEvent::Loaded {
      source: Arc::from(source),
      width,
      height,
    }
  }

  fn failed(source: &str) -> ImageEvent {
    ImageEvent::Failed {
      source: Arc::from(source),
    }
  }

  #[test]
  fn requesting_a_source_asks_the_host_for_it() {
    let mut registry = ImageRegistry::default();
    assert_eq!(registry.request("app:///a.png").1, ImageStatus::Pending);

    assert_eq!(
      registry.take_wanted(),
      vec![Arc::<str>::from("app:///a.png")],
      "the request asks the host for the source"
    );
    assert!(registry.take_wanted().is_empty(), "and asks exactly once");
  }

  #[test]
  fn two_requests_of_one_source_ask_once() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///a.png");
    let _ = registry.request("app:///a.png");

    assert_eq!(registry.take_wanted().len(), 1);
  }

  #[test]
  fn a_zero_intrinsic_axis_is_a_load_failure() {
    for (width, height) in [(0, 4), (4, 0)] {
      let mut registry = ImageRegistry::default();
      let _ = registry.request("app:///bad.png");
      registry.take_wanted();
      registry.apply(&loaded("app:///bad.png", width, height));
      assert_eq!(
        registry.status("app:///bad.png"),
        ImageStatus::Failed,
        "{width}x{height} has no usable intrinsic size"
      );
    }
  }

  #[test]
  fn a_loaded_image_never_regresses() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///a.png");
    registry.take_wanted();
    assert!(registry.apply(&loaded("app:///a.png", 10, 10)).is_some());

    assert!(
      registry.apply(&failed("app:///a.png")).is_none(),
      "a late failure on a loaded image moves nothing"
    );

    assert!(
      registry.apply(&loaded("app:///a.png", 99, 99)).is_none(),
      "and a repeated report moves nothing"
    );
    assert_eq!(
      registry.status("app:///a.png").natural_size(),
      Some((10, 10)),
      "the first size is the size"
    );
  }

  #[test]
  fn a_failed_image_is_terminal() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///a.png");
    registry.take_wanted();
    registry.apply(&failed("app:///a.png"));
    assert_eq!(registry.status("app:///a.png"), ImageStatus::Failed);
    assert!(
      registry.apply(&loaded("app:///a.png", 4, 4)).is_none(),
      "a failure is terminal: pixels arriving later change nothing"
    );
    assert_eq!(registry.status("app:///a.png"), ImageStatus::Failed);
  }

  #[test]
  fn a_report_answers_the_status_it_settled() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///a.png");
    assert_eq!(
      settled(&mut registry, &loaded("app:///a.png", 12, 6)),
      Some(ImageStatus::Bitmap {
        width: 12,
        height: 6,
      })
    );
    assert_eq!(
      settled(&mut registry, &failed("app:///b.png")),
      Some(ImageStatus::Failed),
      "a failure settles too, requested or not"
    );
  }

  #[test]
  fn a_zero_axis_load_settles_as_a_failure() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///bad.png");
    assert_eq!(
      settled(&mut registry, &loaded("app:///bad.png", 0, 4)),
      Some(ImageStatus::Failed)
    );
    assert_eq!(registry.status("app:///bad.png"), ImageStatus::Failed);
  }

  #[test]
  fn a_settled_source_answers_a_later_request() {
    let mut registry = ImageRegistry::default();
    let _ = registry.request("app:///a.png");
    assert_eq!(registry.request("app:///a.png").1, ImageStatus::Pending);

    registry.apply(&loaded("app:///a.png", 12, 6));
    registry.apply(&failed("app:///b.png"));
    assert_eq!(
      registry.request("app:///a.png").1,
      ImageStatus::Bitmap {
        width: 12,
        height: 6,
      }
    );
    assert_eq!(registry.request("app:///b.png").1, ImageStatus::Failed);
    let _ = registry.take_wanted();
    assert_eq!(
      registry.status("app:///never-seen.png"),
      ImageStatus::Pending,
      "a source nothing has asked for has settled on nothing"
    );
    assert!(
      registry.take_wanted().is_empty(),
      "and reading a status asks for nothing"
    );
  }

  #[test]
  fn a_status_names_the_natural_size_of_a_loaded_source_only() {
    assert_eq!(
      ImageStatus::Bitmap {
        width: 4,
        height: 2,
      }
      .natural_size(),
      Some((4, 2))
    );
    assert_eq!(ImageStatus::Pending.natural_size(), None);
    assert_eq!(ImageStatus::Failed.natural_size(), None);
  }

  #[test]
  fn the_source_names_the_markup() {
    let source = synthetic_source(ICON);
    let digits = source
      .strip_prefix(SYNTHETIC_SOURCE_PREFIX)
      .expect("the prefix");
    assert_eq!(digits.len(), 32, "{source}");
    assert!(
      digits
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
      "{source}"
    );
    assert!(is_synthetic_source(&source));
    assert_eq!(source, synthetic_source(ICON));
    assert_ne!(source, synthetic_source(OTHER));
    assert_ne!(
      source,
      synthetic_source(&ICON[..ICON.len() - 1]),
      "a prefix of the markup is another document"
    );
  }

  #[test]
  fn identical_markup_is_one_entry_and_one_request() {
    let mut registry = ImageRegistry::default();
    let first = registry.insert_document(ICON);
    registry.bind(&first);
    let second = registry.insert_document(ICON);
    registry.bind(&second);

    assert!(Arc::ptr_eq(&first, &second), "one name, one allocation");
    let requests = registry.take_document_requests();
    assert_eq!(requests.len(), 1, "one request");
    let (source, bytes) = requests.into_iter().next().expect("one document");
    assert!(Arc::ptr_eq(&source, &first));
    assert_eq!(&*bytes, ICON);
    assert!(registry.apply(&loaded(&source, 8, 4)).is_some());

    let third = registry.insert_document(ICON);
    registry.bind(&third);
    assert_eq!(registry.take_document_requests(), []);
    assert!(registry.status(&third).natural_size().is_some());
  }

  #[test]
  fn document_requests_drain_once() {
    let mut registry = ImageRegistry::default();
    let icon = registry.insert_document(ICON);
    registry.bind(&icon);
    assert_eq!(registry.take_document_requests().len(), 1);
    assert_eq!(registry.take_document_requests(), []);

    let other = registry.insert_document(OTHER);
    registry.bind(&other);
    let requests = registry.take_document_requests();
    assert_eq!(requests.len(), 1);
    assert!(Arc::ptr_eq(&requests[0].0, &other));
  }

  #[test]
  fn a_synthetic_source_is_never_asked_of_the_host() {
    let mut registry = ImageRegistry::default();
    let icon = registry.insert_document(ICON);
    registry.bind(&icon);
    assert_eq!(registry.status(&icon), ImageStatus::Pending);
    let _ = registry.request(&synthetic_source(OTHER));
    assert_eq!(registry.take_wanted(), []);
  }

  #[test]
  fn a_synthetic_source_named_by_a_page_files_nothing() {
    let mut registry = ImageRegistry::default();
    let named = synthetic_source(ICON);
    assert_eq!(registry.request(&named).1, ImageStatus::Pending);
    registry.bind(&named);
    assert!(!registry.knows(&named));
    assert_eq!(registry.take_wanted(), []);

    let icon = registry.insert_document(ICON);
    assert_eq!(&*icon, named);
    assert_eq!(
      registry.take_document_requests().len(),
      1,
      "still requested"
    );
  }

  #[test]
  fn the_last_unbind_forgets_a_synthetic_source() {
    let mut registry = ImageRegistry::default();
    let icon = registry.insert_document(ICON);
    registry.bind(&icon);
    registry.bind(&icon);

    registry.unbind(&icon);
    assert!(registry.knows(&icon), "one binder is left");
    registry.unbind(&icon);
    assert!(!registry.knows(&icon), "forgotten with the last binder");
    assert!(
      registry.take_document_requests().is_empty(),
      "and its markup is never asked for"
    );

    registry.bind("app:///a.svg");
    registry.unbind("app:///a.svg");
    assert!(registry.knows("app:///a.svg"), "a host source never goes");
  }

  #[test]
  fn a_report_for_a_forgotten_source_moves_nothing() {
    let mut registry = ImageRegistry::default();
    let icon = registry.insert_document(ICON);
    registry.bind(&icon);
    registry.unbind(&icon);

    let event = loaded(&icon, 8, 4);
    assert!(registry.apply(&event).is_none());
    assert!(!registry.knows(&icon));

    let again = registry.insert_document(ICON);
    registry.bind(&again);
    assert_eq!(registry.take_document_requests().len(), 1);
    assert!(registry.apply(&event).is_some(), "the new entry is pending");
    assert!(
      registry.apply(&event).is_none(),
      "a second report for the settled source moves nothing"
    );
  }
}

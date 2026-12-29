// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The sources of the document's `image` and `svg` elements, which of them
//! each element presents, and what their settling owes script.
//!
//! The document engine presents one picture on a replaced box and loads URLs,
//! and knows nothing of the elements; an `image`'s two sources, the choice
//! between them, and its `load` and `error` are this module's. The browser
//! plays an animated picture, so nothing here knows of playback.
//!
//! `src` and `placeholder` are concurrent requests, not a fallback chain: a
//! placeholder is not what the element reaches for once its source fails. A
//! `src` with pixels replaces the placeholder permanently. A bitmap can load
//! measured, with no pixels, and only the host knows when it has some, so
//! until it reports the `src` ready the element presents the placeholder: no
//! frame draws neither. A `src` the element already presented as a loaded
//! picture stays presented, since going back to the placeholder would show the
//! `src`, then the placeholder, then the `src` again. The element's record
//! keeps that fact, because the box's picture URL is the same whether the
//! `src` was presented pending, with nothing to draw, or once loaded; renaming
//! `src` clears it. The ready set only grows, as a status never moves once
//! settled. The natural size presented is always that of the picture
//! presented, because `object-fit` resolves one against the other.
//!
//! Only an element's own `src` produces an outcome: a placeholder is an
//! interim picture the page did not ask about, so its endings fire nothing.
//! An outcome known at the write is queued rather than dispatched, because it
//! happens inside a JavaScript call. An element's record goes when the
//! element is freed, so a late report names no stale id.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use crate::link::{ImageEvent, ImageStatus, NodeId, PictureKey};
use rustc_hash::FxHashMap;
use smallvec::SmallVec;

use super::LynxDocument;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ImageRole {
  Source,
  Placeholder,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageOutcome {
  Loaded {
    node: NodeId,
    width: u32,
    height: u32,
  },
  Failed {
    node: NodeId,
  },
}

impl ImageOutcome {
  fn of(node: NodeId, status: ImageStatus) -> Option<Self> {
    match status {
      ImageStatus::Pending => None,
      ImageStatus::Failed => Some(Self::Failed { node }),
      ImageStatus::Bitmap { width, height } => Some(Self::Loaded {
        node,
        width,
        height,
      }),
    }
  }
}

#[derive(Debug, Default)]
struct Named {
  source: Option<Arc<str>>,
  placeholder: Option<Arc<str>>,
  source_presented: bool,
}

impl Named {
  fn get(&self, role: ImageRole) -> Option<&Arc<str>> {
    match role {
      ImageRole::Source => self.source.as_ref(),
      ImageRole::Placeholder => self.placeholder.as_ref(),
    }
  }

  fn slot(&mut self, role: ImageRole) -> &mut Option<Arc<str>> {
    match role {
      ImageRole::Source => &mut self.source,
      ImageRole::Placeholder => &mut self.placeholder,
    }
  }
}

#[derive(Debug, Default)]
struct State {
  elements: FxHashMap<NodeId, Named>,
  holders: FxHashMap<Arc<str>, SmallVec<[(NodeId, ImageRole); 1]>>,
  ready: rustc_hash::FxHashSet<Arc<str>>,
}

impl State {
  fn unhold(&mut self, source: &str, holder: (NodeId, ImageRole)) {
    if let Some(holders) = self.holders.get_mut(source) {
      holders.retain(|held| *held != holder);
      if holders.is_empty() {
        self.holders.remove(source);
      }
    }
  }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct ImageSources(Rc<RefCell<State>>);

impl ImageSources {
  pub(crate) fn clear(&self) {
    self.0.take();
  }

  pub(crate) fn set(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    role: ImageRole,
    value: Option<&str>,
  ) -> Option<ImageOutcome> {
    let held = self
      .0
      .borrow()
      .elements
      .get(&element)
      .and_then(|named| named.get(role).cloned());
    if held.as_deref() == value {
      return None;
    }
    let status = value.map(|value| document.request_image(value));
    {
      let mut state = self.0.borrow_mut();
      if let Some(previous) = &held {
        state.unhold(previous, (element, role));
      }
      let value = value.map(Arc::<str>::from);
      if let Some(value) = &value {
        state
          .holders
          .entry(Arc::clone(value))
          .or_default()
          .push((element, role));
      }
      let named = state.elements.entry(element).or_default();
      named.source_presented &= role != ImageRole::Source;
      *named.slot(role) = value;
      if named.source.is_none() && named.placeholder.is_none() {
        state.elements.remove(&element);
      }
    }
    let outcome = status
      .filter(|_| role == ImageRole::Source)
      .and_then(|status| ImageOutcome::of(element, status));
    self.present(document, element);
    outcome
  }

  pub(crate) fn set_document(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    bytes: &[u8],
  ) -> Option<ImageOutcome> {
    let source = document.insert_image_document(bytes);
    self.set(document, element, ImageRole::Source, Some(&source))
  }

  pub(crate) fn settle(
    &self,
    document: &mut LynxDocument,
    settled: &[(Arc<str>, ImageStatus)],
  ) -> Vec<ImageOutcome> {
    let mut outcomes = Vec::new();
    for (source, status) in settled {
      let holders = self
        .0
        .borrow()
        .holders
        .get(source)
        .cloned()
        .unwrap_or_default();
      for (node, role) in holders {
        if role == ImageRole::Source {
          outcomes.extend(ImageOutcome::of(node, *status));
        }
        self.present(document, node);
      }
    }
    outcomes
  }

  pub(crate) fn holders(&self, source: &str) -> SmallVec<[NodeId; 1]> {
    let state = self.0.borrow();
    let holders = state.holders.get(source).into_iter().flatten();
    holders.map(|(node, _)| *node).collect()
  }

  pub(crate) fn forget(&self, element: NodeId) {
    let mut state = self.0.borrow_mut();
    let Some(named) = state.elements.remove(&element) else {
      return;
    };
    for role in [ImageRole::Source, ImageRole::Placeholder] {
      if let Some(source) = named.get(role) {
        state.unhold(source, (element, role));
      }
    }
  }

  #[cfg(test)]
  pub(crate) fn source(&self, element: NodeId, role: ImageRole) -> Option<Arc<str>> {
    self
      .0
      .borrow()
      .elements
      .get(&element)
      .and_then(|named| named.get(role).cloned())
  }

  fn present(&self, document: &mut LynxDocument, element: NodeId) {
    let (source, placeholder, kept) = {
      let state = self.0.borrow();
      let named = state.elements.get(&element);
      let source = named.and_then(|named| named.source.clone());
      let kept = named.is_some_and(|named| named.source_presented)
        || source
          .as_ref()
          .is_some_and(|source| state.ready.contains(source));
      (
        source,
        named.and_then(|named| named.placeholder.clone()),
        kept,
      )
    };
    let natural = |name: &Option<Arc<str>>| {
      name
        .as_deref()
        .and_then(|name| document.image_status(name).natural_size())
    };
    let mut source_presented = false;
    let presented = match (natural(&source), natural(&placeholder)) {
      (Some(_), Some(size)) if !kept => {
        placeholder.map(|placeholder| (PictureKey::Url(placeholder), Some(size)))
      }
      (Some(size), _) => {
        source_presented = true;
        source.map(|source| (PictureKey::Url(source), Some(size)))
      }
      (None, Some(size)) => {
        placeholder.map(|placeholder| (PictureKey::Url(placeholder), Some(size)))
      }
      (None, None) => source
        .or(placeholder)
        .map(|name| (PictureKey::Url(name), None)),
    };
    if source_presented && let Some(named) = self.0.borrow_mut().elements.get_mut(&element) {
      named.source_presented = true;
    }
    document.set_picture(element, presented);
  }

  fn note_ready(&self, events: &[ImageEvent]) -> Vec<NodeId> {
    let mut state = self.0.borrow_mut();
    let mut elements = Vec::new();
    for event in events {
      let ImageEvent::Ready { source } = event else {
        continue;
      };
      if !state.ready.insert(Arc::clone(source)) {
        continue;
      }
      elements.extend(
        state
          .holders
          .get(source)
          .into_iter()
          .flatten()
          .filter(|(_, role)| *role == ImageRole::Source)
          .map(|(node, _)| *node),
      );
    }
    elements
  }
}

pub(crate) fn apply_image_events(
  document: &mut LynxDocument,
  sources: &ImageSources,
  events: &[ImageEvent],
) -> Vec<ImageOutcome> {
  let ready = sources.note_ready(events);
  let settled = document.apply_image_events(events);
  let outcomes = sources.settle(document, &settled);
  for element in ready {
    sources.present(document, element);
  }
  outcomes
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use std::sync::Arc;

  use crate::link::{ImageEvent, ImageStatus, NodeId, PictureKey};

  use super::super::test_support::{child, with_image_sources};
  use super::super::{LynxDocument, PageConfig};
  use super::{ImageOutcome, ImageRole, ImageSources, apply_image_events};

  const SRC: &str = "app:///a.png";
  const OTHER_SRC: &str = "app:///b.png";
  const PLACEHOLDER: &str = "app:///p.png";

  fn images() -> (LynxDocument, ImageSources) {
    let (document, _, sources) = with_image_sources(PageConfig::default());
    (document, sources)
  }

  fn element(document: &mut LynxDocument) -> NodeId {
    child(document, "view", "position: absolute")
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

  fn presented(document: &LynxDocument, element: NodeId) -> Option<String> {
    match document.picture(element) {
      Some(PictureKey::Url(source)) => Some(source.to_string()),
      _ => None,
    }
  }

  fn natural(document: &mut LynxDocument, element: NodeId) -> (f32, f32) {
    document.layout();
    let layout = document.rounded_layout(element).expect("laid out");
    (layout.size.width, layout.size.height)
  }

  fn ready(source: &str) -> ImageEvent {
    ImageEvent::Ready {
      source: Arc::from(source),
    }
  }

  fn with_placeholder(document: &mut LynxDocument, sources: &ImageSources) -> NodeId {
    let image = element(document);
    sources.set(document, image, ImageRole::Source, Some(SRC));
    sources.set(document, image, ImageRole::Placeholder, Some(PLACEHOLDER));
    apply_image_events(document, sources, &[loaded(PLACEHOLDER, 4, 4)]);
    image
  }

  #[test]
  fn a_source_with_pixels_replaces_the_placeholder() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    assert_eq!(
      natural(&mut document, image),
      (0.0, 0.0),
      "neither source has pixels yet, so there is no bitmap to describe"
    );

    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(presented(&document, image).as_deref(), Some(PLACEHOLDER));
    assert_eq!(natural(&mut document, image), (4.0, 4.0));

    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]),
      vec![ImageOutcome::Loaded {
        node: image,
        width: 40,
        height: 20
      }],
      "the load is reported at the load"
    );
    assert_eq!(
      presented(&document, image).as_deref(),
      Some(PLACEHOLDER),
      "a loaded source with no pixels yet leaves the placeholder presented"
    );
    assert_eq!(natural(&mut document, image), (4.0, 4.0));

    assert_eq!(
      apply_image_events(&mut document, &sources, &[ready(SRC)]),
      [],
      "a ready report owes no event"
    );
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    assert_eq!(
      natural(&mut document, image),
      (40.0, 20.0),
      "the element's own source takes over the moment it has pixels"
    );
  }

  #[test]
  fn a_load_and_its_pixels_in_one_batch_present_the_source_directly() {
    let (mut document, sources) = images();
    let image = with_placeholder(&mut document, &sources);
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20), ready(SRC)]),
      vec![ImageOutcome::Loaded {
        node: image,
        width: 40,
        height: 20
      }]
    );
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
  }

  #[test]
  fn a_source_reported_ready_before_it_loads_is_presented_at_its_load() {
    let (mut document, sources) = images();
    let image = with_placeholder(&mut document, &sources);
    apply_image_events(&mut document, &sources, &[ready(SRC)]);
    assert_eq!(presented(&document, image).as_deref(), Some(PLACEHOLDER));
    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
  }

  #[test]
  fn with_no_loaded_placeholder_a_loaded_source_is_presented_at_once() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]),
      vec![ImageOutcome::Loaded {
        node: image,
        width: 40,
        height: 20
      }]
    );
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
  }

  #[test]
  fn a_placeholder_arriving_after_the_source_changes_nothing() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );

    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]);
    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    assert_eq!(natural(&mut document, image), (40.0, 20.0));
  }

  #[test]
  fn a_placeholder_named_after_the_source_is_presented_never_replaces_it() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));

    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    assert_eq!(natural(&mut document, image), (40.0, 20.0));
  }

  #[test]
  fn a_failed_source_leaves_the_placeholder_showing() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );

    apply_image_events(&mut document, &sources, &[failed(SRC)]);
    assert_eq!(natural(&mut document, image), (0.0, 0.0));

    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(presented(&document, image).as_deref(), Some(PLACEHOLDER));
    assert_eq!(natural(&mut document, image), (4.0, 4.0));
  }

  #[test]
  fn a_placeholder_and_a_source_loading_in_one_batch_present_the_placeholder_first() {
    for batch in [
      [loaded(PLACEHOLDER, 4, 4), loaded(SRC, 40, 20)],
      [loaded(SRC, 40, 20), loaded(PLACEHOLDER, 4, 4)],
    ] {
      let (mut document, sources) = images();
      let image = element(&mut document);
      sources.set(&mut document, image, ImageRole::Source, Some(SRC));
      sources.set(
        &mut document,
        image,
        ImageRole::Placeholder,
        Some(PLACEHOLDER),
      );
      assert_eq!(presented(&document, image).as_deref(), Some(SRC));

      apply_image_events(&mut document, &sources, &batch);
      assert_eq!(presented(&document, image).as_deref(), Some(PLACEHOLDER));

      apply_image_events(&mut document, &sources, &[ready(SRC)]);
      assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    }
  }

  #[test]
  fn a_renamed_source_presents_the_placeholder_until_its_own_ready() {
    const SECOND: &str = "app:///second.png";
    let (mut document, sources) = images();
    let image = with_placeholder(&mut document, &sources);
    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20), ready(SRC)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));

    sources.set(&mut document, image, ImageRole::Source, Some(SECOND));
    apply_image_events(&mut document, &sources, &[loaded(SECOND, 30, 30)]);
    assert_eq!(presented(&document, image).as_deref(), Some(PLACEHOLDER));

    apply_image_events(&mut document, &sources, &[ready(SECOND)]);
    assert_eq!(presented(&document, image).as_deref(), Some(SECOND));
  }

  #[test]
  fn a_placeholder_alone_makes_an_element_replaced() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );

    assert!(document.picture(image).is_some());
    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(natural(&mut document, image), (4.0, 4.0));
  }

  #[test]
  fn swapping_the_source_drops_the_departed_bitmaps_size() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]);
    assert_eq!(natural(&mut document, image), (40.0, 20.0));

    sources.set(&mut document, image, ImageRole::Source, Some(OTHER_SRC));
    assert_eq!(
      natural(&mut document, image),
      (0.0, 0.0),
      "a pending source draws nothing, and describes nothing"
    );
    assert_eq!(presented(&document, image).as_deref(), Some(OTHER_SRC));

    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    apply_image_events(&mut document, &sources, &[loaded(PLACEHOLDER, 4, 4)]);
    assert_eq!(natural(&mut document, image), (4.0, 4.0));
  }

  #[test]
  fn naming_a_settled_source_reports_its_outcome_and_sizes_the_element() {
    let (mut document, sources) = images();
    let first = element(&mut document);
    assert_eq!(
      sources.set(&mut document, first, ImageRole::Source, Some(SRC)),
      None,
      "a pending source owes nothing yet"
    );
    apply_image_events(
      &mut document,
      &sources,
      &[loaded(SRC, 40, 20), failed(OTHER_SRC)],
    );

    let second = element(&mut document);
    assert_eq!(
      sources.set(&mut document, second, ImageRole::Source, Some(SRC)),
      Some(ImageOutcome::Loaded {
        node: second,
        width: 40,
        height: 20
      })
    );
    assert_eq!(
      natural(&mut document, second),
      (40.0, 20.0),
      "and it lays out in the commit that first draws it"
    );

    let third = element(&mut document);
    assert_eq!(
      sources.set(&mut document, third, ImageRole::Source, Some(OTHER_SRC)),
      Some(ImageOutcome::Failed { node: third })
    );
    assert_eq!(natural(&mut document, third), (0.0, 0.0));
  }

  #[test]
  fn rewriting_the_same_source_reports_nothing() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]);

    assert_eq!(
      sources.set(&mut document, image, ImageRole::Source, Some(SRC)),
      None
    );
  }

  #[test]
  fn a_report_names_only_the_elements_whose_own_source_settled() {
    let (mut document, sources) = images();
    let owner = element(&mut document);
    let borrower = element(&mut document);
    sources.set(&mut document, owner, ImageRole::Source, Some(SRC));
    sources.set(&mut document, borrower, ImageRole::Placeholder, Some(SRC));

    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]),
      vec![ImageOutcome::Loaded {
        node: owner,
        width: 40,
        height: 20
      }]
    );
    assert_eq!(
      natural(&mut document, borrower),
      (40.0, 20.0),
      "the placeholder still sizes the element drawing it"
    );

    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    assert!(
      apply_image_events(&mut document, &sources, &[failed(PLACEHOLDER)]).is_empty(),
      "a placeholder failing is nobody's event either"
    );

    let second = element(&mut document);
    assert_eq!(
      sources.set(
        &mut document,
        second,
        ImageRole::Placeholder,
        Some(PLACEHOLDER)
      ),
      None,
      "a settled placeholder is still nobody's event"
    );
  }

  #[test]
  fn a_failed_source_reports_its_elements() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));

    assert_eq!(
      apply_image_events(&mut document, &sources, &[failed(SRC)]),
      vec![ImageOutcome::Failed { node: image }]
    );
    assert!(
      apply_image_events(&mut document, &sources, &[failed(SRC)]).is_empty(),
      "and a source reported twice moved nothing, so it owes nothing"
    );
  }

  #[test]
  fn a_zero_axis_load_is_owed_as_a_failure() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 0, 4)]),
      vec![ImageOutcome::Failed { node: image }]
    );
  }

  #[test]
  fn one_url_in_both_roles_is_two_holders() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(&mut document, image, ImageRole::Placeholder, Some(SRC));
    assert_eq!(
      document.take_wanted_images().len(),
      1,
      "one URL, one request"
    );

    sources.set(&mut document, image, ImageRole::Source, None);
    assert!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]).is_empty(),
      "the placeholder owes nothing"
    );
    assert_eq!(presented(&document, image).as_deref(), Some(SRC));
    assert_eq!(natural(&mut document, image), (40.0, 20.0));
  }

  #[test]
  fn taking_the_last_source_off_an_element_unreplaces_it() {
    let (mut document, sources) = images();
    let image = element(&mut document);
    sources.set(&mut document, image, ImageRole::Source, Some(SRC));
    sources.set(
      &mut document,
      image,
      ImageRole::Placeholder,
      Some(PLACEHOLDER),
    );
    apply_image_events(
      &mut document,
      &sources,
      &[loaded(SRC, 40, 20), loaded(PLACEHOLDER, 4, 4)],
    );

    sources.set(&mut document, image, ImageRole::Source, None);
    assert!(document.picture(image).is_some());
    assert_eq!(
      natural(&mut document, image),
      (4.0, 4.0),
      "the placeholder is all that is left, and it is what is drawn"
    );

    sources.set(&mut document, image, ImageRole::Placeholder, None);
    assert!(document.picture(image).is_none());
    assert_eq!(document.picture(image), None);
    assert_eq!(sources.source(image, ImageRole::Placeholder), None);
  }

  #[test]
  fn a_freed_element_owes_nothing() {
    let (mut document, sources) = images();
    let image = child(&mut document, "image", "");
    document.set_attribute(image, "src", SRC);
    document.set_attribute(image, "placeholder", PLACEHOLDER);
    assert_eq!(
      sources.source(image, ImageRole::Source).as_deref(),
      Some(SRC)
    );
    document.drop_element(image);
    assert_eq!(sources.source(image, ImageRole::Source), None);

    assert!(
      apply_image_events(
        &mut document,
        &sources,
        &[loaded(SRC, 40, 20), loaded(PLACEHOLDER, 4, 4)]
      )
      .is_empty(),
      "a dropped element owes no events and has no size to set"
    );
  }

  #[test]
  fn freeing_one_element_leaves_a_sibling_on_the_same_source() {
    let (mut document, sources) = images();
    let leaving = child(&mut document, "image", "");
    let staying = child(&mut document, "image", "");
    for image in [leaving, staying] {
      document.set_attribute(image, "src", SRC);
    }

    document.drop_element(leaving);
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SRC, 40, 20)]),
      vec![ImageOutcome::Loaded {
        node: staying,
        width: 40,
        height: 20
      }]
    );
    assert_eq!(presented(&document, staying).as_deref(), Some(SRC));
    assert_eq!(
      document.image_status(SRC),
      ImageStatus::Bitmap {
        width: 40,
        height: 20,
      }
    );
  }
}

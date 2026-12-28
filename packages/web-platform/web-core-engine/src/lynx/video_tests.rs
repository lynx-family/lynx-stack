// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A `video`: the picture it presents, its two UI methods and its box.

use crate::link::stylo::computed_values::object_fit::T as ObjectFit;
use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, PictureId, PictureKey};

use super::super::test_support::{child, style_of, with_component_events};
use super::super::{ComponentDetail, ComponentEvent, ComponentEvents, LynxDocument, PageConfig};

const SRC: &str = "app:///clip.mp4";
const OTHER_SRC: &str = "app:///other.mp4";

struct Page {
  document: LynxDocument,
  events: ComponentEvents,
}

impl Page {
  fn new() -> Self {
    let (document, events) = with_component_events(PageConfig::default());
    Self { document, events }
  }

  fn video(&mut self) -> NodeId {
    child(&mut self.document, "video", "position: absolute")
  }

  fn picture(&self, element: NodeId) -> Option<PictureId> {
    match self.document.picture(element)? {
      PictureKey::Id(picture) => Some(*picture),
      PictureKey::Url(url) => panic!("a `video` presents no URL: {url}"),
    }
  }

  fn invoke(&mut self, element: NodeId, name: &str) -> MethodOutcome {
    self
      .document
      .invoke_element_method(element, MethodCall { name, params: "{}" })
  }
}

#[test]
fn a_src_presents_a_picture_and_a_change_of_src_another() {
  let mut page = Page::new();
  let video = page.video();
  assert_eq!(page.picture(video), None);
  page.document.set_attribute(video, "src", SRC);
  let first = page.picture(video).expect("a picture");

  page.document.set_attribute(video, "src", SRC);
  assert_eq!(page.picture(video), Some(first), "the same source");

  page.document.set_attribute(video, "src", OTHER_SRC);
  let second = page.picture(video).expect("another picture");
  assert_ne!(first, second);

  page.document.remove_attribute(video, "src");
  assert_eq!(page.picture(video), None);
}

#[test]
fn play_and_pause_answer_success() {
  let mut page = Page::new();
  let video = page.video();
  page.document.set_attribute(video, "src", SRC);
  for name in ["play", "pause", "pause"] {
    assert_eq!(
      page.invoke(video, name),
      MethodOutcome::Data("1:1".to_owned()),
      "{name}"
    );
  }
  assert!(page.events.is_empty(), "no event is fired for either");
}

#[test]
fn play_with_no_source_fails_and_fires_an_error() {
  let mut page = Page::new();
  let video = page.video();
  assert_eq!(
    page.invoke(video, "play"),
    MethodOutcome::Failed(MethodError::Operation)
  );
  let queued = page.events.take();
  assert!(
    matches!(
        queued.as_slice(),
        [ComponentEvent::Detailed {
            node,
            name: "error",
            detail: ComponentDetail::Error { code: -1, message },
        }] if *node == video && message == "missing video source"
    ),
    "{queued:?}"
  );
  assert_eq!(
    page.invoke(video, "pause"),
    MethodOutcome::Data("1:1".to_owned())
  );
  assert!(page.events.is_empty());
}

#[test]
fn the_reduced_surface_answers_nothing_else() {
  let mut page = Page::new();
  let video = page.video();
  page.document.set_attribute(video, "src", SRC);
  for name in ["stop", "seek"] {
    assert_eq!(page.invoke(video, name), MethodOutcome::NotFound, "{name}");
  }
}

#[test]
fn object_fit_selects_the_css_property() {
  let mut page = Page::new();
  let video = child(&mut page.document, "video", "width: 100px; height: 60px");
  for (value, fit) in [
    (None, ObjectFit::Contain),
    (Some("cover"), ObjectFit::Cover),
    (Some("fill"), ObjectFit::Fill),
    (Some("contain"), ObjectFit::Contain),
    (Some("none"), ObjectFit::Contain),
    (Some("Cover"), ObjectFit::Contain),
  ] {
    match value {
      Some(value) => page.document.set_attribute(video, "object-fit", value),
      None => page.document.remove_attribute(video, "object-fit"),
    }
    page.document.layout();
    assert_eq!(
      *style_of(&page.document, video).get_object_fit(),
      fit,
      "object-fit={value:?}"
    );
  }
}

#[test]
fn nothing_inside_a_video_generates_a_box() {
  let mut page = Page::new();
  let video = page.video();
  let inner = super::super::test_support::element_under(&mut page.document, video, "view", "");
  page.document.layout();
  assert_eq!(
    super::super::test_support::display(&page.document, inner),
    crate::link::stylo::values::computed::Display::None
  );
}

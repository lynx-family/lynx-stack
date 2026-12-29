// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `video` component: the box of Lynx's video element.
//!
//! The element is a replaced box presenting a picture of its own; the
//! browser's `<video>` in the box loads the source, plays it and reports what
//! it does. This component keeps the source each element has, so that a
//! change of `src` is a change of picture and `play` without one is refused
//! with iOS's error code.

use std::cell::RefCell;

use crate::link::{
  CustomElement, MethodCall, MethodError, MethodOutcome, NodeId, PictureId, PictureKey,
};
use crate::lynx::page::record::write_record_field;
use rustc_hash::FxHashMap;

use super::{ComponentDetail, ComponentEvents, LynxDocument};

pub const VIDEO_TAG: &str = "video";
const SRC_ATTRIBUTE: &str = "src";

const ERROR_EVENT: &str = "error";

const INVALID_SOURCE_CODE: i32 = -1;

const MISSING_SOURCE_MESSAGE: &str = "missing video source";

pub(super) const UA_RULES: &str = r#"video { display: flex; object-fit: contain; }
video[object-fit="cover"] { object-fit: cover; }
video[object-fit="fill"] { object-fit: fill; }
video > * { display: none; }
"#;

pub(super) fn define(document: &mut LynxDocument, events: ComponentEvents) {
  document.define(
    VIDEO_TAG,
    Box::new(Video {
      events,
      sources: RefCell::default(),
    }),
  );
}

struct Video {
  events: ComponentEvents,
  sources: RefCell<FxHashMap<NodeId, Box<str>>>,
}

impl CustomElement for Video {
  fn observed_attributes(&self) -> Vec<String> {
    vec![SRC_ATTRIBUTE.to_owned()]
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    _name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    let source = new.filter(|source| !source.is_empty());
    {
      let mut sources = self.sources.borrow_mut();
      if sources.get(&element).map(AsRef::as_ref) == source {
        return;
      }
      match source {
        Some(source) => sources.insert(element, Box::from(source)),
        None => sources.remove(&element),
      };
    }
    let picture = source.map(|_| (PictureKey::Id(PictureId::new()), None));
    document.set_picture(element, picture);
  }

  fn freed(&self, element: NodeId) {
    self.sources.borrow_mut().remove(&element);
  }

  fn invoke(
    &self,
    _document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    match call.name {
      "play" if !self.sources.borrow().contains_key(&element) => {
        self.events.queue_detailed(
          element,
          ERROR_EVENT,
          ComponentDetail::Error {
            code: INVALID_SOURCE_CODE,
            message: MISSING_SOURCE_MESSAGE.to_owned(),
          },
        );
        return MethodOutcome::Failed(MethodError::Operation);
      }
      "play" | "pause" => {}
      _ => return MethodOutcome::NotFound,
    }
    let mut record = String::new();
    write_record_field(&mut record, "1");
    MethodOutcome::Data(record)
  }
}

#[cfg(test)]
#[path = "video_tests.rs"]
mod tests;

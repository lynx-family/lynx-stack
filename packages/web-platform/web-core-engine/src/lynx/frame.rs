// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `frame` tag: a box another card renders into.
//!
//! The card is rendered outside this document, in a view of its own that the
//! page puts into the frame's box, web-core's structure in a browser. So the
//! tag has no definition, and its rules make it a size-contained box as wide
//! as its container, as web-core's `contain: strict` on a `lynx-view` does.
//! Where the height is automatic the content's height reaches the cascade as
//! the frame's intrinsic height, which the runtime writes with
//! [`set_hosted_frame_height`].

use crate::link::NodeId;

use super::LynxDocument;

pub const FRAME_TAG: &str = "frame";

const HEIGHT_ATTRIBUTE: &str = "l-frame-height";

pub(super) const UA_RULES: &str = r#"frame { width: 100%; contain: strict; }
frame[auto-height]:not([auto-height="false"]), frame[height="auto"] {
  contain-intrinsic-height: attr(l-frame-height px, 0px);
}
"#;

fn is_frame(document: &LynxDocument, node: NodeId) -> bool {
  document
    .get(node)
    .and_then(crate::link::Node::tag_name)
    .is_some_and(|tag| tag == FRAME_TAG)
}

pub fn set_hosted_frame_height(document: &mut LynxDocument, frame: NodeId, height: f32) {
  if height.is_finite() && is_frame(document, frame) {
    document.set_attribute(frame, HEIGHT_ATTRIBUTE, &height.to_string());
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::NodeId;

  use super::{FRAME_TAG, is_frame, set_hosted_frame_height};
  use crate::lynx::LynxDocument;
  use crate::lynx::test_support::{child, document};

  fn size_of(document: &LynxDocument, frame: NodeId) -> (f32, f32) {
    let size = document.rounded_layout(frame).expect("laid out").size;
    (size.width, size.height)
  }

  #[test]
  fn a_hosted_frame_is_a_box_with_no_shadow_tree() {
    let mut document = document();
    let frame = child(&mut document, FRAME_TAG, "height: 50px");
    document.layout();
    assert_eq!(document.shadow_root(frame), None);
    assert_eq!(size_of(&document, frame), (393.0, 50.0));
  }

  #[test]
  fn is_frame_names_frames_alone() {
    let mut document = document();
    let frame = child(&mut document, FRAME_TAG, "");
    let view = child(&mut document, "view", "");
    assert!(is_frame(&document, frame));
    assert!(!is_frame(&document, view));
  }

  #[test]
  fn a_hosted_frame_with_an_automatic_height_takes_the_reported_one() {
    for attribute in [("auto-height", ""), ("height", "auto")] {
      let mut document = document();
      let frame = child(&mut document, FRAME_TAG, "");
      document.set_attribute(frame, attribute.0, attribute.1);
      document.layout();
      assert_eq!(size_of(&document, frame), (393.0, 0.0));
      set_hosted_frame_height(&mut document, frame, 120.0);
      document.layout();
      assert_eq!(size_of(&document, frame), (393.0, 120.0), "{attribute:?}");
    }
    let mut document = document();
    let frame = child(&mut document, FRAME_TAG, "");
    set_hosted_frame_height(&mut document, frame, 120.0);
    document.layout();
    assert_eq!(
      size_of(&document, frame),
      (393.0, 0.0),
      "no automatic height"
    );
  }
}

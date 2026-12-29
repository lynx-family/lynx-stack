// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `role` attribute some element definitions write on their own element at
//! construction, as an element's semantics are DOM data on the web platform.
//! An author's `role` replaces that attribute, and removing it leaves the
//! element with no role: no definition observes `role`.

use crate::link::NodeId;

use super::LynxDocument;

const ROLE_ATTRIBUTE: &str = "role";

pub(super) fn write_role(document: &mut LynxDocument, element: NodeId, role: &str) {
  document.set_attribute(element, ROLE_ATTRIBUTE, role);
}

#[cfg(test)]
pub(super) fn assert_default_role(tag: &str, role: &str) {
  use super::test_support::{child, document};

  let mut document = document();
  let element = child(&mut document, tag, "");
  let read = |document: &LynxDocument| {
    document
      .get(element)
      .and_then(|node| node.attribute(ROLE_ATTRIBUTE).map(String::from))
  };
  assert_eq!(read(&document).as_deref(), Some(role), "{tag}");
  document.set_attribute(element, ROLE_ATTRIBUTE, "button");
  assert_eq!(read(&document).as_deref(), Some("button"), "{tag}");
  document.remove_attribute(element, ROLE_ATTRIBUTE);
  assert_eq!(read(&document), None, "{tag}");
}

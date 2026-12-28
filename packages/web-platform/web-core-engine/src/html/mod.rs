// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! HTML elements this crate implements over its own tree: elements whose
//! behaviour HTML defines over the DOM, the top layer and the popover
//! algorithms that the document already has, so that an embedder gets
//! HTML's element rather than writing its own.
//!
//! [`Document::new`] defines no element, so an embedder that wants HTML's
//! elements calls [`Document::define_html_elements`], and adds the UA rules
//! to its own UA sheet, which also decides where they land among its other
//! rules.
//!
//! # The UA rules
//!
//! Every rule here is HTML's selector inside `:where()`, so it has no
//! specificity: in one UA sheet with the embedder's rules, every embedder
//! rule that names a tag outranks it, as an author rule outranks a browser's
//! UA sheet. This is a cascade layer below the embedder's rules, written by
//! hand: an `@layer` in a UA sheet trips Stylo's rule tree, whose root node
//! carries an unlayered UA rule's priority, so the first layered rule under
//! it fails its ordering assertion.
//!
//! Among themselves the rules then rank by source order alone, so HTML's own
//! precedence is the order an embedder writes them in:
//!
//! 1. `:where(dialog) { display: … }`, the display the embedder's block-like containers get, for
//!    HTML's `block`;
//! 2. [`dialog::UA_RULES`];
//! 3. [`popover::UA_RULES`], whose `[popover]` box beats `dialog`'s as its higher specificity does
//!    in HTML;
//! 4. `:where(dialog:popover-open) { display: … }`, after the closed `dialog`'s `none`, as in HTML.
//!
//! The one pair whose order is then the reverse of HTML's, `dialog:modal`
//! before `[popover]`, writes the same values for every property both
//! declare, so no element can tell.

pub(crate) mod dialog;
pub(crate) mod popover;

use crate::tree::document::Document;

#[derive(Debug, PartialEq, Eq)]
pub struct InvalidState;

impl Document {
  pub fn define_html_elements(&mut self) {
    dialog::define(self);
  }
}

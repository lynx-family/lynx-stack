// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! HTML's `popover` attribute: the UA rules HTML's rendering section gives
//! it (rendering.html, "Flow content"), over the document's popover
//! algorithms ([`Document::show_popover`](crate::tree::document::Document::show_popover))
//! and top layer.
//!
//! Every rule is HTML's, in HTML's order, but for the two adaptations every
//! HTML rule in [`crate::html`] gets:
//!
//! - `display: block` has no box here, so `dialog:popover-open`'s is left out and the embedder
//!   writes it after these rules ([`crate::html`], "The UA rules").
//! - `overflow: auto` is deliberately out of this crate, which paints no scrollbars; the
//!   `[popover]` box writes `scroll`, as `dialog:modal` does.
//!
//! `:popover-open` declares `-servo-top-layer: auto`, the UA-only longhand
//! that switches on Stylo's §3.1 computed-value fixups, as Gecko's
//! `:popover-open { -moz-top-layer: auto }` does. A popover's backdrop is
//! `pointer-events: none !important`, HTML's own `!important`: nothing below
//! a popover is inert, because a showing popover is a top-layer entry that
//! does not block the document.

pub const UA_RULES: &str = r"
:where([popover]:not(:popover-open):not(dialog[open])) { display: none; }
:where([popover]) {
  position: fixed;
  inset: 0;
  width: fit-content; height: fit-content;
  margin: auto;
  border: solid;
  padding: 0.25em;
  overflow: scroll;
  color: CanvasText; background-color: Canvas;
}
:where(:popover-open) { -servo-top-layer: auto; }
:where(:popover-open)::backdrop { position: fixed; inset: 0; pointer-events: none !important; background-color: transparent; }
";

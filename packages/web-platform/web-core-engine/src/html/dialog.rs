// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! HTML's `<dialog>` element (interactive-elements.html, "The dialog
//! element") over the document's top layer (css-position-4 §3,
//! [`Document::add_to_top_layer`]).
//!
//! HTML's behaviour, reduced where this crate has no counterpart.
//! [`UA_RULES`] adapt HTML's UA sheet for the element:
//!
//! - HTML's `display: block` has no box here, so the rules leave `display` out and the embedder
//!   writes it ([`crate::html`], "The UA rules"). An author `display: contents` on a modal dialog
//!   is blockified to `flex`, the initial display of the patched stylo's grammar, where a browser
//!   computes `block`.
//! - `dialog[open="false"]` is closed too, for an embedder whose attribute writes stringify a
//!   script `false`, where HTML would read any value as open. The component reads it the same way.
//! - `dialog:modal` writes `overflow: scroll` and `top: 0; bottom: 0` for HTML's `overflow: auto`
//!   and `inset-block: 0`: `overflow: auto` is deliberately out of this crate and the patched stylo
//!   disables `inset-block`. It declares `-servo-top-layer: auto` to switch on css-position-4
//!   §3.1's computed-value fixups; membership remains this crate's truth for what the computed
//!   value does not carry: paint order, the backdrop, inertness and the initial containing block.
//! - `::backdrop` also declares `display: flex`, because the pseudo-element's style has no other
//!   source of a display this crate lowers.
//!
//! The component keeps no Rust state per element: HTML's two facts are the
//! `open` attribute and top-layer membership with the blocks-the-document
//! flag. Each method sets or removes the attribute and lets the attribute
//! callback do the state work, so there is one path for each fact. Removing
//! the attribute fires no `close` event, as HTML's attribute change steps
//! fire none. A modal dialog removed from the document leaves the top layer
//! in the unlink path, where `disconnected_callback` cannot mutate, so
//! `connected_callback` clears the stale `:modal` bit; a disconnected
//! element has no style, so the bit is invisible until then.
//!
//! `cancel` is not cancelable: this crate's event model has no
//! `preventDefault`, so `requestClose()` always closes.
//!
//! Not implemented: close requests, `closedby` and light dismiss (there is no
//! close watcher); `beforetoggle`/`toggle`, the focusing steps, `autofocus`,
//! `returnValue` and fullscreen; the `overlay` property and pending top-layer
//! removals, so leaving the top layer is immediate. `::backdrop` animations
//! do not run: the lazy pseudo-element cascade carries no animation
//! declarations.

use stylo_dom::ElementState;

use crate::tree::custom::{CustomElement, MethodCall, MethodError, MethodOutcome};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

pub const DIALOG_TAG: &str = "dialog";
const OPEN_ATTRIBUTE: &str = "open";
const CLOSE_EVENT: &str = "close";
const CANCEL_EVENT: &str = "cancel";

pub const UA_RULES: &str = r#"
:where(dialog:not([open]), dialog[open="false"]) { display: none; }
:where(dialog) {
  position: absolute;
  inset-inline-start: 0; inset-inline-end: 0;
  width: fit-content; height: fit-content;
  margin: auto;
  border: solid;
  padding: 1em;
  background-color: Canvas; color: CanvasText;
}
:where(dialog:modal) {
  -servo-top-layer: auto;
  position: fixed;
  overflow: scroll;
  top: 0; bottom: 0;
  max-width: calc(100% - 6px - 2em);
  max-height: calc(100% - 6px - 2em);
}
::backdrop { -servo-top-layer: auto; position: fixed; inset: 0; display: flex; }
:where(dialog)::backdrop { background: rgba(0, 0, 0, 0.1); }
"#;

pub(super) fn define(document: &mut Document) {
  document.define(DIALOG_TAG, Box::new(Dialog));
}

struct Dialog;

impl CustomElement for Dialog {
  fn observed_attributes(&self) -> Vec<String> {
    vec![OPEN_ATTRIBUTE.to_owned()]
  }

  fn connected_callback(&self, document: &mut Document, element: NodeId) {
    if !document.blocks_document(element) {
      set_state(document, element, ElementState::MODAL, false);
    }
  }

  fn attribute_changed_callback(
    &self,
    document: &mut Document,
    element: NodeId,
    name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    debug_assert_eq!(name, OPEN_ATTRIBUTE, "`dialog` observes `open` alone");
    if opens(new) {
      set_state(document, element, ElementState::OPEN, true);
    } else {
      set_state(document, element, ElementState::OPEN, false);
      if document.blocks_document(element) {
        document.remove_from_top_layer(element);
      }
      set_state(document, element, ElementState::MODAL, false);
    }
  }

  fn invoke(
    &self,
    document: &mut Document,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    let shown = match call.name {
      "show" => show(document, element),
      "showModal" => show_modal(document, element),
      "close" => {
        close(document, element);
        Ok(())
      }
      "requestClose" => {
        request_close(document, element);
        Ok(())
      }
      _ => return MethodOutcome::NotFound,
    };
    match shown {
      Ok(()) => MethodOutcome::Done,
      Err(InvalidState) => MethodOutcome::Failed(MethodError::InvalidState),
    }
  }
}

pub(crate) use super::InvalidState;

pub(crate) fn show(document: &mut Document, dialog: NodeId) -> Result<(), InvalidState> {
  if is_open(document, dialog) {
    return if document.blocks_document(dialog) {
      Err(InvalidState)
    } else {
      Ok(())
    };
  }
  document.set_attribute(dialog, OPEN_ATTRIBUTE, "");
  Ok(())
}

pub fn show_modal(document: &mut Document, dialog: NodeId) -> Result<(), InvalidState> {
  if is_open(document, dialog) {
    return if document.blocks_document(dialog) {
      Ok(())
    } else {
      Err(InvalidState)
    };
  }
  if !document.is_connected(dialog) || document.popover_showing(dialog) {
    return Err(InvalidState);
  }
  document.set_attribute(dialog, OPEN_ATTRIBUTE, "");
  document.add_to_top_layer(dialog, true);
  set_state(document, dialog, ElementState::MODAL, true);
  Ok(())
}

pub fn close(document: &mut Document, dialog: NodeId) {
  if !is_open(document, dialog) {
    return;
  }
  document.remove_attribute(dialog, OPEN_ATTRIBUTE);
  document.queue_element_event(dialog, CLOSE_EVENT);
}

pub(crate) fn request_close(document: &mut Document, dialog: NodeId) {
  if !is_open(document, dialog) {
    return;
  }
  document.queue_element_event(dialog, CANCEL_EVENT);
  close(document, dialog);
}

fn opens(value: Option<&str>) -> bool {
  value.is_some_and(|value| value != "false")
}

fn is_open(document: &Document, dialog: NodeId) -> bool {
  opens(
    document
      .get(dialog)
      .and_then(|node| node.attribute(OPEN_ATTRIBUTE))
      .as_deref(),
  )
}

fn set_state(document: &mut Document, element: NodeId, flags: ElementState, on: bool) {
  let current = document
    .get(element)
    .map_or(ElementState::empty(), Node::element_state);
  if current.contains(flags) == on {
    return;
  }
  if on {
    document.add_element_state(element, flags);
  } else {
    document.remove_element_state(element, flags);
  }
}

#[cfg(test)]
mod tests {
  use std::cell::RefCell;
  use std::rc::Rc;

  use super::{DIALOG_TAG, close, request_close, show_modal};
  use crate::event::QueuedEventSink;
  use crate::test_common::Doc;
  use crate::tree::document::NodeId;

  #[derive(Default)]
  struct Recorder(RefCell<Vec<(NodeId, &'static str)>>);

  impl QueuedEventSink for Recorder {
    fn queue(&self, target: NodeId, name: &'static str) {
      self.0.borrow_mut().push((target, name));
    }
  }

  impl Recorder {
    fn taken(&self) -> Vec<(NodeId, &'static str)> {
      std::mem::take(&mut *self.0.borrow_mut())
    }
  }

  fn modal_dialog(sink: Option<Rc<Recorder>>) -> (Doc, NodeId, NodeId) {
    let mut doc = Doc::new();
    doc.dom.define_html_elements();
    if let Some(sink) = sink {
      doc.dom.set_queued_event_sink(sink);
    }
    let dialog = doc.el(doc.root, DIALOG_TAG);
    let sibling = doc.el(doc.root, "div");
    show_modal(&mut doc.dom, dialog).expect("a closed, connected dialog");
    (doc, dialog, sibling)
  }

  #[test]
  fn close_queues_its_event_on_the_sink_in_order_with_the_next_one() {
    let sink = Rc::new(Recorder::default());
    let (mut doc, dialog, sibling) = modal_dialog(Some(Rc::clone(&sink)));
    assert_eq!(sink.taken(), [], "showModal() queues nothing");

    close(&mut doc.dom, dialog);
    assert_eq!(
      sink.taken(),
      [(dialog, "close")],
      "queued by close() itself"
    );
    assert!(!doc.dom.in_top_layer(dialog));

    show_modal(&mut doc.dom, dialog).expect("a closed, connected dialog");
    close(&mut doc.dom, dialog);
    sink.queue(sibling, "next");
    close(&mut doc.dom, dialog);
    assert_eq!(
      sink.taken(),
      [(dialog, "close"), (sibling, "next")],
      "a closed dialog queues nothing more"
    );
  }

  #[test]
  fn request_close_queues_cancel_then_close_on_the_sink() {
    let sink = Rc::new(Recorder::default());
    let (mut doc, dialog, sibling) = modal_dialog(Some(Rc::clone(&sink)));
    sink.queue(sibling, "before");
    request_close(&mut doc.dom, dialog);
    assert_eq!(
      sink.taken(),
      [(sibling, "before"), (dialog, "cancel"), (dialog, "close")]
    );
  }

  #[test]
  fn with_no_sink_the_events_are_dropped() {
    let (mut doc, dialog, _) = modal_dialog(None);
    request_close(&mut doc.dom, dialog);
    assert!(!doc.dom.in_top_layer(dialog));
    assert!(!doc.matches(dialog, ":open"));
  }
}

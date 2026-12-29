// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Plain-text editing: editing hosts, the focused element, the selection and
//! the composition over a host's committed paragraph.
//!
//! The browser standard is the model: HTML's `contenteditable`, its focus
//! update steps, the Selection model and the event order of UI Events. The
//! host's own text control edits the text and hands over the value and the
//! selection it holds; this module keeps them, answers for them, and reports
//! every focus change and `selectionchange` they owe for the host to dispatch.
//!
//! Editing does not decide how the host is laid out: its text is laid out in
//! whichever paragraph its element kind and `display` give it (`paragraph`).
//! The UA sheet only defaults the host's `white-space` to `pre-wrap`, so typed
//! spaces and line breaks show. A new value normalizes the host to one text
//! node; the text nodes it removes are unlinked, not freed, because whoever
//! minted them owns them.
//!
//! A host is read-only when its owner says so, as an HTML control with
//! `readonly`: it takes focus and a selection, and no composition. One with an
//! element child takes none either.
//!
//! A host keeps its selection while it is not focused, as a browser's text
//! control keeps `selectionStart`/`selectionEnd` across a blur. That retained
//! selection is not the document's selection.
//!
//! The document's one selection is one session in one element: the focused
//! editing host, or a selectable element selected without focus. This
//! simplifies the standard: a browser keeps the document's ranges after a
//! script's `blur()` and lets a selection cross elements, while here a
//! session ending ends the document's selection too, and a selection stays in
//! one paragraph. A selectable element's selection text is rebuilt on demand
//! by the flatten walk layout runs, never stored, so a selectable element
//! costs nothing while it is not selected.
//!
//! Every change of the document's selection sets one flag, the Selection
//! API's "has scheduled selectionchange event", so any number of changes
//! before the host takes it owe one `selectionchange`, as the standard queues
//! one task per set flag.
//!
//! A new value cannot be addressed in the old layout, so its selection stays
//! offsets into the value until a layout that shows the value places it. The
//! paragraph's bytes are not the value's, so every conversion goes through the
//! paragraph's source map, and a command that must measure where the layout
//! does not show the value (past a truncation cut) is refused. An empty host
//! lays out one line of its strut, as an HTML text control is never shorter
//! than one line.

mod command;
mod input_state;
pub(crate) mod offsets;
mod paragraph;
#[cfg(test)]
mod tests;

use core::ops::Range;

use rustc_hash::{FxHashMap, FxHashSet};
use stylo::values::computed::UserSelect;

pub use self::command::{Command, Direction};
pub(crate) use self::paragraph::EditableParagraph;
use crate::layout_engine::text::{Affinity, Caret, LaidOut};
use crate::tree::document::{Document, NodeId};

const CONTENTEDITABLE: &str = "contenteditable";

pub(crate) fn is_contenteditable_attribute(name: &str) -> bool {
  name == CONTENTEDITABLE
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FocusEvent {
  pub kind: FocusEventKind,
  pub target: NodeId,
  pub related_target: Option<NodeId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusEventKind {
  Blur,
  FocusOut,
  Focus,
  FocusIn,
}

impl FocusEventKind {
  #[must_use]
  pub const fn name(self) -> &'static str {
    match self {
      Self::Blur => "blur",
      Self::FocusOut => "focusout",
      Self::Focus => "focus",
      Self::FocusIn => "focusin",
    }
  }

  #[must_use]
  pub const fn bubbles(self) -> bool {
    matches!(self, Self::FocusIn | Self::FocusOut)
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ByteSelection {
  pub(crate) anchor: usize,
  pub(crate) focus: usize,
  pub(crate) affinity: Affinity,
}

impl ByteSelection {
  pub(crate) const fn collapsed(at: usize) -> Self {
    Self {
      anchor: at,
      focus: at,
      affinity: Affinity::Downstream,
    }
  }

  pub(crate) fn range(self) -> Range<usize> {
    self.anchor.min(self.focus)..self.anchor.max(self.focus)
  }

  pub(crate) fn clamped(self, value: &str) -> Self {
    Self {
      anchor: offsets::floor_char_boundary(value, self.anchor),
      focus: offsets::floor_char_boundary(value, self.focus),
      affinity: self.affinity,
    }
  }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CaretRange {
  pub(crate) anchor: Caret,
  pub(crate) focus: Caret,
}

impl CaretRange {
  fn refreshed(self, laid_out: &LaidOut<'_>) -> Self {
    Self {
      anchor: laid_out.caret(self.anchor.byte, self.anchor.affinity),
      focus: laid_out.caret(self.focus.byte, self.focus.affinity),
    }
  }
}

#[derive(Clone, Debug)]
pub(crate) struct Session {
  pub(crate) host: NodeId,
  pub(crate) focused: bool,
  pub(crate) selection: CaretRange,
  pub(crate) pending: Option<ByteSelection>,
  pub(crate) composition: Option<Range<usize>>,
}

impl Session {
  fn new(host: NodeId, selection: ByteSelection) -> Self {
    Self {
      host,
      focused: true,
      selection: CaretRange::default(),
      pending: Some(selection),
      composition: None,
    }
  }

  fn selectable(root: NodeId) -> Self {
    Self {
      host: root,
      focused: false,
      selection: CaretRange::default(),
      pending: Some(ByteSelection::collapsed(0)),
      composition: None,
    }
  }

  pub(crate) fn bytes(
    &self,
    paragraph: Option<&EditableParagraph<'_>>,
    value: &str,
  ) -> Option<ByteSelection> {
    if let Some(pending) = self.pending {
      return Some(pending);
    }
    let paragraph = paragraph.filter(|paragraph| paragraph.shows_value)?;
    paragraph.read(value, &self.selection)
  }

  pub(crate) fn selection_in(&self, paragraph: &EditableParagraph<'_>, value: &str) -> CaretRange {
    match self.pending {
      None => self.selection,
      Some(bytes) => paragraph.place_clamped(value, bytes),
    }
  }
}

#[derive(Debug, Default)]
pub(crate) struct EditingState {
  pub(crate) session: Option<Session>,
  events: Vec<FocusEvent>,
  retained: FxHashMap<NodeId, ByteSelection>,
  read_only: FxHashSet<NodeId>,
  pub(crate) selectionchange_pending: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DocumentSelection {
  pub host: NodeId,
  pub anchor: u32,
  pub focus: u32,
}

pub(crate) fn makes_host(value: Option<&str>) -> bool {
  value.is_some_and(|value| !value.eq_ignore_ascii_case("false"))
}

pub(crate) fn is_host_node(node: &crate::tree::node::Node) -> bool {
  node.is_element() && makes_host(node.attribute(CONTENTEDITABLE).as_deref())
}

pub(crate) fn has_line_if_empty(node: &crate::tree::node::Node) -> bool {
  node.has_line_if_empty() || is_host_node(node)
}

impl Document {
  #[must_use]
  pub fn is_editing_host(&self, node: NodeId) -> bool {
    self.get(node).is_some_and(is_host_node)
  }

  pub fn set_has_line_if_empty(&mut self, node: NodeId, on: bool) {
    if !self
      .get(node)
      .is_some_and(crate::tree::node::Node::is_element)
    {
      return;
    }
    if self.live_node_mut(node).set_has_line_if_empty(on) != on {
      self.invalidate_layout(node);
    }
  }

  #[must_use]
  pub fn is_editing_read_only(&self, host: NodeId) -> bool {
    self.editing.read_only.contains(&host)
  }

  pub fn set_editing_read_only(&mut self, host: NodeId, on: bool) {
    if !on {
      self.editing.read_only.remove(&host);
      return;
    }
    if !self
      .get(host)
      .is_some_and(crate::tree::node::Node::is_element)
    {
      return;
    }
    self.editing.read_only.insert(host);
    if let Some(session) = self.editing.session.as_mut()
      && session.host == host
    {
      session.composition = None;
    }
  }

  pub(crate) fn note_contenteditable_change(&mut self, node: NodeId, value: Option<&str>) {
    if makes_host(value) != self.is_editing_host(node) {
      self.invalidate_layout(node);
    }
  }

  pub(crate) fn note_freed_editing_node(&mut self, node: &crate::tree::node::Node) {
    let id = node.id();
    if !self.editing.retained.is_empty() {
      self.editing.retained.remove(&id);
    }
    if !self.editing.read_only.is_empty() {
      self.editing.read_only.remove(&id);
    }
    if self.selection_host() == Some(id) {
      self.end_session();
    }
  }

  #[must_use]
  pub fn focused(&self) -> Option<NodeId> {
    self.focused_session().map(|session| session.host)
  }

  pub(crate) fn focused_session(&self) -> Option<&Session> {
    self
      .editing
      .session
      .as_ref()
      .filter(|session| session.focused)
  }

  #[must_use]
  pub fn selection_host(&self) -> Option<NodeId> {
    self.editing.session.as_ref().map(|session| session.host)
  }

  #[must_use]
  pub(crate) fn is_user_selectable(&self, node: NodeId) -> bool {
    let mut current = self.get(node);
    while let Some(here) = current {
      if here.is_element()
        && let Some(style) = here.layout_computed_style()
        && *style.get_user_select() != UserSelect::Auto
      {
        return *style.get_user_select() != UserSelect::None;
      }
      current = here.flat_parent();
    }
    true
  }

  fn holds_selection(&self, root: NodeId) -> bool {
    self.is_shadow_including_connected(root)
      && self.is_rendered(root)
      && self.paragraph_node_of(root).is_some()
      && self.is_user_selectable(root)
  }

  pub fn begin_selection(&mut self, root: NodeId) -> bool {
    if !self.holds_selection(root) {
      return false;
    }
    if self.selection_host() == Some(root) {
      return true;
    }
    if let Some(focused) = self.focused() {
      self.unfocus(focused, None);
    }
    self.editing.session = Some(Session::selectable(root));
    self.editing.selectionchange_pending = true;
    true
  }

  pub fn clear_selection(&mut self) -> bool {
    if self
      .editing
      .session
      .as_ref()
      .is_none_or(|session| session.focused)
    {
      return false;
    }
    self.end_session();
    true
  }

  fn end_session(&mut self) {
    self.editing.session = None;
    self.editing.selectionchange_pending = true;
  }

  pub(crate) fn session_text(&self, session: &Session) -> String {
    if session.focused {
      return self.host_value(session.host);
    }
    self
      .paragraph_node_of(session.host)
      .and_then(|paragraph| self.paragraph_source_text(paragraph))
      .unwrap_or_default()
  }

  #[must_use]
  pub fn selected_text(&self, root: NodeId) -> Option<String> {
    let session = self
      .editing
      .session
      .as_ref()
      .filter(|session| session.host == root)?;
    let text = self.session_text(session);
    let range = session
      .bytes(self.session_paragraph(session).as_ref(), &text)
      .map_or(text.len()..text.len(), |bytes| bytes.clamped(&text).range());
    Some(text[range].to_owned())
  }

  pub fn focus(&mut self, node: NodeId) -> bool {
    if !self.is_editing_host(node)
      || !self.is_shadow_including_connected(node)
      || self.in_display_none(node)
    {
      return false;
    }
    let previous = self.focused();
    if previous == Some(node) {
      return true;
    }
    if let Some(previous) = previous {
      self.unfocus(previous, Some(node));
    }
    let selection = match self.editing.retained.get(&node) {
      Some(retained) => retained.clamped(&self.host_value(node)),
      None => ByteSelection::collapsed(0),
    };
    self.editing.session = Some(Session::new(node, selection));
    self.editing.selectionchange_pending = true;
    self.update_element_state(node, stylo_dom::ElementState::FOCUS, true);
    self.editing.events.extend([
      FocusEvent {
        kind: FocusEventKind::Focus,
        target: node,
        related_target: previous,
      },
      FocusEvent {
        kind: FocusEventKind::FocusIn,
        target: node,
        related_target: previous,
      },
    ]);
    true
  }

  pub fn blur(&mut self) -> bool {
    let Some(previous) = self.focused() else {
      return false;
    };
    self.unfocus(previous, None);
    true
  }

  #[must_use]
  pub fn has_focus_events(&self) -> bool {
    !self.editing.events.is_empty()
  }

  pub fn take_focus_events(&mut self) -> Vec<FocusEvent> {
    std::mem::take(&mut self.editing.events)
  }

  pub fn take_selectionchange(&mut self) -> bool {
    std::mem::take(&mut self.editing.selectionchange_pending)
  }

  #[must_use]
  pub fn selection(&self) -> Option<DocumentSelection> {
    let session = self.editing.session.as_ref()?;
    let host = session.host;
    let value = self.session_text(session);
    let bytes = session
      .bytes(self.session_paragraph(session).as_ref(), &value)
      .unwrap_or_else(|| ByteSelection::collapsed(value.len()));
    let to_units =
      |byte: usize| u32::try_from(offsets::unit_of_byte(&value, byte)).unwrap_or(u32::MAX);
    Some(DocumentSelection {
      host,
      anchor: to_units(bytes.anchor),
      focus: to_units(bytes.focus),
    })
  }

  #[must_use]
  pub fn host_selection(&self, host: NodeId) -> Option<Range<u32>> {
    let value = self.host_value(host);
    let bytes = match self
      .focused_session()
      .filter(|session| session.host == host)
    {
      Some(session) => session
        .bytes(self.editable_paragraph(host).as_ref(), &value)
        .map_or(value.len()..value.len(), ByteSelection::range),
      None => self.editing.retained.get(&host)?.clamped(&value).range(),
    };
    let to_units =
      |byte: usize| u32::try_from(offsets::unit_of_byte(&value, byte)).unwrap_or(u32::MAX);
    Some(to_units(bytes.start)..to_units(bytes.end))
  }

  fn retain_selection(&mut self) {
    let Some(session) = self.focused_session() else {
      return;
    };
    let host = session.host;
    if self.get(host).is_none() {
      return;
    }
    let value = self.host_value(host);
    let bytes = session.bytes(self.editable_paragraph(host).as_ref(), &value);
    if let Some(bytes) = bytes {
      self.editing.retained.insert(host, bytes);
    }
  }

  fn unfocus(&mut self, element: NodeId, related_target: Option<NodeId>) {
    self.retain_selection();
    self.editing.session = None;
    self.reconcile_hidden_editing_text(element);
    self.editing.selectionchange_pending = true;
    self.update_element_state(element, stylo_dom::ElementState::FOCUS, false);
    self.editing.events.extend([
      FocusEvent {
        kind: FocusEventKind::Blur,
        target: element,
        related_target,
      },
      FocusEvent {
        kind: FocusEventKind::FocusOut,
        target: element,
        related_target,
      },
    ]);
  }

  pub(crate) fn fix_up_selection(&mut self) {
    let Some(session) = self.editing.session.as_ref() else {
      return;
    };
    let host = session.host;
    if session.focused {
      if self.is_editing_host(host) && self.is_shadow_including_connected(host) {
        return;
      }
      self.drop_focus(host);
    } else if !self.holds_selection(host) {
      self.end_session();
    }
  }

  fn drop_focus(&mut self, host: NodeId) {
    self.retain_selection();
    self.editing.session = None;
    self.reconcile_hidden_editing_text(host);
    self.editing.selectionchange_pending = true;
    if self
      .get(host)
      .is_some_and(crate::tree::node::Node::is_element)
    {
      self.update_element_state(host, stylo_dom::ElementState::FOCUS, false);
    }
  }

  fn is_rendered(&self, node: NodeId) -> bool {
    self
      .get(node)
      .is_some_and(|node| node.layout_computed_style().is_some())
      && !self.in_display_none(node)
  }

  pub(crate) fn protected_editing_host_for_layout(&self) -> Option<NodeId> {
    let host = self.focused()?;
    (!self.in_display_none(host)).then_some(host)
  }

  fn editing_paragraph_slot(&self, host: NodeId) -> Option<NodeId> {
    let node = self.get(host)?;
    let view = crate::layout::StyleView::try_of(node)?;
    if crate::layout::paragraph::establishes_paragraph(view.display_mode()) {
      return self.slot(host);
    }
    let first_text = node.child_ids().iter().copied().find(|&child| {
      self
        .get(child)
        .is_some_and(crate::tree::node::Node::is_text_node)
    })?;
    let anonymous = self.arenas().anonymous().box_of(first_text)?;
    (self.arenas().anonymous_container(anonymous) == Some(host)).then_some(anonymous)
  }

  fn reconcile_hidden_editing_text(&mut self, host: NodeId) {
    let Some(paragraph) = self.editing_paragraph_slot(host) else {
      return;
    };
    let skips_self = self
      .get(paragraph)
      .and_then(|node| {
        node
          .layout_computed_style()
          .map(|style| crate::layout::skips_contents(node, style))
      })
      .unwrap_or(false);
    let state = self.layout_state_mut();
    if skips_self || state.slot_at(paragraph).is_hidden() {
      state.clear_text_artifact(paragraph);
    }
  }

  fn in_display_none(&self, node: NodeId) -> bool {
    let mut current = self.get(node);
    while let Some(node) = current {
      if node.is_element()
        && let Some(style) = node.layout_computed_style()
        && crate::layout::display_mode(node, *style.get_display())
          == crate::layout::DisplayMode::None
      {
        return true;
      }
      current = node.flat_parent();
    }
    false
  }

  fn is_shadow_including_connected(&self, node: NodeId) -> bool {
    let mut current = node;
    loop {
      let Some(node) = self.get(current) else {
        return false;
      };
      if current == crate::tree::document::DOCUMENT_NODE_ID {
        return true;
      }
      match node.parent_id().or_else(|| node.shadow_host_id()) {
        Some(parent) => current = parent,
        None => return false,
      }
    }
  }

  pub(crate) fn host_value(&self, host: NodeId) -> String {
    let Some(node) = self.get(host) else {
      return String::new();
    };
    let mut value = String::new();
    for &child in node.child_ids() {
      if let Some(text) = self.get(child).and_then(crate::tree::node::Node::text) {
        value.push_str(text);
      }
    }
    value
  }

  pub(crate) fn host_is_plain_text(&self, host: NodeId) -> bool {
    self.get(host).is_some_and(|node| {
      node.child_ids().iter().all(|&child| {
        self
          .get(child)
          .is_some_and(crate::tree::node::Node::is_text_node)
      })
    })
  }

  pub(crate) fn refresh_editing_after_layout(&mut self) {
    let Some(session) = self.editing.session.as_ref() else {
      return;
    };
    let host = session.host;
    let focused = session.focused;
    if focused && !self.is_rendered(host) {
      self.drop_focus(host);
      return;
    }
    if !focused && !self.holds_selection(host) {
      self.end_session();
      return;
    }
    let Some(session) = self.editing.session.as_ref() else {
      return;
    };
    let value = self.session_text(session);
    let (selection, pending) = match self.session_paragraph(session) {
      Some(paragraph) => match session.pending {
        Some(bytes) => {
          let placed = paragraph
            .shows_value
            .then(|| paragraph.place(&value, bytes));
          match placed.flatten() {
            Some(placed) => (placed, None),
            None => (session.selection, Some(bytes)),
          }
        }
        None => (session.selection.refreshed(&paragraph.laid_out), None),
      },
      None => (
        CaretRange::default(),
        Some(
          session
            .pending
            .unwrap_or_else(|| ByteSelection::collapsed(value.len())),
        ),
      ),
    };
    let session = self
      .editing
      .session
      .as_mut()
      .expect("the session was read above");
    session.selection = selection;
    session.pending = pending;
    if focused
      && let Some(composition) = &session.composition
      && (composition.end > value.len() || composition.start >= composition.end)
    {
      session.composition = None;
    }
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A text field: the box and its shadow tree are the engine's, the control in
//! it is the browser's (`docs/text-field.md`).
//!
//! The field's component (`web_core_engine::lynx`) keeps the value, the editing
//! host and the placeholder; the editing host is the platform node the
//! browser draws as an `<input>` or `<textarea>` (`kind.rs`).
//!
//! The control lies over the whole field, border and padding included
//! (`control_layout`), and not where the engine has the editing host: a press
//! anywhere in the field must focus it inside the browser's own handling of
//! that press, or a phone opens no keyboard. The host's border and padding
//! are the control's too, so the text is where the engine has it.
//!
//! `SetText` does not reach a control, so the text longhands go to it as
//! `SetStyle`. All are always sent, because the base rule of the view's sheet
//! states every property that inherits, and the browser's own sheet gives a
//! control a font of its own. The placeholder is the control's own, styled
//! through custom properties by the values the component's placeholder has.
//!
//! `SetText` names the one face of a run whose glyphs are laid out; a control
//! draws what is typed later, so it gets a list. It is the computed one with
//! the engine's aliases (`text.rs`) where the engine takes a face of its own:
//! before a generic family, before a family an `@font-face` rule names, and at
//! the end. The control then draws with the face the page's text has.
//!
//! The hints for autofill, the spelling checker and the keyboard follow
//! web-core: an attribute that was taken away again turns the thing off, one
//! that was never there leaves it to the browser (`hints_of`).
//!
//! The filters of a field (`type="number"`, `input-filter`) are parameters of
//! its control. The page applies them before the browser draws a refused
//! character; the component applies them to what is reported all the same.
//!
//! What the user does arrives as reports. A report is written into the editing
//! host and dispatched as the event an edit has natively, so the component
//! judges it by the rules it has. The inserted text is the difference from the
//! value last accepted, not from the last report, so several unanswered
//! reports are judged as one insertion.
//!
//! What the control shows is remembered per field. After each entry the
//! document is compared with it: a difference left by a report's own dispatch
//! is a correction, any other is a script's write, which has a new version.

use core::ops::Range;
use std::sync::Arc;

use rustc_hash::FxHashMap;
use web_core_engine::link::editing::Command;
use web_core_engine::link::event::EventDetail;
use web_core_engine::link::observe::{Operation, Operations};
use web_core_engine::link::{Node, NodeId};
use web_core_engine::lynx::{
  FieldControl, FieldSwitch, LynxDocument, SELECTION_CHANGE, control_of_field, field_control,
  field_filter, field_max_length, field_of_control, field_placeholder, field_switch,
};

use super::platform::{PlatformTree, Sent, insets};
use super::text::TextState;
use crate::ops::{FieldBasis, Layout, OpWriter, Placement};

const CONTROL: [&str; 9] = [
  "color",
  "font-size",
  "font-weight",
  "font-style",
  "font-stretch",
  "line-height",
  "letter-spacing",
  "text-align",
  "direction",
];

const PLACEHOLDER: [(&str, &str); 3] = [
  ("color", "--l-placeholder-color"),
  ("font-size", "--l-placeholder-font-size"),
  ("font-weight", "--l-placeholder-font-weight"),
];

const PLACEHOLDER_FAMILY: &str = "--l-placeholder-font-family";

#[cfg(test)]
pub(super) const CONTROL_ATTRIBUTES: [&str; 10] = [
  "type",
  "inputmode",
  "enterkeyhint",
  "placeholder",
  "disabled",
  "readonly",
  "maxlength",
  "autocomplete",
  "spellcheck",
  "virtualkeyboardpolicy",
];

type Declarations = Vec<(&'static str, String)>;

pub(super) fn is_control(document: &LynxDocument, node: NodeId) -> bool {
  field_control(document, node).is_some()
}

pub(super) fn control_layout(document: &LynxDocument, node: NodeId, own: Sent) -> Sent {
  let field = field_control(document, node).and_then(|_| field_of_control(document, node));
  let Some((size, (padding, border))) = field.and_then(|field| {
    Some((
      document.rounded_layout(field)?.size,
      insets(document, field)?,
    ))
  }) else {
    return own;
  };
  Sent {
    layout: Layout {
      x: -border.left,
      y: -border.top,
      width: size.width,
      height: size.height,
      padding,
      border,
    },
    placement: Placement::default(),
  }
}

#[derive(Clone, Debug)]
pub(crate) struct FieldEdit {
  pub(crate) version: u32,
  pub(crate) seq: u32,
  pub(crate) value: String,
  pub(crate) selection: Range<u32>,
  pub(crate) line_break: bool,
  pub(crate) composing: bool,
}

#[derive(Debug, Default)]
struct Field {
  styles: Declarations,
  attributes: Declarations,
  filters: Declarations,
  basis: FieldBasis,
  value: String,
  selection: Range<u32>,
  composed_over: Option<String>,
  answers: bool,
}

#[derive(Debug, Default)]
pub(super) struct TextFields {
  fields: FxHashMap<NodeId, Field>,
  placeholders: FxHashMap<NodeId, NodeId>,
  focused: Option<NodeId>,
  refaced: bool,
}

impl TextFields {
  pub(super) fn forget(&mut self, control: NodeId) {
    if self.fields.remove(&control).is_some() {
      self.placeholders.retain(|_, of| *of != control);
      if self.focused == Some(control) {
        self.focused = None;
      }
    }
  }

  pub(super) fn fonts_changed(&mut self) {
    self.refaced = true;
  }

  pub(super) fn take_refaced(&mut self) -> Vec<NodeId> {
    if std::mem::take(&mut self.refaced) {
      self.fields.keys().copied().collect()
    } else {
      Vec::new()
    }
  }

  pub(super) fn control_drawing(&self, node: NodeId) -> Option<NodeId> {
    if self.fields.contains_key(&node) {
      Some(node)
    } else {
      self.placeholders.get(&node).copied()
    }
  }

  pub(super) fn touched(
    &self,
    document: &LynxDocument,
    operations: Option<&Operations>,
  ) -> Vec<NodeId> {
    let mut touched: Vec<NodeId> = self.focused.into_iter().collect();
    if self.fields.is_empty() {
      return touched;
    }
    let answered = self.fields.iter().filter(|(_, field)| field.answers);
    touched.extend(answered.map(|(control, _)| *control));
    for operation in operations.into_iter().flat_map(Operations::iter) {
      let control = match operation {
        Operation::SetText { node, .. } => document.get(node).and_then(Node::parent_id),
        Operation::Insert { parent, .. } | Operation::Remove { parent, .. } => Some(parent),
        Operation::SetAttribute { node, .. } | Operation::RemoveAttribute { node, .. } => {
          control_of_field(document, node).or(Some(node))
        }
        _ => None,
      };
      touched.extend(control.filter(|control| self.fields.contains_key(control)));
    }
    touched
  }

  pub(super) fn write_style(
    &mut self,
    document: &LynxDocument,
    faces: &TextState,
    control: NodeId,
    wire: u32,
    writer: &mut OpWriter,
  ) {
    let placeholder = field_placeholder(document, control);
    if let Some(placeholder) = placeholder {
      self.placeholders.insert(placeholder, control);
    }
    let field = self.fields.entry(control).or_default();
    let mut styles = values_of(document, faces, control);
    styles.extend(placeholder.map_or_else(Vec::new, |placeholder| {
      placeholder_values(document, faces, placeholder, &field.styles)
    }));
    for (name, value) in &styles {
      if !holds(&field.styles, name, value) {
        writer.set_style(wire, name, value);
      }
    }
    field.styles = styles;
  }

  pub(super) fn write_state(
    &mut self,
    document: &LynxDocument,
    control: NodeId,
    wire: u32,
    writer: &mut OpWriter,
  ) {
    let field = self.fields.entry(control).or_default();
    let mut attributes = attributes_of(document, control);
    hints_of(document, control, &field.attributes, &mut attributes);
    for (name, value) in &attributes {
      if !holds(&field.attributes, name, value) {
        writer.set_attribute(wire, name, value);
      }
    }
    for (name, _) in &field.attributes {
      if !attributes.iter().any(|(kept, _)| kept == name) {
        writer.remove_attribute(wire, name);
      }
    }
    field.attributes = attributes;

    let filters = filters_of(document, control);
    for (name, value) in &filters {
      if !holds(&field.filters, name, value) {
        writer.set_parameter(wire, name, Some(value));
      }
    }
    for (name, _) in &field.filters {
      if !filters.iter().any(|(kept, _)| kept == name) {
        writer.set_parameter(wire, name, None);
      }
    }
    field.filters = filters;

    let value = value_of(document, control);
    let selection = selection_of(document, control, &value);
    let corrects = std::mem::take(&mut field.answers);
    if value != field.value {
      if !corrects {
        field.basis.version += 1;
        field.composed_over = None;
      }
      writer.set_field_value(wire, field.basis, &value, &selection);
    } else if selection != field.selection {
      writer.set_field_selection(wire, field.basis, &selection);
    }
    field.value = value;
    field.selection = selection;
  }

  pub(super) fn write_focus(
    &mut self,
    document: &LynxDocument,
    wire_of: impl Fn(NodeId) -> Option<u32>,
    tree: &PlatformTree,
    writer: &mut OpWriter,
  ) {
    let focused = document
      .focused()
      .filter(|control| self.fields.contains_key(control) && tree.shows(*control));
    if focused == self.focused {
      return;
    }
    if let Some(wire) = focused.and_then(&wire_of) {
      writer.set_field_focus(wire, true);
    } else if let Some(wire) = self.focused.and_then(&wire_of) {
      writer.set_field_focus(wire, false);
    }
    self.focused = focused;
  }

  pub(super) fn edit(&mut self, document: &mut LynxDocument, control: NodeId, edit: &FieldEdit) {
    let Some(field) = self.fields.get_mut(&control) else {
      return;
    };
    field.basis.seen = edit.seq;
    if edit.version != field.basis.version {
      return;
    }
    if !document.is_editing_host(control) || document.is_editing_read_only(control) {
      field.value.clone_from(&edit.value);
      field.selection = edit.selection.clone();
      field.answers = true;
      return;
    }
    let composed_over = field.composed_over.take();
    let composed = composed_over.is_some();
    let accepted = composed_over.unwrap_or_else(|| value_of(document, control));
    let inserted = inserted_text(&accepted, &edit.value, edit.selection.end);
    document.set_host_value(control, &edit.value, units(&edit.selection));
    field.value.clone_from(&edit.value);
    field.selection = edit.selection.clone();
    field.answers = true;
    let data: Arc<str> = Arc::from(inserted);
    let (name, detail) = if edit.composing {
      let end = edit.selection.end as usize;
      let length = data.encode_utf16().count();
      if document.focused() == Some(control) && length != 0 {
        document.apply_editing(&Command::SetCompositionFromExistingText {
          range: end - length..end,
        });
      }
      field.composed_over = Some(accepted);
      ("input", input("insertCompositionText", Some(data), true))
    } else if composed {
      ("compositionend", EventDetail::Composition { data })
    } else if edit.line_break {
      ("input", input("insertLineBreak", None, false))
    } else {
      ("input", input("insertText", Some(data), false))
    };
    dispatch(document, control, name, &detail, true);
    selection_changed(document, control);
  }

  pub(super) fn select(
    &mut self,
    document: &mut LynxDocument,
    control: NodeId,
    basis: FieldBasis,
    selection: Range<u32>,
  ) {
    let Some(field) = self.fields.get_mut(&control) else {
      return;
    };
    field.basis.seen = basis.seen;
    if basis.version != field.basis.version {
      return;
    }
    field.selection = selection;
    if document.focused() == Some(control) {
      document.apply_editing(&Command::SetSelection {
        range: units(&field.selection),
      });
      selection_changed(document, control);
    }
  }

  pub(super) fn focus(&mut self, document: &mut LynxDocument, control: NodeId, focused: bool) {
    let Some(field) = self.fields.get(&control) else {
      return;
    };
    if !focused {
      if self.focused == Some(control) {
        self.focused = None;
      }
      if document.focused() == Some(control) {
        document.blur();
      }
      return;
    }
    self.focused = Some(control);
    if document.focused() != Some(control) && document.focus(control) {
      document.apply_editing(&Command::SetSelection {
        range: units(&field.selection),
      });
    }
  }
}

pub(super) fn dispatch_focus_events(document: &mut LynxDocument) {
  while document.has_focus_events() {
    for event in document.take_focus_events() {
      let detail = EventDetail::Focus {
        related_target: event.related_target,
      };
      let bubbles = event.kind.bubbles();
      dispatch(document, event.target, event.kind.name(), &detail, bubbles);
    }
  }
}

fn dispatch(
  document: &mut LynxDocument,
  target: NodeId,
  name: &'static str,
  detail: &EventDetail,
  bubbles: bool,
) {
  document.dispatch_element_event(target, name, detail, bubbles, false);
}

fn selection_changed(document: &mut LynxDocument, control: NodeId) {
  dispatch(
    document,
    control,
    SELECTION_CHANGE,
    &EventDetail::None,
    false,
  );
}

fn input(input_type: &'static str, data: Option<Arc<str>>, is_composing: bool) -> EventDetail {
  EventDetail::Input {
    input_type,
    data,
    is_composing,
  }
}

fn units(range: &Range<u32>) -> Range<usize> {
  range.start as usize..range.end as usize
}

fn inserted_text<'a>(accepted: &str, value: &'a str, caret: u32) -> &'a str {
  let mut unit = 0;
  let caret = value
    .char_indices()
    .find(|(_, character)| {
      unit += character.len_utf16();
      unit > caret as usize
    })
    .map_or(value.len(), |(byte, _)| byte);
  let (before, after) = value.split_at(caret);
  let replaced = accepted.strip_suffix(after).unwrap_or(accepted);
  let common = before
    .char_indices()
    .zip(replaced.chars())
    .find(|((_, new), old)| new != old)
    .map_or(before.len().min(replaced.len()), |((byte, _), _)| byte);
  &before[common..]
}

fn value_of(document: &LynxDocument, control: NodeId) -> String {
  document
    .get(control)
    .into_iter()
    .flat_map(Node::children)
    .filter_map(Node::text)
    .collect()
}

fn selection_of(document: &LynxDocument, control: NodeId, value: &str) -> Range<u32> {
  document.host_selection(control).unwrap_or_else(|| {
    let end = u32::try_from(value.encode_utf16().count()).unwrap_or(u32::MAX);
    end..end
  })
}

fn holds(sent: &Declarations, name: &str, value: &str) -> bool {
  sent
    .iter()
    .any(|(known, held)| *known == name && held == value)
}

fn attributes_of(document: &LynxDocument, control: NodeId) -> Declarations {
  let mut attributes = Declarations::new();
  let (Some(node), Some(field)) = (document.get(control), field_of_control(document, control))
  else {
    return attributes;
  };
  for name in ["type", "inputmode", "enterkeyhint"] {
    if (name != "type" || field_control(document, control) == Some(FieldControl::Line))
      && let Some(value) = node.attribute(name)
    {
      attributes.push((name, value.into_owned()));
    }
  }
  let placeholder = field_placeholder(document, control)
    .and_then(|block| document.get(block)?.first_child()?.text());
  if let Some(text) = placeholder.filter(|text| !text.is_empty()) {
    attributes.push(("placeholder", text.to_owned()));
  }
  for (name, switch) in [
    ("disabled", FieldSwitch::Disabled),
    ("readonly", FieldSwitch::Readonly),
  ] {
    if field_switch(document, field, switch) {
      attributes.push((name, String::new()));
    }
  }
  if let Some(limit) = field_max_length(document, field) {
    attributes.push(("maxlength", limit.to_string()));
  }
  attributes
}

fn filters_of(document: &LynxDocument, control: NodeId) -> Declarations {
  let mut filters = Declarations::new();
  let Some(field) = field_of_control(document, control) else {
    return filters;
  };
  let filter = field_filter(document, field);
  if filter.number {
    filters.push(("number", String::new()));
  }
  if let Some(pattern) = filter.pattern {
    filters.push(("input-filter", pattern));
  }
  filters
}

fn hints_of(
  document: &LynxDocument,
  control: NodeId,
  sent: &Declarations,
  attributes: &mut Declarations,
) {
  let line = field_control(document, control) == Some(FieldControl::Line);
  let Some(field) = field_of_control(document, control).and_then(|field| document.get(field))
  else {
    return;
  };
  if line && let Some(value) = field.attribute("autocomplete") {
    attributes.push(("autocomplete", value.into_owned()));
  }
  let checks: &[&str] = if line {
    &["spell-check", "ios-spell-check"]
  } else {
    &["ios-spell-check"]
  };
  let keyboard: &[&str] = if line {
    &[]
  } else {
    &["show-soft-input-onfocus"]
  };
  for (name, sources, present, removed) in [
    ("spellcheck", checks, "true", "false"),
    ("virtualkeyboardpolicy", keyboard, "auto", "manual"),
  ] {
    if sources
      .iter()
      .any(|source| field.attribute(source).is_some())
    {
      attributes.push((name, present.to_owned()));
    } else if sent.iter().any(|(known, _)| *known == name) {
      attributes.push((name, removed.to_owned()));
    }
  }
}

fn values_of(document: &LynxDocument, faces: &TextState, control: NodeId) -> Declarations {
  let mut values: Declarations = CONTROL
    .into_iter()
    .map(|name| {
      let value = document
        .computed_style_text(control, name, true)
        .unwrap_or_default();
      (name, value)
    })
    .collect();
  values.push(("font-family", families_of(document, faces, control)));
  values
}

fn placeholder_values(
  document: &LynxDocument,
  faces: &TextState,
  block: NodeId,
  sent: &Declarations,
) -> Declarations {
  let drawn = |node: &NodeId| {
    document
      .get(*node)
      .is_some_and(|node| node.computed_style().is_some())
  };
  let around = document.get(block).and_then(Node::parent_id);
  let source = if drawn(&block) {
    Some(block)
  } else if sent.iter().any(|(name, _)| *name == PLACEHOLDER_FAMILY) {
    return sent
      .iter()
      .filter(|(name, _)| name.starts_with("--"))
      .cloned()
      .collect();
  } else {
    around.filter(drawn)
  };
  let Some(source) = source else {
    return Vec::new();
  };
  let mut values: Declarations = PLACEHOLDER
    .into_iter()
    .filter_map(|(name, sent)| {
      let value = document.computed_style_text(source, name, true)?;
      Some((sent, value))
    })
    .collect();
  values.push((PLACEHOLDER_FAMILY, families_of(document, faces, source)));
  values
}

fn families_of(document: &LynxDocument, faces: &TextState, node: NodeId) -> String {
  document
    .get(node)
    .and_then(Node::computed_style)
    .map_or_else(String::new, |style| faces.families_of(&style))
}

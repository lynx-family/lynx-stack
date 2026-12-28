// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The control of a text field, which the browser draws: the fixed size a
//! browser gives a control without one, and what the runtime reads of a field
//! to make its own control of it.

use std::borrow::Cow;

use crate::link::NodeId;

use super::{
  DISABLED, Kind, LynxDocument, READONLY, editor, field_of_editor, filter_pattern, flag, kind_of,
  max_length, placeholder_block, takes_numbers,
};

pub(super) const FIXED_SHADOW_RULES: &str = r"
.editor { position: absolute; top: 0; right: 0; bottom: 0; left: 0; padding: inherit; }
#size {
  min-width: 0; min-height: 0; overflow: clip; visibility: hidden;
  white-space: pre;
}
#input ~ #size { line-height: normal; }
";

const fn size_text(kind: Kind) -> &'static str {
  match kind {
    Kind::Input => "xxxxxxxxxxxxxxxxxxxx",
    Kind::Textarea => "xxxxxxxxxxxxxxxxxxxx\nx",
  }
}

pub(super) fn append_size(document: &mut LynxDocument, shadow: NodeId, kind: Kind) {
  let size = document.create_element("div");
  document.set_id_attribute(size, Some("size"));
  let text = document.create_text_node(size_text(kind));
  document.append_child(size, text);
  document.append_child(shadow, size);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldControl {
  Line,
  Area,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldSwitch {
  Disabled,
  Readonly,
}

impl FieldSwitch {
  const fn attribute(self) -> &'static str {
    match self {
      Self::Disabled => DISABLED,
      Self::Readonly => READONLY,
    }
  }
}

#[must_use]
pub fn field_control(document: &LynxDocument, node: NodeId) -> Option<FieldControl> {
  let field = document.shadow_host(document.get(node)?.parent_id()?)?;
  let kind = kind_of(document, field)?;
  (editor(document, field) == Some(node)).then_some(match kind {
    Kind::Input => FieldControl::Line,
    Kind::Textarea => FieldControl::Area,
  })
}

#[must_use]
pub fn field_placeholder(document: &LynxDocument, control: NodeId) -> Option<NodeId> {
  let field = document.shadow_host(document.get(control)?.parent_id()?)?;
  kind_of(document, field)?;
  placeholder_block(document, field)
}

#[must_use]
pub fn control_of_field(document: &LynxDocument, field: NodeId) -> Option<NodeId> {
  kind_of(document, field)?;
  editor(document, field)
}

#[must_use]
pub fn field_of_control(document: &LynxDocument, control: NodeId) -> Option<NodeId> {
  field_of_editor(document, control)
}

#[must_use]
pub fn field_max_length(document: &LynxDocument, field: NodeId) -> Option<usize> {
  max_length(document, field)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FieldFilter {
  pub number: bool,
  pub pattern: Option<String>,
}

#[must_use]
pub fn field_filter(document: &LynxDocument, field: NodeId) -> FieldFilter {
  let (Some(kind), Some(editor)) = (kind_of(document, field), editor(document, field)) else {
    return FieldFilter::default();
  };
  FieldFilter {
    number: takes_numbers(document, kind, field),
    pattern: filter_pattern(document, editor).map(Cow::into_owned),
  }
}

#[must_use]
pub fn field_switch(document: &LynxDocument, field: NodeId, switch: FieldSwitch) -> bool {
  flag(document, field, switch.attribute())
}

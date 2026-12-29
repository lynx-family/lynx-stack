// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `x-input` and `x-textarea`, web-core's element names, as Lynx elements over
//! `crate::link::editing`.
//!
//! The Lynx tags `input` and `textarea` are these fields, as web-core's tag
//! map maps them and as native Lynx registers its fields. HTML's own form
//! controls are not built.
//!
//! It is a Lynx-only component with no W3C equivalent, so web-core's structure
//! and behaviour are followed, except for `maxlines`, which web-core does not
//! read and native Lynx enforces.
//!
//! `x-input`'s editor is a block with a standard inline formatting context,
//! as a browser's `<input>`; no Lynx text semantics reach it. `x-textarea`'s
//! editor is a Lynx `<text>`, so its Lynx paragraph lays out the lines, which
//! is what `maxlines` counts against. The placeholder is the host's
//! `::placeholder` pseudo-element, so an author's `::placeholder` rule
//! reaches it; css-pseudo-4 restricts what may be declared on it, which is
//! why its layout is in the UA sheet, where the restriction does not apply.
//!
//! The host is the field's box. web-core's host is `display: contents` and its
//! inner `<input>` inherits the box properties through `::part()` rules; here
//! the host keeps them, which draws the same field without copying them into
//! the shadow tree. An author's `min-height`/`max-height` on the host
//! therefore outranks the attributes of those names, where in web-core only
//! the attribute reaches the inner box.
//!
//! An empty editor keeps one line, also while `disabled`.
//!
//! The size of a field without one is a browser's, from a hidden text of 20
//! characters: one line in an input, of `normal` height as in web-core, and
//! two in a textarea.
//!
//! The document engine runs an edit and the component cannot cancel it, so the
//! filters, `maxlength` and `maxlines` correct the value afterwards, as
//! web-core corrects its `<input>`'s in its `input` listener. Only what the
//! edit inserted is taken back, so a value already over a limit is not cut by
//! a deletion, and a method's write is not cut either; the `value` attribute
//! is cut at a `maxlength` attribute, as in web-core. `maxlines` keeps the
//! value visible and editable: it is not `text-maxline` truncation.
//!
//! An `x-input`'s value holds no line break, as a browser's `<input>`'s.
//!
//! The editor's events are dispatched non-composed, so only this component
//! hears them, and it re-fires them at the host in web-core's shape under
//! the Lynx names. The last reported value and selection are kept for the
//! focused editor alone: one field is edited at a time.
//!
//! A field that is not focused keeps its selection, as a browser's `<input>`
//! keeps `selectionStart`/`selectionEnd`, and the selection methods change it.

pub(super) mod control;

use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};
use std::ops::Range;
use std::rc::Rc;

use crate::link::editing::Command;
use crate::link::event::{ElementEvent, EventDetail, EventPhase};
use crate::link::{CustomElement, MethodCall, MethodError, MethodOutcome, NodeId, ShadowSheet};
use crate::lynx::page::record::write_record_field;
pub(super) use crate::lynx::page::tag::{INPUT_TAGS, TEXTAREA_TAGS};
use serde_json::Value;

use super::text::TEXT_TAG;
use super::{ComponentDetail, ComponentEvents, InvalidParams, LynxDocument, SELECTION_CHANGE};

pub(super) const UA_RULES: &str = r"
x-input, x-input-ng, x-textarea, x-textarea-ng {
  display: flex; font-size: 14px;
  --placeholder-color: attr(placeholder-color type(<color>), grey);
  --placeholder-font-size: attr(placeholder-font-size type(<length>));
  --placeholder-font-weight: attr(placeholder-font-weight type(*), normal);
  --placeholder-font-family: attr(placeholder-font-family type(*));
}
x-input, x-input-ng { flex-direction: row; align-items: center; }
x-textarea, x-textarea-ng { flex-direction: column; align-items: stretch; }
x-input::placeholder, x-input-ng::placeholder, x-textarea::placeholder, x-textarea-ng::placeholder {
  display: block; min-width: 0; flex: 1 1 auto; overflow: clip;
}
x-input::placeholder, x-input-ng::placeholder { white-space: pre; }
x-textarea::placeholder, x-textarea-ng::placeholder { white-space: pre-wrap; }
x-textarea[min-height], x-textarea-ng[min-height] {
  min-height: attr(min-height type(<length>), 0px);
}
x-textarea[max-height], x-textarea-ng[max-height] {
  max-height: attr(max-height type(<length>), none);
}
";

const VALUE: &str = "value";
const PLACEHOLDER: &str = "placeholder";
const TYPE: &str = "type";
const MAXLENGTH: &str = "maxlength";
const CONFIRM_TYPE: &str = "confirm-type";
const DISABLED: &str = "disabled";
const READONLY: &str = "readonly";
const INPUT_FILTER: &str = "input-filter";
const SEND_COMPOSING_INPUT: &str = "send-composing-input";
const CONFIRM_ENTER: &str = "confirm-enter";
const MAXLINES: &str = "maxlines";
const PATTERN: &str = "pattern";

const DEFAULT_MAXLENGTH: usize = 140;

const PLACEHOLDER_ID: &str = "placeholder";

const SHADOW_RULES: &str = r"
.editor {
  min-width: 0; overflow: clip;
}
#placeholder {
  display: none; position: absolute; top: 0; right: 0; bottom: 0; left: 0;
  padding: inherit; flex-direction: row; pointer-events: none; overflow: clip;
  color: var(--placeholder-color);
  font-size: var(--placeholder-font-size);
  font-weight: var(--placeholder-font-weight);
  font-family: var(--placeholder-font-family);
}
.editor:empty ~ #placeholder { display: flex; }
";

const INPUT_SHADOW_RULES: &str = r#"
.editor { display: block; flex: 1 1 0%; white-space: pre; }
.editor[type="password"] { -webkit-text-security: disc; }
#placeholder { align-items: center; }
"#;

const TEXTAREA_SHADOW_RULES: &str = r"
.editor { flex: 1 1 auto; white-space: pre-wrap; color: inherit; }
#placeholder { align-items: flex-start; }
";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
  Input,
  Textarea,
}

impl Kind {
  const fn editor_id(self) -> &'static str {
    match self {
      Self::Input => "input",
      Self::Textarea => "textarea",
    }
  }

  const fn editor_tag(self) -> &'static str {
    match self {
      Self::Input => "div",
      Self::Textarea => TEXT_TAG,
    }
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Reported {
  editor: NodeId,
  value: String,
  selection: Range<u32>,
}

#[derive(Default)]
struct Shared {
  events: ComponentEvents,
  reported: RefCell<Option<Reported>>,
}

pub(super) fn define(document: &mut LynxDocument, events: ComponentEvents) {
  let shared = Rc::new(Shared {
    events,
    reported: RefCell::new(None),
  });
  for (tags, kind) in [(INPUT_TAGS, Kind::Input), (TEXTAREA_TAGS, Kind::Textarea)] {
    let field: Rc<dyn CustomElement> = Rc::new(TextField {
      kind,
      shared: Rc::clone(&shared),
      shadow_sheet: OnceCell::new(),
    });
    for tag in tags {
      document.define_shared(tag, Rc::clone(&field));
    }
  }
}

struct TextField {
  kind: Kind,
  shared: Rc<Shared>,
  shadow_sheet: OnceCell<ShadowSheet>,
}

fn kind_of(document: &LynxDocument, node: NodeId) -> Option<Kind> {
  let tag = document.get(node)?.tag_name()?;
  if INPUT_TAGS.contains(&tag) {
    Some(Kind::Input)
  } else if TEXTAREA_TAGS.contains(&tag) {
    Some(Kind::Textarea)
  } else {
    None
  }
}

fn editor(document: &LynxDocument, field: NodeId) -> Option<NodeId> {
  let root = document.shadow_root(field)?;
  document
    .get(root)?
    .children()
    .find(|child| child.is_element())
    .map(crate::link::Node::id)
}

fn placeholder_block(document: &LynxDocument, field: NodeId) -> Option<NodeId> {
  let root = document.shadow_root(field)?;
  let placeholder = document
    .get(root)?
    .children()
    .filter(|child| child.is_element())
    .nth(1)?;
  placeholder.first_child().map(crate::link::Node::id)
}

pub(crate) fn field_of_editor(document: &LynxDocument, host: NodeId) -> Option<NodeId> {
  let mut current = document.get(host)?.parent_id();
  while let Some(id) = current {
    if kind_of(document, id).is_some() {
      return (editor(document, id) == Some(host)).then_some(id);
    }
    current = document.get(id)?.parent_id();
  }
  None
}

fn attribute<'a>(document: &'a LynxDocument, element: NodeId, name: &str) -> Option<Cow<'a, str>> {
  document.get(element).and_then(|node| node.attribute(name))
}

fn flag(document: &LynxDocument, element: NodeId, name: &str) -> bool {
  attribute(document, element, name).is_some_and(|value| value != "false")
}

fn parse_float(text: &str) -> Option<f64> {
  let text = text.trim_start();
  let bytes = text.as_bytes();
  let mut end = 0;
  let mut longest = None;
  if matches!(bytes.first(), Some(b'+' | b'-')) {
    end = 1;
  }
  let mut seen_dot = false;
  let mut seen_digit = false;
  while let Some(&byte) = bytes.get(end) {
    match byte {
      b'0'..=b'9' => seen_digit = true,
      b'.' if !seen_dot => seen_dot = true,
      _ => break,
    }
    end += 1;
    if seen_digit {
      longest = Some(end);
    }
  }
  longest.and_then(|end| text[..end].parse().ok())
}

fn units(text: &str) -> usize {
  text.chars().map(char::len_utf16).sum()
}

fn byte_of_unit(text: &str, unit: usize) -> usize {
  let mut seen = 0;
  for (byte, character) in text.char_indices() {
    let next = seen + character.len_utf16();
    if next > unit {
      return byte;
    }
    seen = next;
  }
  text.len()
}

fn shift_unit(text: &str, removed: &[Range<usize>], unit: usize) -> usize {
  let unit_byte = byte_of_unit(text, unit);
  let mut after = unit;
  for range in removed {
    let before = range.start.min(unit_byte)..range.end.min(unit_byte);
    after -= units(&text[before]);
  }
  after
}

fn remove_ranges(text: &str, removed: &[Range<usize>], caret: usize) -> (String, usize) {
  let mut kept = String::with_capacity(text.len());
  let mut at = 0;
  for range in removed {
    kept.push_str(&text[at..range.start]);
    at = range.end;
  }
  kept.push_str(&text[at..]);
  (kept, shift_unit(text, removed, caret))
}

fn line_breaks(value: &str) -> Vec<Range<usize>> {
  value
    .char_indices()
    .filter(|&(_, character)| matches!(character, '\n' | '\r'))
    .map(|(byte, character)| byte..byte + character.len_utf8())
    .collect()
}

fn number_rejects(value: &str) -> Vec<Range<usize>> {
  let last_dot = value.rfind('.');
  value
    .char_indices()
    .filter(|&(byte, character)| {
      !(character.is_ascii_digit() || (character == '.' && Some(byte) == last_dot))
    })
    .map(|(byte, character)| byte..byte + character.len_utf8())
    .collect()
}

fn compile_filter(pattern: &str) -> Option<regex_lite::Regex> {
  let mut translated = String::with_capacity(pattern.len());
  let mut chars = pattern.char_indices().peekable();
  while let Some((at, character)) = chars.next() {
    if character == '\\' {
      let rest = &pattern[at + 1..];
      if let Some(hex) = rest.strip_prefix('u').and_then(|rest| rest.get(..4))
        && hex.chars().all(|digit| digit.is_ascii_hexdigit())
      {
        translated.push_str("\\x{");
        translated.push_str(hex);
        translated.push('}');
        for _ in 0..5 {
          chars.next();
        }
        continue;
      }
      translated.push('\\');
      if let Some((_, escaped)) = chars.next() {
        translated.push(escaped);
      }
      continue;
    }
    translated.push(character);
  }
  regex_lite::Regex::new(&translated).ok()
}

fn filter_rejects(pattern: &str, value: &str) -> Vec<Range<usize>> {
  compile_filter(pattern).map_or_else(Vec::new, |regex| {
    regex
      .find_iter(value)
      .filter(|found| !found.is_empty())
      .map(|found| found.range())
      .collect()
  })
}

fn takes_numbers(document: &LynxDocument, kind: Kind, field: NodeId) -> bool {
  kind == Kind::Input && attribute(document, field, TYPE).as_deref() == Some("number")
}

fn filter_pattern(document: &LynxDocument, editor: NodeId) -> Option<Cow<'_, str>> {
  attribute(document, editor, PATTERN).filter(|pattern| !pattern.is_empty())
}

fn max_length(document: &LynxDocument, field: NodeId) -> Option<usize> {
  let Some(text) = attribute(document, field, MAXLENGTH) else {
    return Some(DEFAULT_MAXLENGTH);
  };
  let limit = parse_float(&text)?;
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a non-negative length, truncated as `substring` truncates its argument"
  )]
  (limit >= 0.0).then_some(limit as usize)
}

fn max_lines(document: &LynxDocument, field: NodeId) -> Option<usize> {
  let limit = parse_float(&attribute(document, field, MAXLINES)?)?;
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a positive line count, truncated as native's integer attribute reads it"
  )]
  (limit >= 1.0).then_some(limit as usize)
}

struct Correction {
  value: String,
  caret: usize,
  inserted_from: usize,
}

impl Correction {
  fn remove(&mut self, removed: &[Range<usize>]) {
    if removed.is_empty() {
      return;
    }
    self.inserted_from = shift_unit(&self.value, removed, self.inserted_from);
    (self.value, self.caret) = remove_ranges(&self.value, removed, self.caret);
  }

  fn keeping(&self, kept: usize) -> (String, usize) {
    let start = byte_of_unit(&self.value, self.inserted_from + kept);
    let end = byte_of_unit(&self.value, self.caret);
    let value = format!("{}{}", &self.value[..start], &self.value[end..]);
    (value, self.inserted_from + kept)
  }
}

impl TextField {
  fn build(&self, document: &mut LynxDocument, element: NodeId) {
    let shadow = document.attach_shadow(element);
    let sheet = self.shadow_sheet.get_or_init(|| {
      let kind_rules = match self.kind {
        Kind::Input => INPUT_SHADOW_RULES,
        Kind::Textarea => TEXTAREA_SHADOW_RULES,
      };
      document.parse_engine_shadow_stylesheet(&format!(
        "{SHADOW_RULES}{kind_rules}{}",
        control::FIXED_SHADOW_RULES
      ))
    });
    document.add_shadow_sheet(shadow, sheet);
    let editor = document.create_element(self.kind.editor_tag());
    let id = self.kind.editor_id();
    document.set_id_attribute(editor, Some(id));
    document.set_attribute(editor, "part", id);
    document.set_classes(editor, "editor");
    document.set_attribute(editor, "contenteditable", "plaintext-only");
    document.set_has_line_if_empty(editor, true);
    document.set_attribute(editor, "enterkeyhint", "send");
    document.set_attribute(editor, "inputmode", "text");
    document.set_attribute(editor, TYPE, "text");
    document.append_child(shadow, editor);
    let placeholder = document.create_element("div");
    document.set_id_attribute(placeholder, Some(PLACEHOLDER_ID));
    document.set_attribute(placeholder, "part", PLACEHOLDER_ID);
    let block = document.create_element("div");
    document.set_attribute(block, "pseudo", crate::link::PLACEHOLDER_PSEUDO_ID);
    document.append_child(placeholder, block);
    document.append_child(shadow, placeholder);
    control::append_size(document, shadow, self.kind);
  }

  fn value(document: &LynxDocument, editor: NodeId) -> String {
    let mut value = String::new();
    if let Some(node) = document.get(editor) {
      for child in node.children() {
        if let Some(text) = child.text().filter(|_| child.is_text_node()) {
          value.push_str(text);
        }
      }
    }
    value
  }

  fn snapshot(document: &LynxDocument, editor: NodeId) -> (String, Range<u32>, bool) {
    if document.focused() == Some(editor) {
      let state = document.text_input_state();
      let composing = state.composition.is_some();
      return (state.value, state.selection, composing);
    }
    let value = Self::value(document, editor);
    let selection = document.host_selection(editor).unwrap_or_else(|| {
      let end = u32::try_from(units(&value)).unwrap_or(u32::MAX);
      end..end
    });
    (value, selection, false)
  }

  fn write_value(&self, document: &mut LynxDocument, editor: NodeId, value: &str, caret: usize) {
    document.set_host_value(editor, value, caret..caret);
    if document.focused() == Some(editor) {
      let (value, selection, _) = Self::snapshot(document, editor);
      *self.shared.reported.borrow_mut() = Some(Reported {
        editor,
        value,
        selection,
      });
    }
  }

  fn without_line_breaks(&self, value: String) -> String {
    match self.kind {
      Kind::Input => remove_ranges(&value, &line_breaks(&value), 0).0,
      Kind::Textarea => value,
    }
  }

  fn apply_value_attribute(&self, document: &mut LynxDocument, element: NodeId) {
    let Some(editor) = editor(document, element) else {
      return;
    };
    let mut value = attribute(document, element, VALUE)
      .map(Cow::into_owned)
      .unwrap_or_default();
    if let Some(limit) = attribute(document, element, MAXLENGTH).and_then(|text| parse_float(&text))
    {
      #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "`substring` truncates its argument and clamps it at 0"
      )]
      let limit = limit.max(0.0) as usize;
      value.truncate(byte_of_unit(&value, limit));
    }
    let value = self.without_line_breaks(value);
    if Self::value(document, editor) != value {
      let end = units(&value);
      self.write_value(document, editor, &value, end);
    }
  }

  fn sanitize(&self, document: &mut LynxDocument, field: NodeId, editor: NodeId, inserted: usize) {
    let (original, selection, _) = Self::snapshot(document, editor);
    let caret = selection.end as usize;
    let mut fix = Correction {
      inserted_from: caret.saturating_sub(inserted),
      value: original.clone(),
      caret,
    };
    if self.kind == Kind::Input {
      fix.remove(&line_breaks(&fix.value));
    }
    if let Some(limit) = max_length(document, field) {
      let length = units(&fix.value);
      if length > limit {
        let take = (length - limit).min(fix.caret - fix.inserted_from);
        let end = byte_of_unit(&fix.value, fix.caret);
        let start = byte_of_unit(&fix.value, fix.caret - take);
        fix.remove(std::slice::from_ref(&(start..end)));
      }
    }
    if takes_numbers(document, self.kind, field) {
      fix.remove(&number_rejects(&fix.value));
    }
    if let Some(pattern) = filter_pattern(document, editor) {
      let rejects = filter_rejects(&pattern, &fix.value);
      fix.remove(&rejects);
    }
    if fix.value != original {
      document.set_host_value(editor, &fix.value, fix.caret..fix.caret);
    }
    if self.kind == Kind::Textarea
      && let Some(limit) = max_lines(document, field)
    {
      Self::fit_lines(document, editor, &fix, limit);
    }
  }

  fn fit_lines(document: &mut LynxDocument, editor: NodeId, fix: &Correction, limit: usize) {
    let inserted =
      &fix.value[byte_of_unit(&fix.value, fix.inserted_from)..byte_of_unit(&fix.value, fix.caret)];
    if inserted.is_empty() {
      return;
    }
    document.layout();
    if document
      .paragraph_line_count(editor)
      .is_none_or(|count| count <= limit)
    {
      return;
    }
    let fits = |document: &mut LynxDocument, kept: usize| {
      let (value, caret) = fix.keeping(kept);
      document.set_host_value(editor, &value, caret..caret);
      document.layout();
      document
        .paragraph_line_count(editor)
        .is_some_and(|count| count <= limit)
    };
    let mut kept = 0;
    let prefixes: Vec<(usize, bool)> = std::iter::once((0, false))
      .chain(inserted.chars().map(|character| {
        kept += character.len_utf16();
        (kept, character.is_whitespace())
      }))
      .collect();
    let last = prefixes.len() - 2;
    let search = |document: &mut LynxDocument, mut low: usize| {
      let mut high = last;
      while low < high {
        let middle = (low + high).div_ceil(2);
        if fits(document, prefixes[middle].0) {
          low = middle;
        } else {
          high = middle - 1;
        }
      }
      low
    };
    let mut best = search(document, 0);
    while let Some(next) = (best + 1..=last).find(|&at| prefixes[at].1)
      && fits(document, prefixes[next].0)
    {
      best = search(document, next);
    }
    let (value, caret) = fix.keeping(prefixes[best].0);
    document.set_host_value(editor, &value, caret..caret);
  }

  fn report_input(&self, document: &LynxDocument, field: NodeId, editor: NodeId, composing: bool) {
    let (value, selection, _) = Self::snapshot(document, editor);
    let mut reported = self.shared.reported.borrow_mut();
    if reported
      .as_ref()
      .is_some_and(|last| last.editor == editor && last.value == value)
    {
      if let Some(last) = reported.as_mut() {
        last.selection = selection;
      }
      return;
    }
    *reported = Some(Reported {
      editor,
      value: value.clone(),
      selection: selection.clone(),
    });
    self.shared.events.queue_detailed(
      field,
      "input",
      ComponentDetail::Input {
        value,
        selection,
        is_composing: composing,
      },
    );
  }

  fn queue_value(
    &self,
    document: &LynxDocument,
    field: NodeId,
    editor: NodeId,
    name: &'static str,
  ) {
    let (value, ..) = Self::snapshot(document, editor);
    self
      .shared
      .events
      .queue_detailed(field, name, ComponentDetail::Value { value });
  }

  fn report_selection(&self, document: &LynxDocument, field: NodeId, editor: NodeId) {
    let (value, selection, _) = Self::snapshot(document, editor);
    let mut reported = self.shared.reported.borrow_mut();
    let Some(last) = reported.as_mut().filter(|last| last.editor == editor) else {
      return;
    };
    let moved = last.value == value && last.selection != selection;
    last.selection = selection.clone();
    if moved && !selection.is_empty() {
      self.shared.events.queue_detailed(
        field,
        "selection",
        ComponentDetail::Selection { selection },
      );
    }
  }

  fn on_input(
    &self,
    document: &mut LynxDocument,
    field: NodeId,
    editor: NodeId,
    detail: &EventDetail,
  ) {
    let EventDetail::Input {
      input_type,
      data,
      is_composing,
    } = detail
    else {
      return;
    };
    let line_break = *input_type == "insertLineBreak";
    if !is_composing {
      let inserted = if line_break {
        1
      } else {
        data.as_deref().map_or(0, units)
      };
      self.sanitize(document, field, editor, inserted);
    }
    if line_break && self.kind == Kind::Input {
      self.queue_value(document, field, editor, "confirm");
      return;
    }
    if *is_composing && !flag(document, field, SEND_COMPOSING_INPUT) {
      return;
    }
    self.report_input(document, field, editor, *is_composing);
    if line_break && flag(document, field, CONFIRM_ENTER) {
      self.queue_value(document, field, editor, "confirm");
    }
  }

  fn update_editable(document: &mut LynxDocument, element: NodeId) {
    let Some(editor) = editor(document, element) else {
      return;
    };
    document.set_editing_read_only(editor, flag(document, element, READONLY));
    let editable = !flag(document, element, DISABLED);
    let value = if editable { "plaintext-only" } else { "false" };
    if attribute(document, editor, "contenteditable").as_deref() != Some(value) {
      document.set_attribute(editor, "contenteditable", value);
    }
  }

  fn focus(document: &mut LynxDocument, editor: NodeId) -> MethodOutcome {
    if document.focused() == Some(editor) {
      return MethodOutcome::Done;
    }
    let restores = document.host_selection(editor).is_some();
    if !document.focus(editor) {
      return MethodOutcome::Failed(MethodError::Operation);
    }
    if !restores {
      let end = units(&Self::value(document, editor));
      document.apply_editing(&Command::SetSelection { range: end..end });
    }
    document.dispatch_focus_events();
    MethodOutcome::Done
  }

  fn on_focus(&self, document: &LynxDocument, field: NodeId, editor: NodeId) {
    let (value, selection, _) = Self::snapshot(document, editor);
    *self.shared.reported.borrow_mut() = Some(Reported {
      editor,
      value: value.clone(),
      selection,
    });
    self
      .shared
      .events
      .queue_detailed(field, "focus", ComponentDetail::Value { value });
  }

  fn select_range(
    &self,
    document: &mut LynxDocument,
    field: NodeId,
    editor: NodeId,
    range: Range<usize>,
  ) {
    if document.focused() != Some(editor) {
      let value = Self::value(document, editor);
      document.set_host_value(editor, &value, range);
      return;
    }
    document.apply_editing(&Command::SetSelection { range });
    self.report_selection(document, field, editor);
  }
}

fn params_object(params: &str) -> Result<serde_json::Map<String, Value>, InvalidParams> {
  match serde_json::from_str(params) {
    Ok(Value::Object(object)) => Ok(object),
    Ok(Value::Null) => Ok(serde_json::Map::new()),
    _ => Err(InvalidParams),
  }
}

fn index_param(params: &serde_json::Map<String, Value>, name: &str) -> Option<usize> {
  let number = params.get(name)?.as_f64()?;
  #[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped at 0 and truncated, as a UTF-16 offset"
  )]
  Some(number.max(0.0) as usize)
}

fn string_param<'a>(params: &'a serde_json::Map<String, Value>, name: &str) -> Option<&'a str> {
  params.get(name)?.as_str()
}

impl CustomElement for TextField {
  fn observed_attributes(&self) -> Vec<String> {
    [
      VALUE,
      PLACEHOLDER,
      TYPE,
      CONFIRM_TYPE,
      DISABLED,
      READONLY,
      INPUT_FILTER,
    ]
    .into_iter()
    .map(str::to_owned)
    .collect()
  }

  fn observed_events(&self) -> &'static [&'static str] {
    &["input", "compositionend", "focus", "blur", SELECTION_CHANGE]
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    self.build(document, element);
  }

  fn connected_callback(&self, document: &mut LynxDocument, element: NodeId) {
    if attribute(document, element, VALUE).is_some() {
      self.apply_value_attribute(document, element);
    }
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    let Some(editor) = editor(document, element) else {
      return;
    };
    match name {
      VALUE => self.apply_value_attribute(document, element),
      PLACEHOLDER => {
        let Some(block) = placeholder_block(document, element) else {
          return;
        };
        let content = new.unwrap_or_default();
        let existing = document
          .get(block)
          .and_then(|node| node.first_child())
          .map(crate::link::Node::id);
        if let Some(node) = existing {
          document.set_text_node_data(node, content);
        } else {
          let node = document.create_text_node(content);
          document.append_child(block, node);
        }
      }
      TYPE => {
        let (kind, mode) = match new.unwrap_or_default() {
          "digit" => ("text", "numeric"),
          "number" => ("text", "decimal"),
          "email" => ("text", "email"),
          "tel" => ("text", "tel"),
          "password" if self.kind == Kind::Input => ("password", "text"),
          _ => ("text", "text"),
        };
        document.set_attribute(editor, TYPE, kind);
        document.set_attribute(editor, "inputmode", mode);
      }
      CONFIRM_TYPE => {
        document.set_attribute(editor, "enterkeyhint", new.unwrap_or("send"));
      }
      DISABLED | READONLY => Self::update_editable(document, element),
      INPUT_FILTER => match new {
        Some(pattern) => document.set_attribute(editor, PATTERN, pattern),
        None => document.remove_attribute(editor, PATTERN),
      },
      _ => {}
    }
  }

  fn handle_event(&self, document: &mut LynxDocument, element: NodeId, event: &ElementEvent<'_>) {
    let Some(editor) = editor(document, element) else {
      return;
    };
    if event.target() != editor {
      return;
    }
    let name = event.type_name();
    let bubbles = matches!(name, "input" | "compositionend");
    let phase = event.phase();
    if (bubbles && phase != EventPhase::Bubbling) || (!bubbles && phase != EventPhase::Capturing) {
      return;
    }
    match name {
      "input" => self.on_input(document, element, editor, event.detail()),
      "compositionend" => {
        let inserted = match event.detail() {
          EventDetail::Composition { data } => units(data),
          _ => 0,
        };
        self.sanitize(document, element, editor, inserted);
        self.report_input(document, element, editor, false);
      }
      "focus" => self.on_focus(document, element, editor),
      "blur" => {
        self.queue_value(document, element, editor, "blur");
        let mut reported = self.shared.reported.borrow_mut();
        if reported.as_ref().is_some_and(|last| last.editor == editor) {
          *reported = None;
        }
      }
      SELECTION_CHANGE => self.report_selection(document, element, editor),
      _ => {}
    }
  }

  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    let Some(editor) = editor(document, element) else {
      return MethodOutcome::NotFound;
    };
    let params = || params_object(call.params);
    let answer: Result<Option<String>, InvalidParams> = match call.name {
      "focus" => return Self::focus(document, editor),
      "blur" => {
        if document.focused() == Some(editor) {
          document.blur();
        }
        Ok(None)
      }
      "controlKeyBoard" => {
        match params().map(|params| params.get("action").and_then(Value::as_u64)) {
          Ok(Some(0 | 1)) => {
            return Self::focus(document, editor);
          }
          Ok(Some(2 | 3)) => {
            if document.focused() == Some(editor) {
              document.blur();
            }
            Ok(None)
          }
          Ok(_) => Ok(None),
          Err(error) => Err(error),
        }
      }
      "setValue" => params().and_then(|params| {
        let value = string_param(&params, VALUE).ok_or(InvalidParams)?;
        let value = self.without_line_breaks(value.to_owned());
        let caret = index_param(&params, "index")
          .filter(|&index| index > 0)
          .unwrap_or(usize::MAX)
          .min(units(&value));
        self.write_value(document, editor, &value, caret);
        Ok(None)
      }),
      "getValue" => {
        let (value, selection, composing) = Self::snapshot(document, editor);
        let mut record = String::new();
        write_record_field(&mut record, &value);
        write_record_field(&mut record, &selection.start.to_string());
        write_record_field(&mut record, &selection.end.to_string());
        write_record_field(&mut record, if composing { "1" } else { "0" });
        Ok(Some(record))
      }
      "setSelectionRange" => params().map(|params| {
        let length = units(&Self::value(document, editor));
        let start = index_param(&params, "selectionStart")
          .unwrap_or(0)
          .min(length);
        let end = index_param(&params, "selectionEnd")
          .unwrap_or(start)
          .min(length);
        self.select_range(document, element, editor, start.min(end)..end);
        None
      }),
      "select" => {
        let length = units(&Self::value(document, editor));
        self.select_range(document, element, editor, 0..length);
        Ok(None)
      }
      "addText" => params().and_then(|params| {
        let text = string_param(&params, "text").ok_or(InvalidParams)?;
        let (value, selection, _) = Self::snapshot(document, editor);
        let at = byte_of_unit(&value, selection.start as usize);
        let next = format!("{}{text}{}", &value[..at], &value[at..]);
        let next = self.without_line_breaks(next);
        let end = units(&next);
        self.write_value(document, editor, &next, end);
        Ok(None)
      }),
      "sendDelEvent" => params().map(|params| {
        let action = params.get("action").and_then(Value::as_f64);
        let length = if action == Some(1.0) {
          1
        } else {
          index_param(&params, "length").unwrap_or(0)
        };
        let (value, selection, _) = Self::snapshot(document, editor);
        let caret = selection.start as usize;
        let start = byte_of_unit(&value, caret.saturating_sub(length));
        let end = byte_of_unit(&value, caret);
        let (next, _) = remove_ranges(&value, std::slice::from_ref(&(start..end)), caret);
        let end = units(&next);
        self.write_value(document, editor, &next, end);
        None
      }),
      "setInputFilter" => params().and_then(|params| {
        let pattern = string_param(&params, "pattern").ok_or(InvalidParams)?;
        document.set_attribute(editor, PATTERN, pattern);
        Ok(None)
      }),
      _ => return MethodOutcome::NotFound,
    };
    match answer {
      Ok(None) => MethodOutcome::Done,
      Ok(Some(record)) => MethodOutcome::Data(record),
      Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
    }
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::editing::Command;
  use crate::link::event::EventDetail;
  use crate::link::stylo::properties::PropertyId;
  use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId};

  use super::super::test_support::{TestDocument as _, style_of, with_component_events};
  use super::super::{ComponentDetail, ComponentEvent, ComponentEvents, LynxDocument, PageConfig};
  use super::{INPUT_TAGS, SELECTION_CHANGE, TEXTAREA_TAGS, editor, placeholder_block};

  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

  fn make(tag: &str, attributes: &[(&str, &str)]) -> (LynxDocument, ComponentEvents, NodeId) {
    let (mut document, events) = with_component_events(PageConfig::default());
    assert_eq!(
      document.register_fonts_as(crate::link::FontBlob::from_static(AHEM), "Ahem"),
      1
    );
    let field = document.create_element(tag);
    for (name, value) in attributes {
      document.set_attribute(field, name, value);
    }
    document.write_style(
      field,
      "width: 200px; height: 40px; padding: 5px; font-family: Ahem; font-size: 10px; \
             line-height: 10px",
    );
    let page = document.document_element().id();
    document.append_child(page, field);
    document.layout();
    (document, events, field)
  }

  fn value_of(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn rect(document: &LynxDocument, element: NodeId) -> (f32, f32, f32, f32) {
    let rect = document
      .bounding_client_rect(element)
      .expect("a rendered element");
    (
      rect.origin.x,
      rect.origin.y,
      rect.size.width,
      rect.size.height,
    )
  }

  fn editor_of(document: &LynxDocument, field: NodeId) -> NodeId {
    editor(document, field).expect("every field has its editor")
  }

  fn placeholder_box(document: &LynxDocument, field: NodeId) -> NodeId {
    let block = placeholder_block(document, field).expect("the placeholder's block");
    document
      .get(block)
      .and_then(crate::link::Node::parent_id)
      .unwrap()
  }

  fn queued(events: &ComponentEvents) -> Vec<(&'static str, ComponentDetail)> {
    events
      .take()
      .into_iter()
      .map(|event| match event {
        ComponentEvent::Detailed { name, detail, .. } => (name, detail),
        other => panic!("no such event here: {other:?}"),
      })
      .collect()
  }

  fn input(value: &str, selection: std::ops::Range<u32>, is_composing: bool) -> ComponentDetail {
    ComponentDetail::Input {
      value: value.to_owned(),
      selection,
      is_composing,
    }
  }

  fn text_value(value: &str) -> ComponentDetail {
    ComponentDetail::Value {
      value: value.to_owned(),
    }
  }

  enum Edit {
    Select(std::ops::Range<usize>),
    Insert(String),
    LineBreak,
    Delete,
    Compose(&'static str),
    Commit(&'static str),
  }

  fn edit(document: &mut LynxDocument, edit: Edit) {
    let editor = document.focused().expect("a focused editor");
    if let Edit::Select(range) = edit {
      document.apply_editing(&Command::SetSelection { range });
    } else if document.is_editing_host(editor) && !document.is_editing_read_only(editor) {
      replace(document, editor, &edit);
    } else {
      return;
    }
    document.dispatch_element_event(editor, SELECTION_CHANGE, &EventDetail::None, false, false);
  }

  fn replace(document: &mut LynxDocument, editor: NodeId, edit: &Edit) {
    let state = document.text_input_state();
    let replaced = state.composition.unwrap_or(state.selection);
    let text: Vec<u16> = state.value.encode_utf16().collect();
    let (before, after) = (
      String::from_utf16_lossy(&text[..replaced.start as usize]),
      String::from_utf16_lossy(&text[replaced.end as usize..]),
    );
    let input = |input_type, data: Option<&str>, is_composing| EventDetail::Input {
      input_type,
      data: data.map(Into::into),
      is_composing,
    };
    let mut start = before.clone();
    let (inserted, name, detail) = match edit {
      Edit::Insert(text) => (&**text, "input", input("insertText", Some(text), false)),
      Edit::LineBreak => ("\n", "input", input("insertLineBreak", None, false)),
      Edit::Compose(text) => {
        let detail = input("insertCompositionText", Some(text), true);
        (*text, "input", detail)
      }
      Edit::Commit(text) => {
        let data = (*text).into();
        (*text, "compositionend", EventDetail::Composition { data })
      }
      Edit::Delete => {
        if replaced.is_empty() {
          start.pop();
        }
        ("", "input", input("deleteContentBackward", None, false))
      }
      Edit::Select(_) => unreachable!("a selection replaces nothing"),
    };
    let from = super::units(&start);
    let caret = from + super::units(inserted);
    document.set_host_value(editor, &format!("{start}{inserted}{after}"), caret..caret);
    if matches!(edit, Edit::Compose(_)) {
      document.apply_editing(&Command::SetCompositionFromExistingText { range: from..caret });
    }
    document.dispatch_element_event(editor, name, &detail, true, false);
  }

  fn focus(document: &mut LynxDocument, field: NodeId) {
    let editor = editor_of(document, field);
    assert!(document.focus(editor));
    document.dispatch_focus_events();
  }

  fn invoke(document: &mut LynxDocument, field: NodeId, name: &str, params: &str) -> MethodOutcome {
    document.invoke_element_method(field, MethodCall { name, params })
  }

  fn value(document: &LynxDocument, field: NodeId) -> String {
    super::TextField::value(document, editor_of(document, field))
  }

  #[test]
  fn every_tag_builds_an_editor_and_a_placeholder() {
    assert_eq!(
      INPUT_TAGS.iter().chain(&TEXTAREA_TAGS).count(),
      4,
      "the four Lynx tags"
    );
    for tag in INPUT_TAGS.iter().chain(&TEXTAREA_TAGS) {
      let (document, _, field) = make(tag, &[]);
      let editor = editor_of(&document, field);
      assert!(document.is_editing_host(editor), "{tag}");
      let id = if INPUT_TAGS.contains(tag) {
        "input"
      } else {
        "textarea"
      };
      assert_eq!(
        document.get(editor).unwrap().attribute("part").as_deref(),
        Some(id)
      );
      assert_eq!(value_of(&document, field, "font-size"), "10px", "{tag}");
    }
  }

  #[test]
  fn the_document_tags_input_and_textarea_are_not_text_fields() {
    for tag in ["input", "textarea"] {
      let (document, _, element) = make(tag, &[("placeholder", "p")]);
      assert_eq!(document.shadow_root(element), None, "{tag}");
      assert_eq!(editor(&document, element), None, "{tag}");
    }
  }

  #[test]
  fn the_input_edits_an_inline_formatting_context_and_the_textarea_a_lynx_text() {
    let (document, _, input) = make("x-input", &[("value", "ab")]);
    let editor = editor_of(&document, input);
    assert_eq!(document.get(editor).unwrap().tag_name(), Some("div"));
    assert_eq!(value_of(&document, editor, "display"), "block");

    let (mut document, _, textarea) = make("x-textarea", &[("value", "ab")]);
    document.set_inline_style_property(textarea, "color", "rgb(1, 2, 3)");
    document.layout();
    let editor = editor_of(&document, textarea);
    assert_eq!(document.get(editor).unwrap().tag_name(), Some("text"));
    assert_eq!(value_of(&document, editor, "color"), "rgb(1, 2, 3)");
    document.set_attribute(textarea, "value", "ab\n");
    document.layout();
    assert_eq!(document.paragraph_line_count(editor), Some(2));
  }

  #[test]
  fn the_input_is_one_line_and_the_textarea_wraps() {
    let (mut document, _, input) = make("x-input", &[("value", "a  b")]);
    let editor = editor_of(&document, input);
    assert_eq!(
      value_of(&document, editor, "white-space-collapse"),
      "preserve"
    );
    assert_eq!(value_of(&document, editor, "text-wrap-mode"), "nowrap");
    assert_eq!(rect(&document, editor), (0.0, 0.0, 200.0, 40.0));
    document.set_attribute(input, "value", &"x".repeat(40));
    document.layout();
    assert_eq!(
      document.paragraph_line_count(editor),
      Some(1),
      "40 squares stay on one line"
    );

    let (mut document, _, textarea) = make("x-textarea", &[]);
    let editor = editor_of(&document, textarea);
    assert_eq!(value_of(&document, editor, "text-wrap-mode"), "wrap");
    assert_eq!(rect(&document, editor), (0.0, 0.0, 200.0, 40.0));
    document.set_attribute(textarea, "value", &"xx ".repeat(20));
    document.layout();
    assert_eq!(document.paragraph_line_count(editor), Some(4));
  }

  #[test]
  fn the_placeholder_shows_while_the_value_is_empty() {
    let (mut document, _, field) = make(
      "x-input",
      &[("placeholder", "hint"), ("placeholder-color", "red")],
    );
    let placeholder = placeholder_box(&document, field);
    let block = placeholder_block(&document, field).unwrap();
    assert_eq!(value_of(&document, placeholder, "display"), "flex");
    assert_eq!(value_of(&document, placeholder, "color"), "rgb(255, 0, 0)");
    assert_eq!(rect(&document, placeholder), (0.0, 0.0, 200.0, 40.0));
    assert_eq!(rect(&document, block), (5.0, 15.0, 190.0, 10.0));
    let shown = document.get(block).unwrap().first_child().unwrap().text();
    assert_eq!(shown, Some("hint"));

    document.set_attribute(field, "value", "x");
    document.layout();
    assert_eq!(value_of(&document, placeholder, "display"), "none");
    document.set_attribute(field, "value", "");
    document.layout();
    assert_eq!(value_of(&document, placeholder, "display"), "flex");

    document.remove_attribute(field, "placeholder-color");
    document.set_attribute(field, "placeholder-font-size", "20px");
    document.set_attribute(field, "placeholder-font-weight", "bold");
    document.layout();
    assert_eq!(
      value_of(&document, placeholder, "color"),
      "rgb(128, 128, 128)"
    );
    assert_eq!(value_of(&document, placeholder, "font-size"), "20px");
    assert_eq!(value_of(&document, placeholder, "font-weight"), "700");
    document.remove_attribute(field, "placeholder-font-size");
    document.layout();
    assert_eq!(
      value_of(&document, placeholder, "font-size"),
      "10px",
      "inherited"
    );
  }

  #[test]
  fn a_placeholder_rule_styles_the_placeholder_text() {
    for tag in INPUT_TAGS.iter().chain(&TEXTAREA_TAGS) {
      let (mut document, _, field) = make(
        tag,
        &[
          ("placeholder", "hint"),
          ("placeholder-color", "red"),
          ("class", "hinted"),
        ],
      );
      document.add_adopted_stylesheet(
        ".hinted::placeholder { color: rgb(0, 0, 255); font-weight: bold; \
                 font-size: 20px; padding-left: 7px; }",
      );
      document.layout();
      let placeholder = placeholder_box(&document, field);
      let block = placeholder_block(&document, field).unwrap();
      assert_eq!(
        document.get(block).unwrap().attribute("pseudo").as_deref(),
        Some(crate::link::PLACEHOLDER_PSEUDO_ID),
        "{tag}"
      );
      assert_eq!(
        value_of(&document, block, "color"),
        "rgb(0, 0, 255)",
        "{tag}"
      );
      assert_eq!(value_of(&document, block, "font-weight"), "700", "{tag}");
      assert_eq!(value_of(&document, block, "font-size"), "20px", "{tag}");
      assert_eq!(value_of(&document, block, "padding-left"), "0px", "{tag}");
      assert_eq!(value_of(&document, block, "display"), "block", "{tag}");
      assert_eq!(
        rect(&document, block).2,
        190.0,
        "{tag}: the block fills the row"
      );
      assert_eq!(
        value_of(&document, placeholder, "color"),
        "rgb(255, 0, 0)",
        "{tag}"
      );
      assert_eq!(
        value_of(&document, placeholder, "font-size"),
        "10px",
        "{tag}"
      );

      document.remove_attribute(field, "class");
      document.layout();
      assert_eq!(
        value_of(&document, block, "color"),
        "rgb(255, 0, 0)",
        "{tag}"
      );
      assert_eq!(value_of(&document, block, "font-size"), "10px", "{tag}");
    }
  }

  #[test]
  fn a_password_input_masks_its_value_and_a_text_one_does_not() {
    let (mut document, _, field) = make("x-input", &[("type", "password"), ("value", "a\tb")]);
    let editor = editor_of(&document, field);
    assert_eq!(value_of(&document, editor, "-webkit-text-security"), "disc");
    assert_eq!(value(&document, field), "a\tb");
    let width = |document: &LynxDocument| {
      let boxes = document
        .text_range_boxes(editor, 0, 3)
        .expect("a committed paragraph");
      boxes.iter().map(|rect| rect.size.width).sum::<f32>()
    };
    assert_eq!(width(&document), 30.0);

    document.set_attribute(field, "type", "text");
    document.layout();
    assert_eq!(value_of(&document, editor, "-webkit-text-security"), "none");
    assert_eq!(width(&document), 90.0);

    let (document, _, field) = make("x-textarea", &[("type", "password")]);
    let editor = editor_of(&document, field);
    assert_eq!(value_of(&document, editor, "-webkit-text-security"), "none");
  }

  #[test]
  fn the_value_attribute_is_cut_to_a_present_maxlength() {
    let (mut document, _, field) = make("x-input", &[("maxlength", "5"), ("value", "hello world")]);
    assert_eq!(value(&document, field), "hello");
    document.set_attribute(field, "maxlength", "2");
    assert_eq!(value(&document, field), "hello");
    document.set_attribute(field, "value", "12345678");
    assert_eq!(value(&document, field), "12");
    document.remove_attribute(field, "maxlength");
    document.set_attribute(field, "value", &"y".repeat(200));
    assert_eq!(
      value(&document, field).len(),
      200,
      "the default limit cuts no value"
    );
  }

  #[test]
  fn a_disabled_field_takes_no_focus() {
    let (mut document, _, field) = make("x-input", &[]);
    let editor = editor_of(&document, field);
    focus(&mut document, field);
    document.set_attribute(field, "disabled", "");
    assert!(!document.is_editing_host(editor));
    assert_eq!(document.focused(), None, "focus fixed up");
    assert!(!document.focus(editor));
    document.set_attribute(field, "disabled", "false");
    assert!(document.is_editing_host(editor));
  }

  #[test]
  fn a_readonly_field_takes_focus_and_a_selection_but_no_edit() {
    for tag in INPUT_TAGS.iter().chain(&TEXTAREA_TAGS) {
      let (mut document, events, field) = make(tag, &[("readonly", ""), ("value", "abc")]);
      let editor = editor_of(&document, field);
      focus(&mut document, field);
      events.take();
      edit(&mut document, Edit::Select(1..3));
      assert_eq!(queued(&events).len(), 1, "{tag}: selection");
      assert_eq!(document.host_selection(editor), Some(1..3), "{tag}");
      edit(&mut document, Edit::Insert("x".to_owned()));
      edit(&mut document, Edit::Delete);
      assert_eq!(value(&document, field), "abc", "{tag}");
      assert!(events.take().is_empty(), "{tag}");
      document.set_attribute(field, "readonly", "false");
      edit(&mut document, Edit::Insert("x".to_owned()));
      assert_eq!(value(&document, field), "ax", "{tag}");
    }
  }

  #[test]
  fn an_empty_field_keeps_one_line_when_it_cannot_be_edited() {
    for tag in INPUT_TAGS.iter().chain(&TEXTAREA_TAGS) {
      for attribute in ["disabled", "readonly"] {
        let (document, _, field) = make(tag, &[(attribute, "")]);
        let editor = editor_of(&document, field);
        assert_eq!(
          document.paragraph_line_count(editor),
          Some(1),
          "{tag} {attribute}"
        );
      }
    }
  }

  #[test]
  fn a_fixed_field_is_twenty_characters_wide_whatever_it_holds() {
    for (tags, height) in [(INPUT_TAGS, 20.0), (TEXTAREA_TAGS, 70.0)] {
      for tag in tags {
        let mut document = super::super::test_support::document();
        document.register_fonts_as(crate::link::FontBlob::from_static(AHEM), "Ahem");
        let field = document.create_element(tag);
        let page = document.document_element().id();
        document.append_child(page, field);
        let style = "align-self: flex-start; padding: 5px; font: 10px Ahem; \
                             line-height: 30px";
        document.write_style(page, "display: flex; flex-direction: column");
        document.write_style(field, style);
        for value in ["", "x", &"xx\n".repeat(30)] {
          document.set_attribute(field, "value", value);
          document.layout();
          assert_eq!(rect(&document, field), (0.0, 0.0, 210.0, height), "{tag}");
          let editor = editor_of(&document, field);
          assert_eq!(rect(&document, editor), (0.0, 0.0, 210.0, height));
        }
        document.write_style(field, &format!("{style}; width: 50px; height: 12px"));
        document.layout();
        assert_eq!(rect(&document, field), (0.0, 0.0, 50.0, 12.0), "{tag}");
      }
    }
  }

  #[test]
  fn typing_fires_input_and_focus_and_blur_carry_the_value() {
    let (mut document, events, field) = make("x-input", &[("value", "ab")]);
    focus(&mut document, field);
    assert_eq!(queued(&events), [("focus", text_value("ab"))]);
    edit(&mut document, Edit::Select(2..2));
    edit(&mut document, Edit::Insert("c".to_owned()));
    assert_eq!(queued(&events), [("input", input("abc", 3..3, false))]);
    document.blur();
    document.dispatch_focus_events();
    assert_eq!(queued(&events), [("blur", text_value("abc"))]);
  }

  #[test]
  fn an_inputs_value_holds_no_line_break_a_script_wrote() {
    let written = |tag, name: &str, params: &str| {
      let (mut document, _, field) = make(tag, &[("value", "a\r\nb")]);
      if !name.is_empty() {
        assert_eq!(
          invoke(&mut document, field, name, params),
          MethodOutcome::Done
        );
      }
      value(&document, field)
    };
    let writes = [
      ("", "", "ab", "a\r\nb"),
      ("setValue", r#"{"value":"c\nd"}"#, "cd", "c\nd"),
      ("addText", r#"{"text":"\nc"}"#, "abc", "a\r\nb\nc"),
    ];
    for (name, params, input, textarea) in writes {
      assert_eq!(written("x-input", name, params), input, "{name}");
      assert_eq!(written("x-textarea", name, params), textarea, "{name}");
    }

    let (mut document, events, field) = make("x-input", &[("value", "a\nb")]);
    focus(&mut document, field);
    queued(&events);
    edit(&mut document, Edit::Insert("c".to_owned()));
    assert_eq!(value(&document, field), "abc");
    assert_eq!(queued(&events), [("input", input("abc", 3..3, false))]);
    invoke(
      &mut document,
      field,
      "setValue",
      r#"{"value":"x\nyz","index":2}"#,
    );
    assert_eq!(document.text_input_state().selection, 2..2);
  }

  #[test]
  fn the_focus_method_reports_the_other_fields_blur_first() {
    let (mut document, events, first) = make("x-input", &[]);
    let second = document.create_element("x-input");
    document.set_attribute(second, "value", "hello");
    let page = document.document_element().id();
    document.append_child(page, second);
    document.layout();
    let named = |events: &ComponentEvents| -> Vec<(NodeId, &'static str)> {
      let events = events.take().into_iter();
      events
        .map(|event| match event {
          ComponentEvent::Detailed { node, name, .. } => (node, name),
          other => panic!("no such event here: {other:?}"),
        })
        .collect()
    };
    invoke(&mut document, first, "focus", "{}");
    document.dispatch_focus_events();
    assert_eq!(named(&events), [(first, "focus")]);
    invoke(&mut document, second, "focus", "{}");
    invoke(&mut document, second, "select", "{}");
    document.dispatch_focus_events();
    assert_eq!(
      named(&events),
      [(first, "blur"), (second, "focus"), (second, "selection")]
    );
    assert_eq!(document.text_input_state().selection, 0..5);
  }

  #[test]
  fn an_unfocused_field_keeps_the_range_a_method_selects() {
    for (name, params, range) in [
      (
        "setSelectionRange",
        r#"{"selectionStart":1,"selectionEnd":3}"#,
        1..3,
      ),
      ("select", "{}", 0..5),
    ] {
      let (mut document, events, field) = make("x-input", &[("value", "hello")]);
      assert_eq!(
        invoke(&mut document, field, name, params),
        MethodOutcome::Done
      );
      assert_eq!(document.focused(), None);
      assert_eq!(
        invoke(&mut document, field, "getValue", "{}"),
        MethodOutcome::Data(format!("5:hello1:{}1:{}1:0", range.start, range.end))
      );
      invoke(&mut document, field, "focus", "{}");
      assert_eq!(document.text_input_state().selection, range, "{name}");
      assert_eq!(queued(&events), [("focus", text_value("hello"))]);
    }
  }

  #[test]
  fn a_reversed_range_collapses_at_its_end() {
    let (mut document, _, field) = make("x-input", &[("value", "hello")]);
    focus(&mut document, field);
    invoke(
      &mut document,
      field,
      "setSelectionRange",
      r#"{"selectionStart":4,"selectionEnd":2}"#,
    );
    assert_eq!(document.text_input_state().selection, 2..2);
  }

  #[test]
  fn enter_confirms_an_input_and_line_breaks_are_stripped() {
    let (mut document, events, field) = make("x-input", &[("value", "hi")]);
    focus(&mut document, field);
    edit(&mut document, Edit::Select(2..2));
    queued(&events);
    edit(&mut document, Edit::LineBreak);
    assert_eq!(queued(&events), [("confirm", text_value("hi"))]);
    assert_eq!(value(&document, field), "hi");
    edit(&mut document, Edit::Insert("a\nb\r".to_owned()));
    assert_eq!(queued(&events), [("input", input("hiab", 4..4, false))]);
  }

  #[test]
  fn a_textarea_confirms_on_enter_only_with_confirm_enter() {
    let (mut document, events, field) = make("x-textarea", &[]);
    focus(&mut document, field);
    queued(&events);
    edit(&mut document, Edit::LineBreak);
    assert_eq!(queued(&events), [("input", input("\n", 1..1, false))]);
    document.set_attribute(field, "confirm-enter", "");
    edit(&mut document, Edit::LineBreak);
    assert_eq!(
      queued(&events),
      [
        ("input", input("\n\n", 2..2, false)),
        ("confirm", text_value("\n\n"))
      ]
    );
  }

  #[test]
  fn maxlength_takes_back_what_an_insertion_put_past_the_limit() {
    let (mut document, events, field) = make("x-input", &[("maxlength", "4"), ("value", "ab")]);
    focus(&mut document, field);
    edit(&mut document, Edit::Select(1..1));
    queued(&events);
    edit(&mut document, Edit::Insert("xyz".to_owned()));
    assert_eq!(queued(&events), [("input", input("axyb", 3..3, false))]);
    edit(&mut document, Edit::Insert("q".to_owned()));
    assert_eq!(value(&document, field), "axyb");
    assert!(queued(&events).is_empty(), "nothing changed");
    edit(&mut document, Edit::Delete);
    edit(&mut document, Edit::Insert("😀".to_owned()));
    assert_eq!(value(&document, field), "axb");

    let (mut document, _, field) = make("x-input", &[]);
    focus(&mut document, field);
    edit(&mut document, Edit::Insert("z".repeat(150)));
    assert_eq!(value(&document, field).len(), 140);
  }

  #[test]
  fn maxlines_takes_back_what_an_insertion_put_past_the_limit() {
    let (mut document, events, field) = make("x-textarea", &[("maxlines", "2"), ("value", "one")]);
    focus(&mut document, field);
    edit(&mut document, Edit::Select(3..3));
    queued(&events);
    edit(&mut document, Edit::LineBreak);
    edit(&mut document, Edit::Insert("two".to_owned()));
    assert_eq!(value(&document, field), "one\ntwo", "two lines are kept");
    assert_eq!(
      queued(&events),
      [
        ("input", input("one\n", 4..4, false)),
        ("input", input("one\ntwo", 7..7, false))
      ]
    );
    edit(&mut document, Edit::LineBreak);
    assert_eq!(value(&document, field), "one\ntwo");
    assert_eq!(document.text_input_state().selection, 7..7);
    assert!(queued(&events).is_empty(), "nothing changed");
    edit(&mut document, Edit::Insert("s\nthree".to_owned()));
    assert_eq!(value(&document, field), "one\ntwos");
    assert_eq!(
      queued(&events),
      [("input", input("one\ntwos", 8..8, false))]
    );
    edit(
      &mut document,
      Edit::Insert(format!("{}😀x", "x".repeat(15))),
    );
    let kept = value(&document, field);
    assert_eq!(kept.lines().nth(1).unwrap().encode_utf16().count(), 19);
    assert!(kept.ends_with('x'), "no emoji half: {kept:?}");
    document.layout();
    assert_eq!(
      document.paragraph_line_count(editor_of(&document, field)),
      Some(2)
    );

    let (mut document, _, field) = make("x-textarea", &[("maxlines", "2"), ("value", "a\nb\nc")]);
    focus(&mut document, field);
    edit(&mut document, Edit::Select(5..5));
    edit(&mut document, Edit::Delete);
    assert_eq!(value(&document, field), "a\nb\n");
    document.remove_attribute(field, "maxlines");
    edit(&mut document, Edit::Insert("d\ne".to_owned()));
    assert_eq!(value(&document, field), "a\nb\nd\ne");
  }

  #[test]
  fn maxlines_keeps_a_longer_prefix_that_takes_fewer_lines() {
    let narrow = || {
      let (mut document, _, field) = make("x-textarea", &[("maxlines", "2")]);
      document.write_style(
        field,
        "width: 70px; height: 40px; padding: 5px; font-family: Ahem; font-size: 10px; \
             line-height: 10px",
      );
      (document, field)
    };
    let (mut document, field) = narrow();
    document.set_attribute(field, "value", "aa yyyyyy");
    focus(&mut document, field);
    edit(&mut document, Edit::Select(3..3));
    edit(&mut document, Edit::Insert("x z".to_owned()));
    assert_eq!(value(&document, field), "aa x yyyyyy");
    assert_eq!(document.text_input_state().selection, 5..5);

    let (mut document, field) = narrow();
    focus(&mut document, field);
    edit(&mut document, Edit::Insert("x".repeat(400)));
    assert_eq!(value(&document, field), "x".repeat(12));
  }

  #[test]
  fn number_and_input_filter_remove_what_they_reject() {
    let (mut document, events, field) = make("x-input", &[("type", "number")]);
    focus(&mut document, field);
    queued(&events);
    for text in ["1", ".", "2", "a", "."] {
      edit(&mut document, Edit::Insert(text.to_owned()));
    }
    assert_eq!(value(&document, field), "12.");
    assert_eq!(document.text_input_state().selection, 3..3);

    let (mut document, events, field) =
      make("x-textarea", &[("input-filter", "[^0-9\\u4e00-\\u9fa5]")]);
    focus(&mut document, field);
    queued(&events);
    edit(&mut document, Edit::Insert("a1中b2".to_owned()));
    assert_eq!(queued(&events), [("input", input("1中2", 3..3, false))]);
    assert_eq!(
      invoke(&mut document, field, "setInputFilter", r#"{"pattern":"x"}"#),
      MethodOutcome::Done
    );
    edit(&mut document, Edit::Insert("xyx".to_owned()));
    assert_eq!(value(&document, field), "1中2y");
  }

  #[test]
  fn composing_input_waits_for_the_end_unless_asked() {
    let (mut document, events, field) = make("x-input", &[]);
    focus(&mut document, field);
    queued(&events);
    edit(&mut document, Edit::Compose("n"));
    edit(&mut document, Edit::Compose("ni"));
    assert_eq!(queued(&events), []);
    edit(&mut document, Edit::Commit("你"));
    assert_eq!(queued(&events), [("input", input("你", 1..1, false))]);

    document.set_attribute(field, "send-composing-input", "");
    edit(&mut document, Edit::Compose("h"));
    assert_eq!(queued(&events), [("input", input("你h", 2..2, true))]);
  }

  #[test]
  fn selection_fires_for_a_selected_range() {
    let (mut document, events, field) = make("x-input", &[("value", "hello")]);
    focus(&mut document, field);
    queued(&events);
    edit(&mut document, Edit::Select(1..1));
    assert!(queued(&events).is_empty(), "a caret move selects nothing");
    edit(&mut document, Edit::Select(1..3));
    assert_eq!(
      queued(&events),
      [("selection", ComponentDetail::Selection { selection: 1..3 })]
    );
    assert_eq!(
      invoke(&mut document, field, "select", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(
      queued(&events),
      [("selection", ComponentDetail::Selection { selection: 0..5 })]
    );
  }

  #[test]
  fn min_height_and_max_height_attributes_clamp_a_textarea() {
    const UNSIZED: &str =
      "width: 200px; padding: 5px; font-family: Ahem; font-size: 10px; line-height: 10px";
    let initial = |tag: &str| {
      let (mut document, _, field) = make(tag, &[]);
      document.write_style(field, UNSIZED);
      document.layout();
      (
        value_of(&document, field, "min-height"),
        value_of(&document, field, "max-height"),
      )
    };
    for tag in TEXTAREA_TAGS {
      let (min, max) = initial(tag);
      let (mut document, _, field) = make(tag, &[("min-height", "60px")]);
      document.write_style(field, UNSIZED);
      document.layout();
      let editor = editor_of(&document, field);
      assert_eq!(value_of(&document, field, "min-height"), "60px", "{tag}");
      assert_eq!(rect(&document, field).3, 60.0, "{tag}");
      assert_eq!(rect(&document, editor), (0.0, 0.0, 200.0, 60.0), "{tag}");

      document.set_attribute(field, "value", "x");
      document.remove_attribute(field, "min-height");
      document.layout();
      assert_eq!(value_of(&document, field, "min-height"), min, "{tag}");
      assert_eq!(rect(&document, field).3, 30.0, "{tag}");

      document.set_attribute(field, "value", &"xx ".repeat(20));
      document.set_attribute(field, "max-height", "20px");
      document.layout();
      assert_eq!(value_of(&document, field, "max-height"), "20px", "{tag}");
      assert_eq!(rect(&document, field).3, 20.0, "{tag}");
      document.remove_attribute(field, "max-height");
      document.layout();
      assert_eq!(value_of(&document, field, "max-height"), max, "{tag}");
      assert_eq!(rect(&document, field).3, 30.0, "{tag}");

      document.set_attribute(field, "min-height", "tall");
      document.set_attribute(field, "max-height", "30");
      document.layout();
      assert_eq!(value_of(&document, field, "min-height"), min, "{tag}");
      assert_eq!(value_of(&document, field, "max-height"), max, "{tag}");
      assert_eq!(rect(&document, field).3, 30.0, "{tag}");
    }

    for tag in INPUT_TAGS {
      let (min, max) = initial(tag);
      let (mut document, _, field) = make(tag, &[("min-height", "60px"), ("max-height", "5px")]);
      document.write_style(field, UNSIZED);
      document.layout();
      assert_eq!(value_of(&document, field, "min-height"), min, "{tag}");
      assert_eq!(value_of(&document, field, "max-height"), max, "{tag}");
    }
  }

  #[test]
  fn get_value_set_value_and_set_selection_range() {
    let (mut document, events, field) = make("x-input", &[("value", "hello")]);
    assert_eq!(
      invoke(&mut document, field, "getValue", "{}"),
      MethodOutcome::Data("5:hello1:51:51:0".to_owned())
    );
    assert_eq!(
      invoke(&mut document, field, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.focused(), Some(editor_of(&document, field)));
    assert_eq!(document.text_input_state().selection, 5..5);
    assert_eq!(
      invoke(
        &mut document,
        field,
        "setSelectionRange",
        r#"{"selectionStart":2,"selectionEnd":4}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "getValue", "{}"),
      MethodOutcome::Data("5:hello1:21:41:0".to_owned())
    );
    assert_eq!(
      invoke(
        &mut document,
        field,
        "setValue",
        r#"{"value":"add-text","index":3}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "addText", r#"{"text":"3"}"#),
      MethodOutcome::Done
    );
    assert_eq!(value(&document, field), "add3-text");
    assert_eq!(
      invoke(
        &mut document,
        field,
        "sendDelEvent",
        r#"{"action":0,"length":2}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(value(&document, field), "add3-te");
    assert_eq!(
      invoke(&mut document, field, "setValue", "{}"),
      MethodOutcome::Failed(MethodError::InvalidParams)
    );
    assert_eq!(
      invoke(&mut document, field, "blur", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.focused(), None);
    assert!(document.has_focus_events());
    document.dispatch_focus_events();
    let names: Vec<_> = queued(&events).into_iter().map(|(name, _)| name).collect();
    assert_eq!(names, ["focus", "selection", "blur"]);
    assert_eq!(
      invoke(&mut document, field, "scrollToPosition", "{}"),
      MethodOutcome::NotFound
    );
  }

  #[test]
  fn a_field_keeps_its_selection_while_it_is_not_focused() {
    let (mut document, events, field) = make("x-input", &[("value", "hello")]);
    let editor = editor_of(&document, field);
    focus(&mut document, field);
    assert_eq!(
      invoke(
        &mut document,
        field,
        "setSelectionRange",
        r#"{"selectionStart":1,"selectionEnd":3}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "blur", "{}"),
      MethodOutcome::Done
    );
    document.dispatch_focus_events();
    queued(&events);
    assert_eq!(document.focused(), None);
    assert_eq!(
      invoke(&mut document, field, "getValue", "{}"),
      MethodOutcome::Data("5:hello1:11:31:0".to_owned())
    );

    assert_eq!(
      invoke(&mut document, field, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.text_input_state().selection, 1..3);
    document.dispatch_focus_events();
    assert_eq!(
      queued(&events),
      [("focus", text_value("hello"))],
      "no `selection`: the focus report carries it"
    );

    assert_eq!(
      invoke(&mut document, field, "blur", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "setValue", r#"{"value":"abcdef"}"#),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "getValue", "{}"),
      MethodOutcome::Data("6:abcdef1:61:61:0".to_owned())
    );
    assert_eq!(
      invoke(&mut document, field, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.text_input_state().selection, 6..6);
    assert_eq!(
      invoke(&mut document, field, "blur", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(
        &mut document,
        field,
        "setValue",
        r#"{"value":"abcdef","index":2}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(
      invoke(&mut document, field, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.text_input_state().selection, 2..2);
    assert_eq!(document.focused(), Some(editor));

    let (mut document, _, field) = make("x-textarea", &[]);
    let editor = editor_of(&document, field);
    assert_eq!(document.host_selection(editor), None);
    assert_eq!(
      invoke(&mut document, field, "getValue", "{}"),
      MethodOutcome::Data("0:1:01:01:0".to_owned())
    );
    assert_eq!(
      invoke(&mut document, field, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.text_input_state().selection, 0..0);
  }
}

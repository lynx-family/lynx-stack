// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The commands that change the selection or the composition of the editing
//! session.
//!
//! The document edits no text of its own accord: the host's text control does
//! that and hands over the value it holds ([`Document::set_host_value`]).
//! What is left for a command is where the selection is, by offsets or by
//! points in the paragraph, and which part of the value is a composition.
//! None of them owes an event but `selectionchange`.
//!
//! A command that measures the paragraph lays the document out first, and is
//! refused where the layout does not show the value. Its caller hears whether
//! a command was carried out.

use core::ops::Range;

use parley::{Affinity, Cursor, Selection};

use super::offsets::byte_of_unit_floor;
use super::{ByteSelection, EditableParagraph, Session};
use crate::tree::document::{Document, NodeId};

#[derive(Clone, Debug, PartialEq)]
pub enum Command {
  SetCompositionFromExistingText {
    range: Range<usize>,
  },
  SetSelection {
    range: Range<usize>,
  },
  SelectFromPoint {
    point: euclid::default::Point2D<f32>,
    extend: bool,
  },
  ExtendByCharacter(Direction),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
  Backward,
  Forward,
}

#[derive(Clone, Copy, Debug)]
enum SelectionAfter {
  Bytes(ByteSelection),
  Layout(Selection),
}

struct Context<'a> {
  value: &'a str,
  session: &'a Session,
  selection: ByteSelection,
}

impl Document {
  pub fn apply_editing(&mut self, command: &Command) -> bool {
    if self.editing.session.is_none() {
      return false;
    }
    if matches!(
      command,
      Command::SelectFromPoint { .. } | Command::ExtendByCharacter(_)
    ) {
      self.layout();
    }
    let Some((selection, composition, moved)) = self.resolve_command(command) else {
      return false;
    };
    self.editing.selectionchange_pending |= moved;
    let session = self
      .editing
      .session
      .as_mut()
      .expect("the command was resolved against the session");
    match selection {
      SelectionAfter::Bytes(bytes) => session.pending = Some(bytes),
      SelectionAfter::Layout(selection) => {
        session.selection = selection;
        session.pending = None;
      }
    }
    session.composition = composition;
    true
  }

  fn resolve_command(
    &self,
    command: &Command,
  ) -> Option<(SelectionAfter, Option<Range<usize>>, bool)> {
    let session = self.editing.session.as_ref()?;
    let value = self.session_text(session);
    let paragraph = self.session_paragraph(session);
    let paragraph = paragraph.as_ref();
    if paragraph.is_some_and(|paragraph| !paragraph.shows_value)
      && !matches!(command, Command::SetSelection { .. })
    {
      return None;
    }
    let held = session.bytes(paragraph, &value);
    let selection = held.map_or_else(
      || ByteSelection::collapsed(value.len()),
      |held| held.clamped(&value),
    );
    let context = Context {
      value: &value,
      session,
      selection,
    };
    let (after, composition) = match command {
      Command::SetCompositionFromExistingText { range } => {
        let writable = session.focused
          && self.is_editing_host(session.host)
          && !self.is_editing_read_only(session.host)
          && self.host_is_plain_text(session.host);
        let start = byte_of_unit_floor(&value, range.start.min(range.end));
        let end = byte_of_unit_floor(&value, range.start.max(range.end));
        if !writable || (start == end && session.composition.is_none()) {
          return None;
        }
        (
          SelectionAfter::Bytes(selection),
          (start < end).then_some(start..end),
        )
      }
      Command::SetSelection { range } => (
        SelectionAfter::Bytes(ByteSelection {
          anchor: byte_of_unit_floor(&value, range.start),
          focus: byte_of_unit_floor(&value, range.end),
          affinity: Affinity::Downstream,
        }),
        session.composition.clone(),
      ),
      Command::SelectFromPoint { point, extend } => (
        select_at_point(&context, paragraph, *point, *extend)?,
        session.composition.clone(),
      ),
      Command::ExtendByCharacter(direction) => (
        extend_by_character(&context, paragraph, *direction)?,
        session.composition.clone(),
      ),
    };
    let moved = selection_differs(session, &after, held);
    Some((after, composition, moved))
  }

  pub fn set_host_value(&mut self, host: NodeId, value: &str, selection: Range<usize>) {
    if self.get(host).is_none_or(|node| !node.is_element()) {
      return;
    }
    let value_changes = self.host_value(host) != value;
    if value_changes {
      self.write_host_value(host, value.to_owned());
    }
    let selection = ByteSelection {
      anchor: byte_of_unit_floor(value, selection.start),
      focus: byte_of_unit_floor(value, selection.end),
      affinity: Affinity::Downstream,
    };
    if self.focused() != Some(host) {
      self.editing.retained.insert(host, selection);
      return;
    }
    let session = self
      .editing
      .session
      .as_mut()
      .expect("the focused host has a session");
    if value_changes || session.pending != Some(selection) {
      self.editing.selectionchange_pending = true;
    }
    session.pending = Some(selection);
    session.composition = None;
  }

  fn write_host_value(&mut self, host: NodeId, value: String) {
    let texts: Vec<NodeId> = self
      .get(host)
      .map(|node| {
        node
          .child_ids()
          .iter()
          .copied()
          .filter(|&child| {
            self
              .get(child)
              .is_some_and(crate::tree::node::Node::is_text_node)
          })
          .collect()
      })
      .unwrap_or_default();
    let Some((&first, rest)) = texts.split_first() else {
      let text = self.create_text_node(value);
      self.append_child(host, text);
      return;
    };
    if self.get(first).and_then(crate::tree::node::Node::text) != Some(value.as_str()) {
      self.set_text_node_data(first, value);
    }
    for &other in rest {
      self.remove_element(other);
    }
  }
}

fn selection_differs(
  session: &Session,
  after: &SelectionAfter,
  held: Option<ByteSelection>,
) -> bool {
  match after {
    SelectionAfter::Bytes(bytes) => held != Some(*bytes),
    SelectionAfter::Layout(selection) => {
      let same_cursor =
        |a: Cursor, b: Cursor| a.index() == b.index() && a.affinity() == b.affinity();
      session.pending.is_some()
        || !same_cursor(session.selection.anchor(), selection.anchor())
        || !same_cursor(session.selection.focus(), selection.focus())
    }
  }
}

fn shown(paragraph: &EditableParagraph<'_>, selection: Selection) -> Option<Selection> {
  let cut = paragraph.map.cut_byte();
  let past = |cursor: Cursor| paragraph.map.truncated() && cursor.index() >= cut;
  (!past(selection.anchor()) && !past(selection.focus())).then_some(selection)
}

fn current_in(context: &Context<'_>, paragraph: &EditableParagraph<'_>) -> Option<Selection> {
  match context.session.pending {
    None => Some(context.session.selection),
    Some(_) => paragraph.place(context.value, context.selection),
  }
}

fn select_at_point(
  context: &Context<'_>,
  paragraph: Option<&EditableParagraph<'_>>,
  point: euclid::default::Point2D<f32>,
  extend: bool,
) -> Option<SelectionAfter> {
  let Some(paragraph) = paragraph else {
    return Some(SelectionAfter::Bytes(ByteSelection::collapsed(
      context.value.len(),
    )));
  };
  let at = point - paragraph.origin.to_vector();
  let selection = if extend {
    context
      .session
      .selection_in(paragraph, context.value)
      .extend_to_point(paragraph.layout, at.x, at.y)
  } else {
    Selection::from_point(paragraph.layout, at.x, at.y)
  };
  shown(paragraph, selection).map(SelectionAfter::Layout)
}

const MAX_EDGE_STEPS: usize = 8;

fn extend_by_character(
  context: &Context<'_>,
  paragraph: Option<&EditableParagraph<'_>>,
  direction: Direction,
) -> Option<SelectionAfter> {
  let Some(paragraph) = paragraph else {
    return Some(SelectionAfter::Bytes(extend_in_value(context, direction)));
  };
  let layout = paragraph.layout;
  let step = |selection: &Selection| match direction {
    Direction::Forward => selection.next_visual(layout, true),
    Direction::Backward => selection.previous_visual(layout, true),
  };
  let unit = |selection: &Selection| paragraph.map.byte_to_unit(selection.focus().index());
  let mut from = current_in(context, paragraph)?;
  let mut selection = step(&from);
  for _ in 0..MAX_EDGE_STEPS {
    if unit(&selection) != unit(&from) || selection.focus().index() == from.focus().index() {
      break;
    }
    from = selection;
    selection = step(&from);
  }
  shown(paragraph, selection).map(SelectionAfter::Layout)
}

fn extend_in_value(context: &Context<'_>, direction: Direction) -> ByteSelection {
  let ByteSelection { anchor, focus, .. } = context.selection;
  let focus = match direction {
    Direction::Forward => context.value[focus..]
      .chars()
      .next()
      .map_or(focus, |character| focus + character.len_utf8()),
    Direction::Backward => context.value[..focus]
      .char_indices()
      .next_back()
      .map_or(0, |(start, _)| start),
  };
  ByteSelection {
    anchor,
    focus,
    affinity: Affinity::Downstream,
  }
}

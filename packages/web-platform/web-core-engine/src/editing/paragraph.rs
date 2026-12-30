// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The paragraph a selection host's text is laid out in, and the one
//! conversion between that paragraph's layout bytes and the offsets of the
//! selection text.
//!
//! Editing is not tied to the kind of text container: a host's text is laid
//! out by whichever paragraph its element kind and display give it — a Lynx
//! text element's own Lynx paragraph, a block container's own inline
//! formatting context, or for any other element the anonymous block box
//! around its loose text ([`crate::tree::anonymous`]).
//!
//! White space a paragraph collapses, the character that stands for an atomic
//! box and a truncation tail all move layout bytes away from the value's. The value's
//! UTF-16 units are the paragraph's source units, because the paragraph is
//! built from the host's text children in content-walk order, so every
//! conversion goes through the paragraph's own source map ([`OffsetMap`]). A
//! selectable element's selection text is its paragraph's source text, so
//! the same conversions serve it.

use euclid::default::{Point2D, Vector2D};

use super::offsets::{byte_of_unit_floor, unit_of_byte};
use super::{ByteSelection, CaretRange};
use crate::layout::StyleView;
use crate::layout::paragraph::{establishes_paragraph, generated_content};
use crate::layout_engine::text::paragraph::OffsetMap;
use crate::layout_engine::text::{Affinity, Caret, LaidOut};
use crate::tree::document::{Document, NodeId};

pub(crate) struct EditableParagraph<'a> {
  pub(crate) laid_out: LaidOut<'a>,
  pub(crate) map: OffsetMap<'a>,
  pub(crate) origin: Point2D<f32>,
  pub(crate) shows_value: bool,
}

impl EditableParagraph<'_> {
  pub(crate) fn layout_byte(&self, value: &str, byte: usize) -> Option<usize> {
    let unit = u32::try_from(unit_of_byte(value, byte)).ok()?;
    let at = self.map.unit_to_byte_or_end(unit)?;
    (!self.map.truncated() || at < self.map.cut_byte()).then_some(at)
  }

  pub(crate) fn layout_byte_clamped(&self, value: &str, byte: usize) -> usize {
    self
      .layout_byte(value, byte)
      .unwrap_or_else(|| self.map.cut_byte())
  }

  pub(crate) fn value_byte(&self, value: &str, byte: usize) -> Option<usize> {
    if self.map.truncated() && byte >= self.map.cut_byte() {
      return None;
    }
    let unit = self.map.byte_to_unit(byte);
    Some(byte_of_unit_floor(value, unit as usize))
  }

  fn caret(&self, byte: usize, affinity: Affinity) -> Caret {
    self
      .laid_out
      .caret(u32::try_from(byte).unwrap_or(u32::MAX), affinity)
  }

  pub(crate) fn place(&self, value: &str, selection: ByteSelection) -> Option<CaretRange> {
    let anchor = self.layout_byte(value, selection.anchor)?;
    let focus = self.layout_byte(value, selection.focus)?;
    Some(CaretRange {
      anchor: self.caret(anchor, selection.affinity),
      focus: self.caret(focus, selection.affinity),
    })
  }

  pub(crate) fn place_clamped(&self, value: &str, selection: ByteSelection) -> CaretRange {
    let place = |byte| self.caret(self.layout_byte_clamped(value, byte), selection.affinity);
    CaretRange {
      anchor: place(selection.anchor),
      focus: place(selection.focus),
    }
  }

  pub(crate) fn read(&self, value: &str, selection: &CaretRange) -> Option<ByteSelection> {
    Some(ByteSelection {
      anchor: self.value_byte(value, selection.anchor.byte as usize)?,
      focus: self.value_byte(value, selection.focus.byte as usize)?,
      affinity: selection.focus.affinity,
    })
  }
}

impl Document {
  pub(crate) fn paragraph_node_of(&self, host: NodeId) -> Option<NodeId> {
    let node = self.get(host)?;
    let view = StyleView::try_of(node)?;
    if establishes_paragraph(view.display_mode()) {
      return self.committed_paragraph(host).map(|_| host);
    }
    let first_text = node.child_ids().iter().copied().find(|&child| {
      self
        .get(child)
        .is_some_and(crate::tree::node::Node::is_text_node)
    })?;
    let anonymous = self.arenas().anonymous().box_of(first_text)?;
    if self.arenas().anonymous_container(anonymous) != Some(host) {
      return None;
    }
    self.committed_paragraph(anonymous).map(|_| anonymous)
  }

  pub(crate) fn editable_paragraph(&self, host: NodeId) -> Option<EditableParagraph<'_>> {
    let node = self.paragraph_node_of(host)?;
    let view = self.committed_paragraph(node)?.editable()?;
    let shows_value = self.host_is_plain_text(host)
      && generated_content(self.get(host)?).is_none()
      && view.sources.iter().all(|&source| source == host);
    Some(EditableParagraph {
      laid_out: view.view,
      map: view.map,
      origin: self.paragraph_origin(host, node),
      shows_value,
    })
  }

  pub(crate) fn session_paragraph(
    &self,
    session: &super::Session,
  ) -> Option<EditableParagraph<'_>> {
    let mut paragraph = self.editable_paragraph(session.host)?;
    if !session.focused {
      paragraph.shows_value = true;
    }
    Some(paragraph)
  }

  fn paragraph_origin(&self, host: NodeId, node: NodeId) -> Point2D<f32> {
    let inset = self.content_inset(node);
    if node == host {
      return inset.to_point();
    }
    match (
      self.bounding_client_rect(node),
      self.bounding_client_rect(host),
    ) {
      (Some(paragraph), Some(host)) => (paragraph.origin - host.origin + inset).to_point(),
      _ => self.rounded_layout(node).map_or_else(
        || inset.to_point(),
        |layout| Point2D::new(layout.location.x, layout.location.y) + inset,
      ),
    }
  }

  pub(crate) fn content_inset(&self, node: NodeId) -> Vector2D<f32> {
    self
      .rounded_layout(node)
      .map_or_else(Vector2D::zero, |layout| {
        Vector2D::new(
          layout.border.left + layout.padding.left,
          layout.border.top + layout.padding.top,
        )
      })
  }
}

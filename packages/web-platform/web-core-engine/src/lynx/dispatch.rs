// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A queued component event as the call a runtime makes into JavaScript: the
//! element it fires at, its name, and the fields its Lynx detail is built
//! from, in the `HostArgument` form the runtime's event dispatch encodes.
//!
//! The fields read the document when the event is dispatched, not when it was
//! queued: a scroll event carries the scroller's metrics at delivery. An
//! `svg`'s `load` carries its laid-out size, so a runtime that defers layout
//! asks [`Components::reads_layout`](crate::lynx::Components::reads_layout)
//! first and lays the document out; the policy for that is the runtime's.
//!
//! No component event bubbles.

use std::fmt::Write as _;

use crate::link::{NodeId, TextLineReport, Vector2D};
use crate::lynx::page::value::HostArgument;
use smallvec::SmallVec;

use crate::lynx::layout_change::TEXT_LAYOUT_EVENT;
use crate::lynx::{
  ComponentDetail, ComponentEvent, Components, Field, ImageOutcome, LynxDocument, is_svg,
};

const LOAD_EVENT: &str = "load";
const ERROR_EVENT: &str = "error";

pub(crate) type EventExtras<'a> = SmallVec<[(&'static str, HostArgument<'a>); 7]>;

#[derive(Debug)]
pub struct ComponentDispatch<'a> {
  pub target: NodeId,
  pub name: &'static str,
  pub composed: bool,
  pub extras: EventExtras<'a>,
}

impl Components {
  #[must_use]
  pub fn reads_layout(document: &LynxDocument, event: &ComponentEvent) -> bool {
    matches!(
        *event,
        ComponentEvent::Image(ImageOutcome::Loaded { node, .. }) if is_svg(document, node)
    )
  }

  pub fn dispatch_of<'a>(
    document: &LynxDocument,
    event: &'a ComponentEvent,
  ) -> Option<ComponentDispatch<'a>> {
    let mut extras = EventExtras::new();
    let (target, name, composed) = match *event {
      ComponentEvent::Image(ImageOutcome::Loaded {
        node,
        width,
        height,
      }) => {
        let (width, height) = load_size(document, node, width, height);
        extras.push(("width", HostArgument::Number(width)));
        extras.push(("height", HostArgument::Number(height)));
        (node, LOAD_EVENT, false)
      }
      ComponentEvent::Image(ImageOutcome::Failed { node }) => {
        if is_svg(document, node) {
          return None;
        }
        (node, ERROR_EVENT, false)
      }
      ComponentEvent::Plain { node, name } => (node, name, false),
      ComponentEvent::Scroll { node, name, delta } => {
        push_scroll_extras(document, node, delta, &mut extras);
        (node, name, false)
      }
      ComponentEvent::Detailed {
        node,
        name,
        ref detail,
      } => {
        push_detail_extras(detail, &mut extras);
        (node, name, true)
      }
      ComponentEvent::TextLayout {
        node,
        line_count,
        ref lines,
        width,
        height,
      } => {
        push_text_layout_extras(line_count, lines, width, height, &mut extras);
        (node, TEXT_LAYOUT_EVENT, false)
      }
    };
    Some(ComponentDispatch {
      target,
      name,
      composed,
      extras,
    })
  }
}

fn load_size(document: &LynxDocument, node: NodeId, width: u32, height: u32) -> (f64, f64) {
  if !is_svg(document, node) {
    return (f64::from(width), f64::from(height));
  }
  document
    .bounding_client_rect(node)
    .map_or((0.0, 0.0), |rect| {
      (f64::from(rect.size.width), f64::from(rect.size.height))
    })
}

fn push_scroll_extras(
  document: &LynxDocument,
  node: NodeId,
  delta: Vector2D<f32>,
  extras: &mut EventExtras<'_>,
) {
  let (offset, size) = document
    .scroll_box(node)
    .map_or_else(Default::default, |scroll_box| {
      (scroll_box.offset, scroll_box.scroll_size)
    });
  for (key, value) in [
    ("scrollTop", offset.y),
    ("scrollLeft", offset.x),
    ("scrollHeight", size.height),
    ("scrollWidth", size.width),
    ("deltaX", delta.x),
    ("deltaY", delta.y),
  ] {
    extras.push((key, HostArgument::Number(f64::from(value))));
  }
  extras.push(("isDragging", HostArgument::Boolean(false)));
}

fn push_detail_extras<'a>(detail: &'a ComponentDetail, extras: &mut EventExtras<'a>) {
  let unit = |offset: u32| HostArgument::Number(f64::from(offset));
  let optional = |key, value: &'a Option<String>| {
    value
      .as_deref()
      .map(|value| (key, HostArgument::String(value)))
  };
  match detail {
    ComponentDetail::Id { id } => extras.extend(optional("id", id)),
    ComponentDetail::UrlContent {
      url,
      content,
      content_id,
    } => {
      extras.extend([
        ("url", HostArgument::String(url)),
        ("content", HostArgument::String(content)),
      ]);
      extras.extend(optional("contentId", content_id));
    }
    ComponentDetail::Url { url, content_id } => {
      extras.push(("url", HostArgument::String(url)));
      extras.extend(optional("contentId", content_id));
    }
    ComponentDetail::Value { value } => extras.push(("value", HostArgument::String(value))),
    ComponentDetail::Input {
      value,
      selection,
      is_composing,
    } => {
      let length: usize = value.chars().map(char::len_utf16).sum();
      #[expect(
        clippy::cast_precision_loss,
        reason = "a field's length, far inside an f64's integers"
      )]
      let length = length as f64;
      extras.extend([
        ("value", HostArgument::String(value)),
        ("textLength", HostArgument::Number(length)),
        ("cursor", unit(selection.start)),
        ("isComposing", HostArgument::Boolean(*is_composing)),
        ("selectionStart", unit(selection.start)),
        ("selectionEnd", unit(selection.end)),
      ]);
    }
    ComponentDetail::Selection { selection } => extras.extend([
      ("selectionStart", unit(selection.start)),
      ("selectionEnd", unit(selection.end)),
    ]),
    ComponentDetail::Error { code, message } => extras.extend([
      ("errorCode", HostArgument::Number(f64::from(*code))),
      ("errorMsg", HostArgument::String(message)),
    ]),
    ComponentDetail::Fields(fields) => {
      extras.extend(fields.iter().map(|&(key, field)| {
        let value = match field {
          Field::Number(number) => HostArgument::Number(number),
          Field::Bool(flag) => HostArgument::Boolean(flag),
        };
        (key, value)
      }));
    }
    ComponentDetail::TextSelection { range, forward } => {
      let (start, end) = range.as_ref().map_or(
        (HostArgument::Number(-1.0), HostArgument::Number(-1.0)),
        |range| (unit(range.start), unit(range.end)),
      );
      let direction = if *forward { "forward" } else { "backward" };
      extras.extend([
        ("start", start),
        ("end", end),
        ("direction", HostArgument::String(direction)),
      ]);
    }
  }
}

pub(crate) fn text_lines_json(lines: &[TextLineReport]) -> String {
  let mut text = String::with_capacity(2 + lines.len() * 12);
  text.push('[');
  for (index, line) in lines.iter().enumerate() {
    if index > 0 {
      text.push(',');
    }
    let _ = write!(text, "{},{},{}", line.start, line.end, line.ellipsis_count);
  }
  text.push(']');
  text
}

fn push_text_layout_extras<'a>(
  line_count: usize,
  lines: &'a str,
  width: f32,
  height: f32,
  extras: &mut EventExtras<'a>,
) {
  #[expect(
    clippy::cast_precision_loss,
    reason = "a paragraph's line count, far inside an f64's integers"
  )]
  let count = line_count as f64;
  extras.extend([
    ("lineCount", HostArgument::Number(count)),
    ("lines", HostArgument::String(lines)),
    ("width", HostArgument::Number(f64::from(width))),
    ("height", HostArgument::Number(f64::from(height))),
  ]);
}

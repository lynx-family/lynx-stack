// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A stable text form of a flush, one line per op.
//!
//! Snapshot tests of the op generator compare this text rather than bytes:
//! the string numbering of a flush depends on the order strings were first
//! seen, which a snapshot should not pin, and a line per op makes a diff name
//! the op that changed. Numbers use Rust's shortest round-trip formatting and
//! strings are escaped with `{:?}`, so the text is identical on every
//! platform. A malformed buffer dumps the ops before the fault and then an
//! `error` line.

use std::fmt::Write;

use super::{Edges, LineEnd, NONE, Op, OpReader};

fn edges(out: &mut String, label: &str, e: Edges) {
  let _ = write!(
    out,
    " {label}={},{},{},{}",
    e.top, e.right, e.bottom, e.left
  );
}

fn id(out: &mut String, id: Option<u32>) {
  match id {
    Some(id) => {
      let _ = write!(out, "{id}");
    }
    None => out.push_str("none"),
  }
}

fn node(id: u32) -> String {
  if id == NONE {
    "view".to_owned()
  } else {
    id.to_string()
  }
}

fn text(out: &mut String, label: &str, text: Option<&str>) {
  let _ = match text {
    Some(text) => write!(out, " {label}{text:?}"),
    None => write!(out, " {label}none"),
  };
}

fn field_or_animations_line(out: &mut String, op: &Op<'_>) {
  let _ = match op {
    Op::SetFieldValue {
      id,
      basis,
      value,
      selection,
    } => write!(
      out,
      "set-field-value {id} {value:?} {}..{} version={} seen={}",
      selection.start, selection.end, basis.version, basis.seen
    ),
    Op::SetFieldSelection {
      id,
      basis,
      selection,
    } => write!(
      out,
      "set-field-selection {id} {}..{} version={} seen={}",
      selection.start, selection.end, basis.version, basis.seen
    ),
    Op::SetAnimations { id, effects } => {
      let _ = write!(out, "set-animations {id}");
      for effect in effects {
        let _ = write!(out, " | {effect}");
      }
      Ok(())
    }
    Op::SetFieldFocus { id, focused } => write!(out, "set-field-focus {id} {focused}"),
    _ => Ok(()),
  };
}

fn text_line(out: &mut String, op: Op<'_>) {
  match op {
    Op::SetText { id: host, lines } => {
      let _ = write!(out, "set-text {host}");
      for text_line in lines {
        let _ = write!(out, " | baseline={}", text_line.baseline);
        if let Some(height) = text_line.height {
          let _ = write!(out, " height={height}");
        }
        for run in text_line.runs {
          let _ = write!(
            out,
            " [x={} w={} {:?} style={:?}",
            run.x, run.width, run.text, run.style
          );
          if let Some(height) = run.content_height {
            let _ = write!(out, " content={height} in=");
            id(out, run.inline);
          }
          out.push(']');
        }
      }
    }
    Op::SetLooseText {
      id: host,
      text,
      ends,
    } => {
      let _ = write!(out, "set-loose-text {host} {text:?}");
      for LineEnd { at, held, breaks } in ends {
        let _ = write!(out, " [at={at} held={held} breaks={breaks}]");
      }
    }
    _ => {}
  }
}

fn line(out: &mut String, op: Op<'_>) {
  let _ = match op {
    Op::Create { id, kind } => write!(out, "create {id} {}", kind.name()),
    Op::Insert {
      parent,
      child,
      before,
    } => {
      let _ = write!(out, "insert {} {child} before=", node(parent));
      id(out, before);
      Ok(())
    }
    Op::Remove { parent, child } => write!(out, "remove {} {child}", node(parent)),
    Op::Destroy { id } => write!(out, "destroy {id}"),
    Op::SetAttribute { id, name, value } => {
      write!(out, "set-attribute {id} {name:?} {value:?}")
    }
    Op::RemoveAttribute { id, name } => write!(out, "remove-attribute {id} {name:?}"),
    Op::SetStyle {
      id,
      property,
      value,
    } => write!(out, "set-style {id} {property:?} {value:?}"),
    Op::RemoveStyle { id, property } => write!(out, "remove-style {id} {property:?}"),
    Op::SetLayout {
      id,
      layout,
      placement,
    } => {
      let _ = write!(
        out,
        "set-layout {id} x={} y={} w={} h={}",
        layout.x, layout.y, layout.width, layout.height
      );
      edges(out, "padding", layout.padding);
      edges(out, "border", layout.border);
      if placement.fixed {
        out.push_str(" fixed");
      }
      if placement.contained {
        out.push_str(" contained");
      }
      if let Some((width, height)) = placement.scroll_extent {
        let _ = write!(out, " extent={width},{height}");
      }
      Ok(())
    }
    op @ (Op::SetText { .. } | Op::SetLooseText { .. }) => {
      text_line(out, op);
      Ok(())
    }
    Op::EnableEvent { id, name } => write!(out, "enable-event {} {name:?}", node(id)),
    Op::DisableEvent { id, name } => write!(out, "disable-event {} {name:?}", node(id)),
    Op::SetRoot { id } => write!(out, "set-root {id}"),
    Op::Finish { flags } => write!(out, "finish {flags}"),
    Op::Scroll(op) => write!(out, "{op}"),
    Op::SetInline { id, parent } => write!(out, "set-inline {id} {parent}"),
    Op::LoadPicture { source, request } => {
      let _ = write!(out, "load-picture {source:?}");
      text(out, "markup=", request.markup);
      text(out, "crossorigin=", request.crossorigin);
      text(out, "referrerpolicy=", request.referrerpolicy);
      Ok(())
    }
    Op::ForgetPicture { source } => write!(out, "forget-picture {source:?}"),
    Op::SetPicture { id, source } => {
      let _ = write!(out, "set-picture {id}");
      text(out, "", source);
      Ok(())
    }
    Op::SetParameter { id, name, value } => {
      let _ = write!(out, "set-parameter {id} {name:?}");
      text(out, "", value);
      Ok(())
    }
    other => {
      field_or_animations_line(out, &other);
      Ok(())
    }
  };
  out.push('\n');
}

#[must_use]
pub(crate) fn dump(buffer: &[u8]) -> String {
  let mut out = String::new();
  let reader = match OpReader::new(buffer) {
    Ok(reader) => reader,
    Err(error) => {
      let _ = writeln!(out, "error {error}");
      return out;
    }
  };
  let _ = writeln!(out, "flush {}", reader.sequence());
  for op in reader.ops() {
    match op {
      Ok(op) => line(&mut out, op),
      Err(error) => {
        let _ = writeln!(out, "error {error}");
        break;
      }
    }
  }
  out
}

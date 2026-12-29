// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The UI methods every element has, whatever its kind: the base set the
//! runtime's `callElementMethod` falls back to when the element's own kind
//! answers [`MethodOutcome::NotFound`].
//!
//! A kind's own method of the same name is asked first and wins, as a
//! subclass method shadows the base's. No kind answers `boundingClientRect`,
//! and none may: it is the same method on every element, as web-core answers
//! it ahead of the element. `focus` and `blur` succeed on every element, as
//! web-core calls HTML's `focus()`/`blur()` on every element; only a
//! focusable editing host changes state. `takeScreenshot` is not built: it
//! needs the pixels of the element, which the engine does not have.
//!
//! [`method_answer`] is what the runtime's `callElementMethod` returns: the
//! status code, or a record of the code and the method's fields.

use crate::link::scroll::{
  ScrollBehavior, ScrollIntoViewContainer, ScrollIntoViewOptions, ScrollLogicalPosition,
};
use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, Vector2D};
use crate::lynx::page::record::write_record_field;
use crate::lynx::page::value::HostValue;
use serde_json::{Map, Value};

use super::scroll_container::{clamp_to_range, object};
use super::{InvalidParams, LynxDocument};

pub fn invoke_ui_method(
  document: &mut LynxDocument,
  element: NodeId,
  call: MethodCall<'_>,
) -> MethodOutcome {
  match document.invoke_element_method(element, call) {
    MethodOutcome::NotFound => invoke_base_method(document, element, call),
    outcome => outcome,
  }
}

const SUCCESS: f64 = 0.0;
const METHOD_NOT_FOUND: f64 = 3.0;
const PARAM_INVALID: f64 = 4.0;
const INVALID_STATE_ERROR: f64 = 7.0;
const OPERATION_ERROR: f64 = 8.0;

#[must_use]
pub fn method_answer(outcome: MethodOutcome) -> HostValue {
  HostValue::Number(match outcome {
    MethodOutcome::NotFound => METHOD_NOT_FOUND,
    MethodOutcome::Done => SUCCESS,
    MethodOutcome::Failed(MethodError::InvalidParams) => PARAM_INVALID,
    MethodOutcome::Failed(MethodError::InvalidState) => INVALID_STATE_ERROR,
    MethodOutcome::Failed(MethodError::Operation) => OPERATION_ERROR,
    MethodOutcome::Data(fields) => {
      let mut record = String::with_capacity(fields.len() + 2);
      write_record_field(&mut record, "0");
      record.push_str(&fields);
      return HostValue::String(record);
    }
  })
}

fn invoke_base_method(
  document: &mut LynxDocument,
  element: NodeId,
  call: MethodCall<'_>,
) -> MethodOutcome {
  match call.name {
    "boundingClientRect" => MethodOutcome::Data(bounding_client_rect(document, element)),
    "scrollIntoView" => match scroll_into_view(document, element, call.params) {
      Ok(true) => MethodOutcome::Done,
      Ok(false) => MethodOutcome::Failed(MethodError::Operation),
      Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
    },
    "scrollTo" | "scrollBy" => {
      let method = if call.name == "scrollTo" {
        ScrollMethod::To
      } else {
        ScrollMethod::By
      };
      match scroll_with_options(document, element, call.params, method) {
        Ok(()) => MethodOutcome::Done,
        Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
      }
    }
    "focus" => {
      document.focus(element);
      MethodOutcome::Done
    }
    "blur" => {
      if document.focused() == Some(element) {
        document.blur();
      }
      MethodOutcome::Done
    }
    _ => MethodOutcome::NotFound,
  }
}

fn bounding_client_rect(document: &LynxDocument, element: NodeId) -> String {
  let rect = document
    .bounding_client_rect(element)
    .unwrap_or_else(crate::link::Rect::zero);
  let mut record = String::new();
  for value in [
    rect.origin.x,
    rect.origin.y,
    rect.size.width,
    rect.size.height,
  ] {
    write_record_field(&mut record, &value.to_string());
  }
  record
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScrollMethod {
  To,
  By,
}

fn scroll_with_options(
  document: &mut LynxDocument,
  element: NodeId,
  params: &str,
  method: ScrollMethod,
) -> Result<(), InvalidParams> {
  let options = match serde_json::from_str(params) {
    Ok(Value::Object(options)) => options,
    Ok(Value::Null | Value::Array(_)) => Map::new(),
    _ => return Err(InvalidParams),
  };
  let behavior = match options.get("behavior") {
    None => ScrollBehavior::Instant,
    Some(value) => match value.as_str() {
      Some("auto" | "instant") => ScrollBehavior::Instant,
      Some("smooth") => ScrollBehavior::Smooth,
      _ => return Err(InvalidParams),
    },
  };
  if document.bounding_client_rect(element).is_none() {
    return Ok(());
  }
  let Some(scroll_box) = document.scroll_box(element) else {
    return Ok(());
  };
  let current = scroll_box.offset;
  let axis = |key: &str, current: f32| {
    let value = options.get(key).map(unrestricted_double);
    match method {
      ScrollMethod::To => value.unwrap_or_else(|| f64::from(current)),
      ScrollMethod::By => f64::from(current) + value.unwrap_or(0.0),
    }
  };
  let max = scroll_box.max_offset();
  let target = Vector2D::new(
    clamp_to_range(axis("left", current.x), max.x),
    clamp_to_range(axis("top", current.y), max.y),
  );
  if target != current || document.is_scroll_moving(element) {
    document.scroll_to_with(element, target, behavior);
  }
  Ok(())
}

fn unrestricted_double(value: &Value) -> f64 {
  let number = match value {
    Value::Number(number) => number.as_f64().unwrap_or(0.0),
    Value::Bool(value) => f64::from(u8::from(*value)),
    Value::String(text) => {
      let text = text.trim();
      if text.is_empty() {
        0.0
      } else {
        text.parse().unwrap_or(f64::NAN)
      }
    }
    Value::Null | Value::Array(_) | Value::Object(_) => 0.0,
  };
  if number.is_finite() { number } else { 0.0 }
}

pub(super) fn scroll_into_view(
  document: &mut LynxDocument,
  element: NodeId,
  params: &str,
) -> Result<bool, InvalidParams> {
  let params = object(params)?;
  let Some(Value::Object(options)) = params.get("scrollIntoViewOptions") else {
    return Err(InvalidParams);
  };
  let behavior = if options.get("behavior").and_then(Value::as_str) == Some("smooth") {
    ScrollBehavior::Smooth
  } else {
    ScrollBehavior::Instant
  };
  let options = ScrollIntoViewOptions {
    behavior,
    block: logical_position(options, "block", ScrollLogicalPosition::Start),
    inline: logical_position(options, "inline", ScrollLogicalPosition::Nearest),
    container: ScrollIntoViewContainer::Nearest,
  };
  Ok(document.scroll_into_view(element, options))
}

fn logical_position(
  options: &Map<String, Value>,
  key: &str,
  default: ScrollLogicalPosition,
) -> ScrollLogicalPosition {
  match options.get(key) {
    None => default,
    Some(value) => match value.as_str() {
      Some("center") => ScrollLogicalPosition::Center,
      Some("end") => ScrollLogicalPosition::End,
      Some("nearest") => ScrollLogicalPosition::Nearest,
      _ => ScrollLogicalPosition::Start,
    },
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::scroll::ScrollBehavior;
  use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, Vector2D};
  use crate::lynx::page::record::write_record_field;
  use crate::lynx::page::value::HostValue;

  use super::super::LynxDocument;
  use super::super::scroll_container::SCROLL_VIEW_TAG;
  use super::super::test_support::{child, document, element_under};
  use super::{invoke_base_method, invoke_ui_method, method_answer};

  fn call(document: &mut LynxDocument, element: NodeId, name: &str, params: &str) -> MethodOutcome {
    invoke_ui_method(document, element, MethodCall { name, params })
  }

  fn scroller() -> (LynxDocument, NodeId, Vec<NodeId>) {
    let mut document = document();
    let view = child(
      &mut document,
      SCROLL_VIEW_TAG,
      "width: 100px; height: 100px; flex-shrink: 0",
    );
    let items = (0..10)
      .map(|_| {
        element_under(
          &mut document,
          view,
          "view",
          "width: 100px; height: 50px; flex-shrink: 0",
        )
      })
      .collect();
    document.layout();
    (document, view, items)
  }

  fn options(fields: &str) -> String {
    format!(r#"{{"scrollIntoViewOptions":{{{fields}}}}}"#)
  }

  #[test]
  fn a_view_scrolls_to_block_start_by_default() {
    let (mut document, view, items) = scroller();
    assert_eq!(
      call(&mut document, items[4], "scrollIntoView", &options("")),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(view), Vector2D::new(0.0, 200.0));
    assert!(document.requested_scroll(view).is_some());
  }

  #[test]
  fn block_end_and_center_place_the_view() {
    for (block, expected) in [
      ("end", 150.0),
      ("center", 175.0),
      ("start", 200.0),
      ("nearest", 150.0),
      ("bogus", 200.0),
    ] {
      let (mut document, view, items) = scroller();
      let params = options(&format!(r#""block":"{block}""#));
      assert_eq!(
        call(&mut document, items[4], "scrollIntoView", &params),
        MethodOutcome::Done,
        "{block}"
      );
      assert_eq!(
        document.scroll_offset(view),
        Vector2D::new(0.0, expected),
        "{block}"
      );
    }
  }

  #[test]
  fn smooth_records_a_request_and_leaves_the_document_offset() {
    for behavior in ["auto", "instant", "none"] {
      let (mut document, view, items) = scroller();
      let params = options(&format!(r#""behavior":"{behavior}""#));
      call(&mut document, items[4], "scrollIntoView", &params);
      assert_eq!(
        document.scroll_offset(view),
        Vector2D::new(0.0, 200.0),
        "{behavior} is instant"
      );
    }
    let (mut document, view, items) = scroller();
    let params = options(r#""behavior":"smooth""#);
    assert_eq!(
      call(&mut document, items[4], "scrollIntoView", &params),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(view), Vector2D::zero());
    assert!(document.requested_scroll(view).is_some());
    document.layout_with_relevance();
    let (target, behavior) = carried(&mut document, view).expect("the request stands");
    assert_eq!(target, Vector2D::new(0.0, 200.0));
    assert_eq!(behavior, ScrollBehavior::Smooth);
  }

  fn nested() -> (LynxDocument, NodeId, NodeId, NodeId) {
    let mut document = document();
    let square = "width: 100px; height: 100px; flex-shrink: 0";
    let spacer = "width: 100px; height: 300px; flex-shrink: 0";
    let outer = child(&mut document, SCROLL_VIEW_TAG, square);
    element_under(&mut document, outer, "view", spacer);
    let inner = element_under(&mut document, outer, SCROLL_VIEW_TAG, square);
    element_under(&mut document, outer, "view", spacer);
    element_under(&mut document, inner, "view", spacer);
    let target = element_under(
      &mut document,
      inner,
      "view",
      "width: 100px; height: 50px; flex-shrink: 0",
    );
    element_under(&mut document, inner, "view", spacer);
    document.layout();
    (document, outer, inner, target)
  }

  #[test]
  fn only_the_nearest_of_two_nested_scroll_views_moves() {
    let (mut document, outer, inner, target) = nested();
    assert_eq!(
      call(&mut document, target, "scrollIntoView", &options("")),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(inner), Vector2D::new(0.0, 300.0));
    assert_eq!(document.scroll_offset(outer), Vector2D::zero());
    assert_eq!(document.requested_scroll(outer), None);
  }

  #[test]
  fn a_scroll_view_is_scrolled_into_its_own_scroller() {
    let (mut document, outer, inner, _) = nested();
    assert_eq!(
      call(&mut document, inner, "scrollIntoView", &options("")),
      MethodOutcome::Done,
      "the method is on every element, a scroll-view included"
    );
    assert_eq!(document.scroll_offset(outer), Vector2D::new(0.0, 300.0));
    assert_eq!(document.scroll_offset(inner), Vector2D::zero());
  }

  #[test]
  fn missing_options_are_invalid_params() {
    for params in [
      "{}",
      r#"{"scrollIntoViewOptions":null}"#,
      r#"{"scrollIntoViewOptions":"start"}"#,
      "[]",
      "null",
      "not json",
    ] {
      let (mut document, view, items) = scroller();
      assert_eq!(
        call(&mut document, items[4], "scrollIntoView", params),
        MethodOutcome::Failed(MethodError::InvalidParams),
        "{params}"
      );
      assert_eq!(document.scroll_offset(view), Vector2D::zero(), "{params}");
      assert_eq!(document.requested_scroll(view), None, "{params}");
    }
  }

  #[test]
  fn no_scroller_above_is_an_operation_error() {
    let mut document = document();
    let view = child(&mut document, "view", "width: 10px; height: 10px");
    document.layout();
    assert_eq!(
      call(&mut document, view, "scrollIntoView", &options("")),
      MethodOutcome::Failed(MethodError::Operation)
    );
    let page = document.document_element().id();
    assert_eq!(
      call(&mut document, page, "scrollIntoView", &options("")),
      MethodOutcome::Failed(MethodError::Operation)
    );
  }

  fn editable() -> (LynxDocument, NodeId, NodeId) {
    let mut document = document();
    let host = child(&mut document, "view", "width: 100px; height: 20px");
    document.set_attribute(host, "contenteditable", "");
    let other = child(&mut document, "view", "width: 100px; height: 20px");
    document.set_attribute(other, "contenteditable", "");
    document.layout();
    (document, host, other)
  }

  #[test]
  fn focus_and_blur_on_a_plain_view_are_done_and_focus_nothing() {
    let mut document = document();
    let view = child(&mut document, "view", "width: 10px; height: 10px");
    document.layout();
    for name in ["focus", "blur"] {
      assert_eq!(
        call(&mut document, view, name, "{}"),
        MethodOutcome::Done,
        "{name}"
      );
      assert_eq!(document.focused(), None, "{name}");
      assert!(!document.has_focus_events(), "{name}");
    }
  }

  #[test]
  fn focus_on_an_editing_host_focuses_it() {
    let (mut document, host, _) = editable();
    assert_eq!(
      call(&mut document, host, "focus", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.focused(), Some(host));
    assert!(document.has_focus_events());
  }

  #[test]
  fn blur_blurs_only_the_focused_element() {
    let (mut document, host, other) = editable();
    call(&mut document, host, "focus", "{}");
    document.take_focus_events();
    assert_eq!(
      call(&mut document, other, "blur", "{}"),
      MethodOutcome::Done
    );
    assert_eq!(document.focused(), Some(host));
    assert!(!document.has_focus_events());
    assert_eq!(call(&mut document, host, "blur", "{}"), MethodOutcome::Done);
    assert_eq!(document.focused(), None);
    assert!(document.has_focus_events());
  }

  #[test]
  fn take_screenshot_is_not_found() {
    let (mut document, _, items) = scroller();
    assert_eq!(
      invoke_base_method(
        &mut document,
        items[0],
        MethodCall {
          name: "takeScreenshot",
          params: "{}"
        }
      ),
      MethodOutcome::NotFound
    );
  }

  fn overflowing() -> (LynxDocument, NodeId) {
    let mut document = document();
    let view = child(
      &mut document,
      "view",
      "width: 100px; height: 100px; overflow: scroll; flex-shrink: 0",
    );
    element_under(
      &mut document,
      view,
      "view",
      "width: 250px; height: 300px; flex-shrink: 0",
    );
    document.layout();
    (document, view)
  }

  fn carried(document: &mut LynxDocument, view: NodeId) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    document.layout_with_relevance();
    document.requested_scroll(view)
  }

  #[test]
  fn the_layout_these_tests_assume() {
    let (document, view) = overflowing();
    let scroll_box = document.scroll_box(view).expect("a scroll container");
    assert_eq!(scroll_box.max_offset(), Vector2D::new(150.0, 200.0));
  }

  #[test]
  fn scroll_to_moves_to_the_given_offset_at_once() {
    let (mut document, view) = overflowing();
    assert_eq!(
      call(&mut document, view, "scrollTo", r#"{"top":50}"#),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(view), Vector2D::new(0.0, 50.0));
    let (target, behavior) = carried(&mut document, view).expect("the frame carries the request");
    assert_eq!(target, Vector2D::new(0.0, 50.0));
    assert_eq!(behavior, ScrollBehavior::Instant);
  }

  #[test]
  fn scroll_to_keeps_an_axis_without_a_member() {
    let (mut document, view) = overflowing();
    call(&mut document, view, "scrollTo", r#"{"left":30,"top":40}"#);
    call(&mut document, view, "scrollTo", r#"{"top":10}"#);
    assert_eq!(document.scroll_offset(view), Vector2D::new(30.0, 10.0));
  }

  #[test]
  fn smooth_records_a_request_and_leaves_the_offset() {
    let (mut document, view) = overflowing();
    assert_eq!(
      call(
        &mut document,
        view,
        "scrollTo",
        r#"{"left":10,"top":20,"behavior":"smooth"}"#
      ),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(view), Vector2D::zero());
    let (target, behavior) = carried(&mut document, view).expect("the frame carries the request");
    assert_eq!(target, Vector2D::new(10.0, 20.0));
    assert_eq!(behavior, ScrollBehavior::Smooth);
  }

  #[test]
  fn auto_and_instant_behaviors_are_instant() {
    for behavior in ["auto", "instant"] {
      let (mut document, view) = overflowing();
      let params = format!(r#"{{"top":20,"behavior":"{behavior}"}}"#);
      call(&mut document, view, "scrollTo", &params);
      assert_eq!(
        document.scroll_offset(view),
        Vector2D::new(0.0, 20.0),
        "{behavior}"
      );
      let (_, requested) = carried(&mut document, view).expect("the frame carries the request");
      assert_eq!(requested, ScrollBehavior::Instant, "{behavior}");
    }
  }

  #[test]
  fn an_unknown_behavior_is_invalid_params_and_moves_nothing() {
    for behavior in [r#""bogus""#, r#""Smooth""#, "null", "1", "true", "{}"] {
      let params = format!(r#"{{"top":20,"behavior":{behavior}}}"#);
      let (mut document, view) = overflowing();
      for name in ["scrollTo", "scrollBy"] {
        assert_eq!(
          call(&mut document, view, name, &params),
          MethodOutcome::Failed(MethodError::InvalidParams),
          "{name} {behavior}"
        );
      }
      assert_eq!(document.scroll_offset(view), Vector2D::zero(), "{behavior}");
      assert_eq!(document.requested_scroll(view), None, "{behavior}");
    }
  }

  #[test]
  fn params_that_are_no_dictionary_are_invalid_params() {
    for params in ["5", r#""top""#, "true", "not json"] {
      let (mut document, view) = overflowing();
      for name in ["scrollTo", "scrollBy"] {
        assert_eq!(
          call(&mut document, view, name, params),
          MethodOutcome::Failed(MethodError::InvalidParams),
          "{name} {params}"
        );
      }
      assert_eq!(document.scroll_offset(view), Vector2D::zero(), "{params}");
      assert_eq!(document.requested_scroll(view), None, "{params}");
    }
  }

  #[test]
  fn scroll_to_clamps_to_the_range() {
    let (mut document, view) = overflowing();
    call(&mut document, view, "scrollTo", r#"{"left":-5,"top":1e9}"#);
    assert_eq!(document.scroll_offset(view), Vector2D::new(0.0, 200.0));
    call(
      &mut document,
      view,
      "scrollTo",
      r#"{"left":1e308,"top":-1e308}"#,
    );
    assert_eq!(document.scroll_offset(view), Vector2D::new(150.0, 0.0));
  }

  #[test]
  fn params_without_members_move_nothing() {
    for params in ["{}", "null", "[]"] {
      let (mut document, view) = overflowing();
      for name in ["scrollTo", "scrollBy"] {
        assert_eq!(
          call(&mut document, view, name, params),
          MethodOutcome::Done,
          "{name} {params}"
        );
      }
      assert_eq!(document.scroll_offset(view), Vector2D::zero(), "{params}");
      assert_eq!(document.requested_scroll(view), None, "{params}");
    }
  }

  #[test]
  fn a_value_that_is_no_number_reads_as_webidl_converts_it() {
    for (top, expected) in [
      (r#""abc""#, 0.0),
      ("null", 0.0),
      (r#""""#, 0.0),
      (r#"" 60 ""#, 60.0),
      (r#""Infinity""#, 0.0),
      (r#""1e1""#, 10.0),
      ("true", 1.0),
      ("false", 0.0),
      ("[70]", 0.0),
      ("{}", 0.0),
    ] {
      let (mut document, view) = overflowing();
      call(&mut document, view, "scrollTo", r#"{"top":50}"#);
      let params = format!(r#"{{"top":{top}}}"#);
      assert_eq!(
        call(&mut document, view, "scrollTo", &params),
        MethodOutcome::Done,
        "{top}"
      );
      assert_eq!(
        document.scroll_offset(view),
        Vector2D::new(0.0, expected),
        "{top}"
      );
    }
  }

  #[test]
  fn scroll_by_adds_to_the_current_offset() {
    let (mut document, view) = overflowing();
    for _ in 0..2 {
      assert_eq!(
        call(&mut document, view, "scrollBy", r#"{"top":30}"#),
        MethodOutcome::Done
      );
    }
    assert_eq!(document.scroll_offset(view), Vector2D::new(0.0, 60.0));
    call(&mut document, view, "scrollBy", r#"{"left":20,"top":-100}"#);
    assert_eq!(document.scroll_offset(view), Vector2D::new(20.0, 0.0));
    call(&mut document, view, "scrollBy", r#"{"left":1000}"#);
    assert_eq!(document.scroll_offset(view), Vector2D::new(150.0, 0.0));
    call(&mut document, view, "scrollBy", "{}");
    assert_eq!(document.scroll_offset(view), Vector2D::new(150.0, 0.0));
  }

  #[test]
  fn a_box_that_cannot_scroll_does_nothing() {
    let mut document = document();
    let plain = child(&mut document, "view", "width: 100px; height: 100px");
    element_under(&mut document, plain, "view", "width: 100px; height: 300px");
    let hidden = child(
      &mut document,
      "view",
      "display: none; width: 100px; height: 100px; overflow: scroll",
    );
    element_under(&mut document, hidden, "view", "width: 100px; height: 300px");
    document.layout();
    for view in [plain, hidden] {
      for name in ["scrollTo", "scrollBy"] {
        assert_eq!(
          call(
            &mut document,
            view,
            name,
            r#"{"top":50,"behavior":"smooth"}"#
          ),
          MethodOutcome::Done,
          "{name}"
        );
        assert_eq!(document.scroll_offset(view), Vector2D::zero(), "{name}");
        assert_eq!(document.requested_scroll(view), None, "{name}");
        assert_eq!(
          call(&mut document, view, name, r#"{"behavior":"bogus"}"#),
          MethodOutcome::Failed(MethodError::InvalidParams),
          "the params convert before the box is looked at: {name}"
        );
        assert_eq!(
          call(&mut document, view, name, "5"),
          MethodOutcome::Failed(MethodError::InvalidParams),
          "{name}"
        );
      }
    }
  }

  #[test]
  fn a_scroll_view_keeps_its_own_scroll_to() {
    let (mut document, view, _) = scroller();
    assert_eq!(
      call(&mut document, view, "scrollTo", r#"{"index":2}"#),
      MethodOutcome::Done
    );
    assert_eq!(document.scroll_offset(view), Vector2D::new(0.0, 100.0));
    assert_eq!(
      call(&mut document, view, "scrollTo", r#"{"top":50}"#),
      MethodOutcome::Done,
      "the kind's scrollTo reads no `top`: its missing `offset` is 0"
    );
    assert_eq!(document.scroll_offset(view), Vector2D::zero());
    assert_eq!(
      call(&mut document, view, "scrollBy", r#"{"top":50}"#),
      MethodOutcome::Failed(MethodError::InvalidParams),
      "the kind's scrollBy wants a numeric `offset`"
    );
  }

  #[test]
  fn bounding_client_rect_answers_the_four_fields() {
    let mut document = document();
    let view = child(
      &mut document,
      "view",
      "width: 40px; height: 30px; margin-left: 5px; margin-top: 7px",
    );
    let hidden = child(&mut document, "view", "display: none");
    document.layout();
    assert_eq!(
      call(&mut document, view, "boundingClientRect", ""),
      MethodOutcome::Data("1:51:72:402:30".to_owned())
    );
    assert_eq!(
      call(&mut document, hidden, "boundingClientRect", ""),
      MethodOutcome::Data("1:01:01:01:0".to_owned()),
      "an element with no box answers zeros"
    );
  }

  #[test]
  fn a_kind_with_methods_leaves_bounding_client_rect_to_the_base_set() {
    let (mut document, view, _) = scroller();
    let call_rect = MethodCall {
      name: "boundingClientRect",
      params: "",
    };
    assert_eq!(
      document.invoke_element_method(view, call_rect),
      MethodOutcome::NotFound
    );
    assert_eq!(
      call(&mut document, view, "boundingClientRect", ""),
      MethodOutcome::Data("1:01:03:1003:100".to_owned())
    );
  }

  #[test]
  fn a_method_outcome_answers_its_status_code_or_a_record() {
    let number = |outcome| match method_answer(outcome) {
      HostValue::Number(code) => code,
      HostValue::String(record) => panic!("a status code, not {record:?}"),
    };
    assert_eq!(number(MethodOutcome::NotFound), 3.0);
    assert_eq!(number(MethodOutcome::Done), 0.0);
    assert_eq!(
      number(MethodOutcome::Failed(MethodError::InvalidParams)),
      4.0
    );
    assert_eq!(
      number(MethodOutcome::Failed(MethodError::InvalidState)),
      7.0
    );
    assert_eq!(number(MethodOutcome::Failed(MethodError::Operation)), 8.0);

    let mut fields = String::new();
    write_record_field(&mut fields, "a,b");
    write_record_field(&mut fields, "\u{1F600}");
    match method_answer(MethodOutcome::Data(fields)) {
      HostValue::String(record) => assert_eq!(record, "1:03:a,b2:\u{1F600}"),
      HostValue::Number(code) => panic!("a record, not {code}"),
    }
  }
}

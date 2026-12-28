// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `viewpager` and `viewpager-item` tags: a row of pages, each one
//! scrollport wide, that the user swipes through one page at a time, the
//! `selectTab` UI method, and the pager's events.
//!
//! Everything the user can see is a UA sheet over machinery the engine
//! already has: the pager is a horizontal scroll container that snaps
//! `mandatory`, and the engine's snapping, or the browser's where that
//! scrolls, does the paging. Translated from web-elements'
//! `x-viewpager-ng.css` with its shadow tree dropped: the authored pager is
//! the scroll container and lays its items out itself, the way [`super::list`]'s authored `list` is its own grid. Native's two tag
//! names and web-core's two `-ng` names all reach it, so each rule names both
//! spellings of its tag.
//!
//! The pages always form one row, as in both references, and cards rely on it
//! while styling the pager as a column. With no shadow box the only place left
//! to keep the row is the cascade, so the main axis, `flex-wrap` and the
//! item's `position: relative` are pinned with UA `!important`: each is a
//! structural invariant. Right-to-left paging is out of scope.
//!
//! `bounces` bounces both edges, as native does; web-core stretches the
//! leading edge only. The initial page is CSS, through
//! `scroll-initial-target`, with no component code. Because that honours each
//! new target once, it is not web-core's read-once-at-connect attribute: a
//! changed index or an inserted page turns the pager.
//!
//! The component decides its events from the pager's own `scroll`, `scrollend`
//! and touches: it reacts to W3C events, and the browser reports nothing
//! beyond them. `change` takes the page whose snap position is nearest the
//! rest offset, where web-core floors: a landing a fraction of a pixel short
//! of a page must not read as the page before it. `isDragged` is web-core's
//! touch flag, standing in for native's drag state.
//!
//! Where this deliberately leaves web-core: an item outside a pager is an
//! ordinary container, as `list-item` decides, because hiding it needs
//! `!important` on `display`, which is a default here, not an invariant; no
//! `contain: strict` from the fifth item on, a browser shortcut the engine's
//! own culling does not need; and no scrollbar hiding, since this engine
//! draws no scrollbar.

use std::cell::RefCell;
use std::rc::Rc;

use crate::link::event::ElementEvent;
use crate::link::scroll::{
  ScrollBehavior, ScrollIntoViewContainer, ScrollIntoViewOptions, ScrollLogicalPosition,
};
use crate::link::{CustomElement, MethodCall, MethodError, MethodOutcome, NodeId};
use rustc_hash::FxHashMap;
use serde_json::Value;
use smallvec::smallvec;

use super::scroll_container::{
  SCROLL_END_EVENT, SCROLL_EVENT, nearest_snap_position, rendered_scroll_box,
};
use super::touch_count::{TOUCH_CANCEL, TOUCH_END, TOUCH_START, TouchCount};
use super::{
  ComponentDetail, ComponentEvents, Field, InvalidParams, LynxDocument, element_child,
  element_child_index, element_children, is_truthy,
};

pub(super) const VIEWPAGER_TAG: &str = "viewpager";
pub(super) const X_VIEWPAGER_TAG: &str = "x-viewpager-ng";
pub(super) const VIEWPAGER_ITEM_TAG: &str = "viewpager-item";
pub(super) const X_VIEWPAGER_ITEM_TAG: &str = "x-viewpager-item-ng";

pub(super) const UA_RULES: &str = r#"
@property --viewpager-initial-index { syntax: "<integer>"; inherits: true; initial-value: -1; }
viewpager, x-viewpager-ng {
  width: 100%; height: 100%; contain: content;
  overflow-x: scroll; overflow-y: clip;
  scroll-snap-type: x mandatory;
  --viewpager-initial-index:
    attr(select-index type(<integer>), attr(initial-select-index type(<integer>), -1));
}
viewpager, x-viewpager-ng { flex-direction: row !important; linear-direction: row !important; flex-wrap: nowrap !important; }
viewpager[allow-horizontal-gesture="false"], viewpager[enable-scroll="false"],
x-viewpager-ng[allow-horizontal-gesture="false"], x-viewpager-ng[enable-scroll="false"] { overflow-x: hidden; }
viewpager[bounces]:not([bounces="false"]),
x-viewpager-ng[bounces]:not([bounces="false"]) { overscroll-behavior-x: contain-bounce; }
viewpager-item, x-viewpager-item-ng {
  width: 100%; height: 100%; contain: content; flex: 0 0 auto;
  scroll-snap-align: start; scroll-snap-stop: always;
  scroll-initial-target:
    if(style(--viewpager-initial-index: calc(sibling-index() - 1)): nearest; else: none);
}
viewpager-item, x-viewpager-item-ng { position: relative !important; }
"#;

pub(super) const OFFSET_CHANGE_EVENT: &str = "offsetchange";
pub(super) const CHANGE_EVENT: &str = "change";
pub(super) const WILL_CHANGE_EVENT: &str = "willchange";

pub(super) fn define(document: &mut LynxDocument, events: ComponentEvents) {
  let viewpager: Rc<dyn CustomElement> = Rc::new(Viewpager::new(events));
  document.define_shared(VIEWPAGER_TAG, Rc::clone(&viewpager));
  document.define_shared(X_VIEWPAGER_TAG, viewpager);
}

struct Viewpager {
  events: ComponentEvents,
  touch_count: TouchCount,
  pages: RefCell<FxHashMap<NodeId, usize>>,
}

impl Viewpager {
  fn new(events: ComponentEvents) -> Self {
    Self {
      events,
      touch_count: TouchCount::default(),
      pages: RefCell::default(),
    }
  }

  fn scrolled(&self, document: &LynxDocument, pager: NodeId) {
    if !document.has_listener(pager, OFFSET_CHANGE_EVENT) {
      return;
    }
    let Some((offset, width)) = offset_and_page_width(document, pager) else {
      return;
    };
    self.events.queue_detailed(
      pager,
      OFFSET_CHANGE_EVENT,
      ComponentDetail::Fields(smallvec![(
        "offset",
        Field::Number(f64::from(offset) / f64::from(width))
      )]),
    );
  }

  fn scroll_ended(&self, document: &LynxDocument, pager: NodeId) {
    let Some(shown) = shown_page(document, pager) else {
      return;
    };
    let changed = {
      let mut table = self.pages.borrow_mut();
      let last = table.entry(pager).or_default();
      let changed = *last != shown;
      *last = shown;
      changed
    };
    if changed && document.has_listener(pager, CHANGE_EVENT) {
      #[expect(
        clippy::cast_precision_loss,
        reason = "an element child's index, far below 2^52"
      )]
      let index = shown as f64;
      self.events.queue_detailed(
        pager,
        CHANGE_EVENT,
        ComponentDetail::Fields(smallvec![
          ("index", Field::Number(index)),
          ("isDragged", Field::Bool(self.touch_count.is_down(pager))),
        ]),
      );
    }
  }

  fn released(&self, document: &LynxDocument, pager: NodeId) {
    if !document.has_listener(pager, WILL_CHANGE_EVENT) {
      return;
    }
    let Some((offset, width)) = offset_and_page_width(document, pager) else {
      return;
    };
    self.events.queue_detailed(
      pager,
      WILL_CHANGE_EVENT,
      ComponentDetail::Fields(smallvec![(
        "index",
        Field::Number(heading_page(
          f64::from(offset) / f64::from(width),
          element_children(document, pager).count(),
        ))
      )]),
    );
  }
}

fn offset_and_page_width(document: &LynxDocument, pager: NodeId) -> Option<(f32, f32)> {
  let scroll_box = rendered_scroll_box(document, pager)?;
  let width = scroll_box.scrollport.width;
  (width > 0.0).then_some((scroll_box.offset.x, width))
}

fn heading_page(pages: f64, count: usize) -> f64 {
  #[expect(clippy::cast_precision_loss, reason = "a child count, far below 2^52")]
  let last = count as f64 - 1.0;
  (pages + 0.5).floor().min(last).max(0.0)
}

fn shown_page(document: &LynxDocument, pager: NodeId) -> Option<usize> {
  let scroll_box = rendered_scroll_box(document, pager)?;
  let positions = document.snap_positions(pager)?;
  let axis = positions.x()?;
  let nearest = nearest_snap_position(&axis, scroll_box.offset.x)?;
  element_child_index(document, pager, axis.points[nearest].area)
}

impl CustomElement for Viewpager {
  fn observed_events(&self) -> &'static [&'static str] {
    &[
      SCROLL_EVENT,
      SCROLL_END_EVENT,
      TOUCH_START,
      TOUCH_END,
      TOUCH_CANCEL,
    ]
  }

  fn connected_callback(&self, _document: &mut LynxDocument, element: NodeId) {
    self.pages.borrow_mut().insert(element, 0);
  }

  fn disconnected_callback(&self, _document: &LynxDocument, element: NodeId) {
    self.touch_count.forget(element);
  }

  fn freed(&self, element: NodeId) {
    self.pages.borrow_mut().remove(&element);
    self.touch_count.forget(element);
  }

  fn handle_event(&self, document: &mut LynxDocument, element: NodeId, event: &ElementEvent<'_>) {
    match event.type_name() {
      SCROLL_EVENT if event.target() == element => self.scrolled(document, element),
      SCROLL_END_EVENT if event.target() == element => self.scroll_ended(document, element),
      SCROLL_EVENT | SCROLL_END_EVENT => {}
      name => {
        if self.touch_count.observe(element, event) && name == TOUCH_END {
          self.released(document, element);
        }
      }
    }
  }

  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    match call.name {
      "selectTab" => match select_tab(document, element, call.params) {
        Ok(()) => MethodOutcome::Done,
        Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
      },
      _ => MethodOutcome::NotFound,
    }
  }
}

pub(super) fn select_tab(
  document: &mut LynxDocument,
  pager: NodeId,
  params: &str,
) -> Result<(), InvalidParams> {
  let params: Value = serde_json::from_str(params).map_err(|_| InvalidParams)?;
  let index = params
    .get("index")
    .and_then(Value::as_f64)
    .ok_or(InvalidParams)?
    .trunc();
  let behavior = if params.get("smooth").is_none_or(is_truthy) {
    ScrollBehavior::Smooth
  } else {
    ScrollBehavior::Instant
  };
  let page = element_child(document, pager, index).ok_or(InvalidParams)?;
  if document.scroll_box(pager).is_none() {
    return Ok(());
  }
  document.scroll_into_view(
    page,
    ScrollIntoViewOptions {
      behavior,
      block: ScrollLogicalPosition::Nearest,
      inline: ScrollLogicalPosition::Start,
      container: ScrollIntoViewContainer::Nearest,
    },
  );
  Ok(())
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::scroll::ScrollBehavior;
  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::{Display, Overflow};
  use crate::link::{NodeId, Vector2D};

  use super::super::test_support::{
    TestDocument as _, child, document, element_under, overflow, style_of, with_config,
  };
  use super::super::{LynxDocument, PageConfig};
  use super::{
    InvalidParams, VIEWPAGER_ITEM_TAG, VIEWPAGER_TAG, X_VIEWPAGER_ITEM_TAG, X_VIEWPAGER_TAG,
    select_tab,
  };

  fn is_viewpager(document: &LynxDocument, node: NodeId) -> bool {
    document
      .get(node)
      .and_then(crate::link::Node::tag_name)
      .is_some_and(|tag| tag == VIEWPAGER_TAG || tag == X_VIEWPAGER_TAG)
  }

  const SPELLINGS: [(&str, &str); 2] = [
    (VIEWPAGER_TAG, VIEWPAGER_ITEM_TAG),
    (X_VIEWPAGER_TAG, X_VIEWPAGER_ITEM_TAG),
  ];

  fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn rect(document: &LynxDocument, element: NodeId) -> (f32, f32, f32, f32) {
    let layout = document.rounded_layout(element).expect("a live element");
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn build_pager(
    document: &mut LynxDocument,
    (tag, item_tag): (&str, &str),
    style: &str,
    count: usize,
  ) -> (NodeId, Vec<NodeId>) {
    let pager = child(document, tag, style);
    let items = (0..count)
      .map(|_| element_under(document, pager, item_tag, ""))
      .collect();
    (pager, items)
  }

  #[test]
  fn a_pager_scrolls_x_snapping_mandatory_and_keeps_a_row() {
    for spelling in SPELLINGS {
      let mut document = document();
      let (pager, _) = build_pager(&mut document, spelling, "", 0);
      document.layout();

      let tag = spelling.0;
      assert!(is_viewpager(&document, pager), "{tag}");
      assert_eq!(
        overflow(&document, pager),
        (Overflow::Scroll, Overflow::Hidden),
        "the clipped y computes to `hidden` beside a scrolling x: {tag}"
      );
      for (property, expected) in [
        ("width", "100%"),
        ("height", "100%"),
        ("contain", "content"),
        ("scroll-snap-type", "x mandatory"),
        ("flex-direction", "row"),
        ("linear-direction", "row"),
        ("flex-wrap", "nowrap"),
        ("overscroll-behavior-x", "auto"),
        ("box-sizing", "border-box"),
      ] {
        assert_eq!(
          value(&document, pager, property),
          expected,
          "{tag} {property}"
        );
      }
      assert_eq!(*style_of(&document, pager).get_display(), Display::Linear);
    }
  }

  #[test]
  fn an_item_is_a_full_size_page_that_snaps_at_its_start() {
    for spelling in SPELLINGS {
      let mut document = document();
      let (_, items) = build_pager(&mut document, spelling, "", 1);
      document.layout();

      let tag = spelling.1;
      for (property, expected) in [
        ("width", "100%"),
        ("height", "100%"),
        ("contain", "content"),
        ("flex-grow", "0"),
        ("flex-shrink", "0"),
        ("flex-basis", "auto"),
        ("scroll-snap-align", "start"),
        ("scroll-snap-stop", "always"),
        ("position", "relative"),
        ("box-sizing", "border-box"),
      ] {
        assert_eq!(
          value(&document, items[0], property),
          expected,
          "{tag} {property}"
        );
      }
      assert_eq!(
        *style_of(&document, items[0]).get_display(),
        Display::Linear
      );
      assert!(!is_viewpager(&document, items[0]), "{tag}");
    }
  }

  #[test]
  fn an_item_outside_a_pager_still_generates_a_box() {
    let mut document = document();
    let item = child(&mut document, VIEWPAGER_ITEM_TAG, "");
    document.layout();
    assert_eq!(*style_of(&document, item).get_display(), Display::Linear);
  }

  #[test]
  fn pager_and_item_follow_default_display_linear_both_ways() {
    for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
      for spelling in SPELLINGS {
        let mut document = with_config(PageConfig {
          default_display_linear: linear,
          ..PageConfig::default()
        });
        let (pager, items) = build_pager(&mut document, spelling, "", 1);
        document.layout();
        assert_eq!(
          *style_of(&document, pager).get_display(),
          expected,
          "{spelling:?} linear={linear}"
        );
        assert_eq!(
          *style_of(&document, items[0]).get_display(),
          expected,
          "{spelling:?} linear={linear}"
        );
      }
    }
  }

  #[test]
  fn author_main_axis_styles_still_produce_a_row_of_pages() {
    const SIZE: &str = "width: 200px; height: 100px;";
    assert!(
      PropertyId::parse_enabled_for_all_content("linear-orientation").is_err(),
      "`linear-orientation` is dropped by the grammar, so it cannot move the axis"
    );
    let inline = [
      "display: linear;",
      "display: linear; linear-direction: column;",
      "display: linear; linear-direction: column-reverse;",
      "display: linear; linear-direction: row-reverse;",
      "display: flex; flex-direction: column;",
      "display: flex; flex-direction: column-reverse;",
      "display: flex; flex-direction: row-reverse;",
      "display: flex; flex-wrap: wrap;",
      "display: flex; flex-flow: column wrap;",
      "display: flex; flex-direction: column !important; flex-wrap: wrap !important;",
      "display: linear; linear-direction: column !important;",
      "linear-orientation: vertical;",
    ];
    let sheets = [
      ".pager { display: flex; flex-direction: column !important; }",
      ".pager { display: linear; linear-direction: column !important; }",
      ".pager { flex-flow: column wrap !important; display: flex; }",
    ];
    let cases = inline
      .iter()
      .map(|style| (format!("{SIZE} {style}"), None))
      .chain(sheets.iter().map(|sheet| (SIZE.to_owned(), Some(*sheet))));
    for (style, sheet) in cases {
      for spelling in SPELLINGS {
        let mut document = document();
        if let Some(sheet) = sheet {
          document.add_adopted_stylesheet(sheet);
        }
        let (pager, items) = build_pager(&mut document, spelling, &style, 3);
        document.add_class_name(pager, "pager");
        document.layout();
        let placed: Vec<_> = items.iter().map(|item| rect(&document, *item)).collect();
        assert_eq!(
          placed,
          [
            (0.0, 0.0, 200.0, 100.0),
            (200.0, 0.0, 200.0, 100.0),
            (400.0, 0.0, 200.0, 100.0),
          ],
          "{spelling:?} `{style}` {sheet:?}"
        );
        let scroll_box = document.scroll_box(pager).expect("a scroll container");
        assert_eq!(scroll_box.max_offset(), Vector2D::new(400.0, 0.0));
      }
    }
  }

  #[test]
  fn an_item_positioned_absolutely_stays_in_the_row() {
    for spelling in SPELLINGS {
      let mut document = document();
      document.add_adopted_stylesheet(".item { position: absolute !important; }");
      let pager = child(&mut document, spelling.0, "width: 200px; height: 100px");
      let items: Vec<_> = (0..2)
        .map(|_| {
          let item = element_under(&mut document, pager, spelling.1, "position: absolute");
          document.add_class_name(item, "item");
          item
        })
        .collect();
      document.layout();
      assert_eq!(value(&document, items[1], "position"), "relative");
      assert_eq!(rect(&document, items[0]), (0.0, 0.0, 200.0, 100.0));
      assert_eq!(rect(&document, items[1]), (200.0, 0.0, 200.0, 100.0));
    }
  }

  #[test]
  fn items_are_the_pagers_content_box() {
    for spelling in SPELLINGS {
      let mut document = document();
      let (pager, items) = build_pager(
        &mut document,
        spelling,
        "width: 300px; height: 200px; padding: 10px; border: 5px solid",
        2,
      );
      document.layout();
      assert_eq!(rect(&document, pager), (0.0, 0.0, 300.0, 200.0));
      assert_eq!(rect(&document, items[0]), (15.0, 15.0, 270.0, 170.0));
      assert_eq!(rect(&document, items[1]), (285.0, 15.0, 270.0, 170.0));
    }
  }

  #[test]
  fn enable_scroll_or_horizontal_gesture_false_leaves_only_script() {
    for attribute in ["enable-scroll", "allow-horizontal-gesture"] {
      for spelling in SPELLINGS {
        let mut document = document();
        let (pager, _) = build_pager(&mut document, spelling, "", 0);
        let (other, _) = build_pager(&mut document, spelling, "", 0);
        document.set_attribute(pager, attribute, "false");
        document.set_attribute(other, attribute, "true");
        document.layout();
        assert_eq!(
          overflow(&document, pager),
          (Overflow::Hidden, Overflow::Hidden),
          "{spelling:?} {attribute}"
        );
        assert_eq!(
          overflow(&document, other),
          (Overflow::Scroll, Overflow::Hidden),
          "{spelling:?} {attribute}=true"
        );
      }
    }
  }

  #[test]
  fn bounces_stretches_both_edges_unless_it_says_false() {
    for (attribute, expected) in [
      (None, "auto"),
      (Some(""), "contain-bounce"),
      (Some("true"), "contain-bounce"),
      (Some("false"), "auto"),
    ] {
      for spelling in SPELLINGS {
        let mut document = document();
        let (pager, _) = build_pager(&mut document, spelling, "", 0);
        if let Some(attribute) = attribute {
          document.set_attribute(pager, "bounces", attribute);
        }
        document.layout();
        assert_eq!(
          value(&document, pager, "overscroll-behavior-x"),
          expected,
          "{spelling:?} bounces={attribute:?}"
        );
        assert_eq!(value(&document, pager, "overscroll-behavior-y"), "auto");
      }
    }
  }

  fn initial_pager(
    spelling: (&str, &str),
    attributes: &[(&str, &str)],
    count: usize,
  ) -> (LynxDocument, NodeId, Vec<NodeId>) {
    let mut document = document();
    let (pager, items) = build_pager(
      &mut document,
      spelling,
      "width: 200px; height: 100px",
      count,
    );
    for (name, value) in attributes {
      document.set_attribute(pager, name, value);
    }
    (document, pager, items)
  }

  fn offset_x(document: &LynxDocument, pager: NodeId) -> f32 {
    document.scroll_offset(pager).x
  }

  fn targets(document: &LynxDocument, items: &[NodeId]) -> Vec<String> {
    items
      .iter()
      .map(|item| value(document, *item, "scroll-initial-target"))
      .collect()
  }

  fn carried(document: &mut LynxDocument, pager: NodeId) -> Option<(f32, ScrollBehavior)> {
    document.layout_with_relevance();
    document
      .requested_scroll(pager)
      .map(|(target, behavior)| (target.x, behavior))
  }

  #[test]
  fn the_first_commit_starts_on_the_selected_page() {
    for spelling in SPELLINGS {
      for (attributes, index, offset) in [
        (&[][..], "-1", 0.0),
        (&[("select-index", "1")][..], "1", 200.0),
        (&[("initial-select-index", "2")][..], "2", 400.0),
        (
          &[("select-index", "3"), ("initial-select-index", "1")][..],
          "3",
          600.0,
        ),
        (
          &[("select-index", "0"), ("initial-select-index", "2")][..],
          "0",
          0.0,
        ),
      ] {
        let (mut document, pager, items) = initial_pager(spelling, attributes, 4);
        let request = carried(&mut document, pager);
        assert_eq!(
          offset_x(&document, pager),
          offset,
          "{spelling:?} {attributes:?}"
        );
        assert_eq!(
          value(&document, pager, "--viewpager-initial-index"),
          index,
          "{spelling:?} {attributes:?}"
        );
        let expected: Vec<&str> = (0..4)
          .map(|page| {
            if page.to_string() == index {
              "nearest"
            } else {
              "none"
            }
          })
          .collect();
        assert_eq!(
          targets(&document, &items),
          expected,
          "{spelling:?} {attributes:?}"
        );
        assert_eq!(
          request,
          (offset != 0.0).then_some((offset, ScrollBehavior::Instant))
        );
      }
    }
  }

  #[test]
  fn a_select_index_that_is_no_integer_shows_the_first_page() {
    for select in ["abc", "1.5", ""] {
      let (mut document, pager, items) = initial_pager(
        SPELLINGS[0],
        &[("select-index", select), ("initial-select-index", "2")],
        4,
      );
      document.layout_with_relevance();
      assert_eq!(
        value(&document, pager, "--viewpager-initial-index"),
        "-1",
        "{select:?}"
      );
      assert_eq!(targets(&document, &items), ["none"; 4], "{select:?}");
      assert_eq!(offset_x(&document, pager), 0.0, "{select:?}");
    }
  }

  #[test]
  fn an_index_naming_no_page_shows_the_first_page() {
    for index in ["-1", "-5", "4", "10"] {
      let (mut document, pager, items) = initial_pager(SPELLINGS[1], &[("select-index", index)], 4);
      document.layout_with_relevance();
      assert_eq!(targets(&document, &items), ["none"; 4], "{index}");
      assert_eq!(offset_x(&document, pager), 0.0, "{index}");
    }
  }

  #[test]
  fn changing_the_index_in_force_turns_the_pager() {
    let (mut document, pager, _) = initial_pager(SPELLINGS[0], &[("select-index", "1")], 4);
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 200.0);
    document.set_attribute(pager, "select-index", "3");
    assert_eq!(
      carried(&mut document, pager),
      Some((600.0, ScrollBehavior::Instant))
    );
    assert_eq!(offset_x(&document, pager), 600.0);

    let (mut document, pager, _) = initial_pager(SPELLINGS[1], &[("initial-select-index", "1")], 4);
    document.layout_with_relevance();
    document.set_attribute(pager, "initial-select-index", "2");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 400.0);
    document.set_attribute(pager, "select-index", "0");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 0.0);
  }

  #[test]
  fn an_unrelated_commit_leaves_a_swiped_pager_alone() {
    let (mut document, pager, items) = initial_pager(SPELLINGS[0], &[("select-index", "2")], 4);
    document.layout_with_relevance();
    document.scroll_to(pager, Vector2D::new(0.0, 0.0));
    assert_eq!(document.take_scroll_moves().len(), 1);
    document.write_style(items[1], "opacity: 0.5");
    assert_eq!(carried(&mut document, pager), None);
    assert_eq!(offset_x(&document, pager), 0.0);
  }

  #[test]
  fn inserting_or_removing_a_page_ahead_of_the_target_moves_the_target() {
    let (mut document, pager, items) = initial_pager(SPELLINGS[0], &[("select-index", "2")], 4);
    document.layout_with_relevance();
    document.scroll_to(pager, Vector2D::new(0.0, 0.0));
    let inserted = document.create_element(VIEWPAGER_ITEM_TAG);
    document.insert_before(pager, inserted, Some(items[0]));
    document.layout_with_relevance();
    assert_eq!(
      targets(&document, &items),
      ["none", "nearest", "none", "none"]
    );
    assert_eq!(offset_x(&document, pager), 400.0);

    document.scroll_to(pager, Vector2D::new(0.0, 0.0));
    document.remove_element(inserted);
    document.layout_with_relevance();
    assert_eq!(
      targets(&document, &items),
      ["none", "none", "nearest", "none"]
    );
    assert_eq!(offset_x(&document, pager), 400.0);
  }

  #[test]
  fn wrapped_pages_count_among_their_own_parents_children() {
    for (select, expected) in [("0", "nearest"), ("1", "none")] {
      let mut document = document();
      let pager = child(&mut document, VIEWPAGER_TAG, "width: 200px; height: 100px");
      document.set_attribute(pager, "select-index", select);
      let items: Vec<_> = (0..3)
        .map(|_| {
          let wrapper = element_under(&mut document, pager, "wrapper", "");
          element_under(&mut document, wrapper, VIEWPAGER_ITEM_TAG, "")
        })
        .collect();
      document.layout_with_relevance();
      assert_eq!(targets(&document, &items), [expected; 3], "{select}");
      assert_eq!(offset_x(&document, pager), 0.0, "{select}");
    }

    let mut document = document();
    let pager = child(&mut document, VIEWPAGER_TAG, "width: 200px; height: 100px");
    document.set_attribute(pager, "select-index", "2");
    let wrapper = element_under(&mut document, pager, "wrapper", "");
    let items: Vec<_> = (0..3)
      .map(|_| element_under(&mut document, wrapper, VIEWPAGER_ITEM_TAG, ""))
      .collect();
    document.layout_with_relevance();
    assert_eq!(targets(&document, &items), ["none", "none", "nearest"]);
    assert_eq!(offset_x(&document, pager), 400.0);
  }

  #[test]
  fn a_nested_pager_does_not_inherit_the_outer_index() {
    let (mut document, outer, pages) = initial_pager(SPELLINGS[0], &[("select-index", "1")], 2);
    let inner = element_under(&mut document, pages[1], VIEWPAGER_TAG, "");
    let inner_pages: Vec<_> = (0..3)
      .map(|_| element_under(&mut document, inner, VIEWPAGER_ITEM_TAG, ""))
      .collect();
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, outer), 200.0);
    assert_eq!(value(&document, inner, "--viewpager-initial-index"), "-1");
    assert_eq!(targets(&document, &inner_pages), ["none"; 3]);
    assert_eq!(offset_x(&document, inner), 0.0);

    document.set_attribute(inner, "select-index", "2");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, inner), 400.0);
    assert_eq!(offset_x(&document, outer), 200.0);
  }

  #[test]
  fn a_pager_shown_later_starts_on_the_selected_page_when_shown() {
    let mut document = document();
    let (pager, _) = build_pager(
      &mut document,
      SPELLINGS[0],
      "display: none; width: 200px; height: 100px",
      4,
    );
    document.set_attribute(pager, "select-index", "2");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 0.0);
    document.write_style(pager, "width: 200px; height: 100px");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 400.0);
  }

  #[test]
  fn a_pager_that_is_zero_wide_at_its_first_commit_stays_on_the_first_page() {
    let mut document = document();
    let (pager, items) = build_pager(&mut document, SPELLINGS[0], "width: 0px; height: 100px", 4);
    document.set_attribute(pager, "select-index", "2");
    document.layout_with_relevance();
    assert_eq!(
      targets(&document, &items),
      ["none", "none", "nearest", "none"]
    );
    assert_eq!(offset_x(&document, pager), 0.0);
    document.write_style(pager, "width: 200px; height: 100px");
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 0.0);
  }

  #[test]
  fn pages_that_arrive_later_bring_the_target_with_them() {
    let (mut document, pager, _) = initial_pager(SPELLINGS[1], &[("select-index", "2")], 0);
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 0.0);
    for _ in 0..4 {
      element_under(&mut document, pager, X_VIEWPAGER_ITEM_TAG, "");
    }
    document.layout_with_relevance();
    assert_eq!(offset_x(&document, pager), 400.0);
  }

  fn four_pages() -> (LynxDocument, NodeId) {
    let mut document = document();
    let (pager, _) = build_pager(
      &mut document,
      SPELLINGS[0],
      "width: 200px; height: 100px",
      4,
    );
    document.layout();
    (document, pager)
  }

  fn pending(
    document: &mut LynxDocument,
    pager: NodeId,
  ) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    document.layout_with_relevance();
    document.requested_scroll(pager)
  }

  #[test]
  fn select_tab_scrolls_the_page_into_view() {
    let (mut document, pager) = four_pages();
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(pager), Vector2D::new(400.0, 0.0));
    assert_eq!(
      pending(&mut document, pager),
      Some((Vector2D::new(400.0, 0.0), ScrollBehavior::Instant))
    );

    assert_eq!(select_tab(&mut document, pager, r#"{"index":1}"#), Ok(()));
    assert_eq!(
      document.scroll_offset(pager),
      Vector2D::new(400.0, 0.0),
      "smooth by default: a glide moves it"
    );
    assert_eq!(
      pending(&mut document, pager),
      Some((Vector2D::new(200.0, 0.0), ScrollBehavior::Smooth))
    );
  }

  #[test]
  fn select_tab_uses_the_pages_layout_position_not_an_assumed_width() {
    let mut document = document();
    document.add_adopted_stylesheet(".page { width: 50%; }");
    let (pager, items) = build_pager(
      &mut document,
      SPELLINGS[0],
      "width: 200px; height: 100px",
      4,
    );
    for item in &items {
      document.add_class_name(*item, "page");
    }
    document.layout();
    assert_eq!(rect(&document, items[2]), (200.0, 0.0, 100.0, 100.0));
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(pager), Vector2D::new(200.0, 0.0));

    document.write_style(
      pager,
      "width: 200px; height: 100px; scroll-padding-left: 10px",
    );
    document.layout();
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":1,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(pager), Vector2D::new(90.0, 0.0));
  }

  #[test]
  fn select_tab_reads_smooth_with_javascript_truthiness() {
    for (smooth, behavior) in [
      ("true", ScrollBehavior::Smooth),
      ("1", ScrollBehavior::Smooth),
      ("\"no\"", ScrollBehavior::Smooth),
      ("{}", ScrollBehavior::Smooth),
      ("false", ScrollBehavior::Instant),
      ("0", ScrollBehavior::Instant),
      ("\"\"", ScrollBehavior::Instant),
      ("null", ScrollBehavior::Instant),
    ] {
      let (mut document, pager) = four_pages();
      let params = format!(r#"{{"index":1,"smooth":{smooth}}}"#);
      select_tab(&mut document, pager, &params).expect("valid params");
      assert_eq!(
        pending(&mut document, pager).map(|(_, behavior)| behavior),
        Some(behavior),
        "{smooth}"
      );
    }
  }

  #[test]
  fn select_tab_truncates_a_fraction_and_refuses_an_index_naming_no_page() {
    for (index, expected) in [("2.9", 400.0), ("1.5", 200.0), ("-0.5", 0.0)] {
      let (mut document, pager) = four_pages();
      document.scroll_to(pager, Vector2D::new(600.0, 0.0));
      let params = format!(r#"{{"index":{index},"smooth":false}}"#);
      assert_eq!(select_tab(&mut document, pager, &params), Ok(()), "{index}");
      assert_eq!(
        document.scroll_offset(pager),
        Vector2D::new(expected, 0.0),
        "{index}"
      );
    }
    for index in ["4", "9", "-1", "-3", "1e308", "-1e308"] {
      let (mut document, pager) = four_pages();
      let params = format!(r#"{{"index":{index},"smooth":false}}"#);
      assert_eq!(
        select_tab(&mut document, pager, &params),
        Err(InvalidParams),
        "{index}"
      );
      assert_eq!(document.scroll_offset(pager), Vector2D::zero(), "{index}");
      assert_eq!(document.requested_scroll(pager), None, "{index}");
    }
  }

  #[test]
  fn select_tab_counts_element_children_only() {
    let mut document = document();
    let pager = child(&mut document, VIEWPAGER_TAG, "width: 200px; height: 100px");
    element_under(&mut document, pager, VIEWPAGER_ITEM_TAG, "");
    let text = document.create_text_node(" \n ");
    document.append_child(pager, text);
    for _ in 0..2 {
      element_under(&mut document, pager, VIEWPAGER_ITEM_TAG, "");
    }
    document.layout();
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(pager), Vector2D::new(400.0, 0.0));
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":3,"smooth":false}"#),
      Err(InvalidParams),
      "three element children, whatever else the pager holds"
    );
  }

  #[test]
  fn select_tab_refuses_params_without_a_numeric_index() {
    for params in [
      "{}",
      r#"{"index":null}"#,
      r#"{"index":"2"}"#,
      r#"{"index":true}"#,
      r#"{"smooth":false}"#,
      "null",
      "[2]",
      "2",
      "not json",
    ] {
      let (mut document, pager) = four_pages();
      assert_eq!(
        select_tab(&mut document, pager, params),
        Err(InvalidParams),
        "{params}"
      );
      assert_eq!(document.scroll_offset(pager), Vector2D::zero(), "{params}");
      assert_eq!(document.requested_scroll(pager), None, "{params}");
    }
  }

  #[test]
  fn select_tab_on_a_pager_that_cannot_scroll_moves_nothing() {
    for style in ["display: none", "overflow: visible"] {
      let mut document = document();
      let (pager, _) = build_pager(&mut document, SPELLINGS[1], style, 2);
      document.layout();
      assert_eq!(
        select_tab(&mut document, pager, r#"{"index":1,"smooth":false}"#),
        Ok(()),
        "{style}"
      );
      assert_eq!(document.scroll_offset(pager), Vector2D::zero(), "{style}");
      document.layout_with_relevance();
      assert_eq!(document.requested_scroll(pager), None, "{style}");
    }
  }

  #[test]
  fn select_tab_never_scrolls_an_ancestor_of_the_pager() {
    let mut document = document();
    let outer = child(&mut document, "scroll-view", "width: 200px; height: 100px");
    document.set_attribute(outer, "scroll-x", "");
    let pager = element_under(
      &mut document,
      outer,
      VIEWPAGER_TAG,
      "width: 200px; height: 100px; overflow: visible; contain: none; flex-shrink: 0",
    );
    for _ in 0..4 {
      element_under(&mut document, pager, VIEWPAGER_ITEM_TAG, "");
    }
    document.layout();
    assert!(
      document
        .scroll_box(outer)
        .is_some_and(|scroll_box| scroll_box.max_offset().x > 0.0),
      "the outer scroller could reach page 2"
    );
    assert_eq!(
      select_tab(&mut document, pager, r#"{"index":2,"smooth":false}"#),
      Ok(())
    );
    assert_eq!(document.scroll_offset(outer), Vector2D::zero());
    assert_eq!(document.requested_scroll(outer), None);
  }

  use crate::link::event::EventDetail;

  use super::super::scroll_container::tests::{listen, scrolled};
  use super::super::test_support::{fields_heard, touched, with_component_events};
  use super::super::touch_count::{TOUCH_CANCEL, TOUCH_END, TOUCH_START};
  use super::super::{ComponentEvents, Field};
  use super::{CHANGE_EVENT, OFFSET_CHANGE_EVENT, WILL_CHANGE_EVENT, heading_page};

  fn evented(
    spelling: (&str, &str),
    style: &str,
    count: usize,
  ) -> (LynxDocument, ComponentEvents, NodeId, Vec<NodeId>) {
    let (mut document, events) = with_component_events(PageConfig::default());
    let (pager, items) = build_pager(&mut document, spelling, style, count);
    document.layout();
    (document, events, pager, items)
  }

  const PAGER: &str = "width: 200px; height: 100px";

  fn scroll_ended(document: &mut LynxDocument, pager: NodeId) {
    document.dispatch_element_event(pager, "scrollend", &EventDetail::None, false, false);
  }

  fn rested(document: &mut LynxDocument, pager: NodeId, offset: f32) {
    scrolled(document, pager, x(offset));
    scroll_ended(document, pager);
  }

  fn x(offset: f32) -> Vector2D<f32> {
    Vector2D::new(offset, 0.0)
  }

  fn change(index: f64, dragged: bool) -> (&'static str, Vec<(&'static str, Field)>) {
    (
      CHANGE_EVENT,
      vec![
        ("index", Field::Number(index)),
        ("isDragged", Field::Bool(dragged)),
      ],
    )
  }

  #[test]
  fn a_pager_with_no_listener_queues_nothing_and_still_tracks_its_page() {
    let (mut document, events, pager, items) = evented(SPELLINGS[0], PAGER, 3);
    touched(&mut document, items[0], TOUCH_START);
    rested(&mut document, pager, 200.0);
    touched(&mut document, items[0], TOUCH_END);
    assert_eq!(fields_heard(&events, pager), [], "nobody listens");

    listen(&mut document, pager, CHANGE_EVENT);
    rested(&mut document, pager, 210.0);
    assert_eq!(fields_heard(&events, pager), []);
    rested(&mut document, pager, 400.0);
    assert_eq!(fields_heard(&events, pager), [change(2.0, false)]);
  }

  #[test]
  fn offsetchange_reports_the_offset_in_pages() {
    for spelling in SPELLINGS {
      let (mut document, events, pager, _) = evented(spelling, PAGER, 3);
      listen(&mut document, pager, OFFSET_CHANGE_EVENT);
      for (offset, in_pages) in [(100.0, 0.5), (300.0, 1.5), (400.0, 2.0)] {
        scrolled(&mut document, pager, x(offset));
        assert_eq!(
          fields_heard(&events, pager),
          [(
            OFFSET_CHANGE_EVENT,
            vec![("offset", Field::Number(in_pages))]
          )],
          "{} at {offset}",
          spelling.0
        );
      }
    }

    let (mut document, events, pager, _) = evented(SPELLINGS[0], "width: 0px; height: 100px", 3);
    listen(&mut document, pager, OFFSET_CHANGE_EVENT);
    scrolled(&mut document, pager, x(0.0));
    assert_eq!(fields_heard(&events, pager), [], "no page width");
  }

  #[test]
  fn change_fires_at_scrollend_on_a_new_page_only() {
    let (mut document, events, pager, _) = evented(SPELLINGS[1], PAGER, 3);
    listen(&mut document, pager, CHANGE_EVENT);
    scrolled(&mut document, pager, x(199.0));
    assert_eq!(fields_heard(&events, pager), [], "no scrollend yet");
    scroll_ended(&mut document, pager);
    assert_eq!(fields_heard(&events, pager), [change(1.0, false)]);
    rested(&mut document, pager, 210.0);
    assert_eq!(fields_heard(&events, pager), [], "the same page");
    rested(&mut document, pager, 90.0);
    assert_eq!(fields_heard(&events, pager), [change(0.0, false)]);
    rested(&mut document, pager, 0.0);
    assert_eq!(fields_heard(&events, pager), []);
  }

  #[test]
  fn change_reports_whether_a_finger_is_down() {
    let (mut document, events, pager, items) = evented(SPELLINGS[0], PAGER, 3);
    listen(&mut document, pager, CHANGE_EVENT);
    touched(&mut document, items[0], TOUCH_START);
    rested(&mut document, pager, 200.0);
    assert_eq!(fields_heard(&events, pager), [change(1.0, true)]);
    touched(&mut document, items[1], TOUCH_END);
    rested(&mut document, pager, 400.0);
    assert_eq!(fields_heard(&events, pager), [change(2.0, false)]);
  }

  #[test]
  fn willchange_names_the_page_the_release_rounds_to() {
    let (mut document, events, pager, items) = evented(SPELLINGS[0], PAGER, 3);
    listen(&mut document, pager, WILL_CHANGE_EVENT);
    for (offset, index) in [(290.0, 1.0), (300.0, 2.0), (99.0, 0.0)] {
      touched(&mut document, items[0], TOUCH_START);
      scrolled(&mut document, pager, x(offset));
      touched(&mut document, items[0], TOUCH_END);
      assert_eq!(
        fields_heard(&events, pager),
        [(WILL_CHANGE_EVENT, vec![("index", Field::Number(index))])],
        "at {offset}"
      );
    }
    touched(&mut document, pager, TOUCH_START);
    touched(&mut document, pager, TOUCH_END);
    assert_eq!(
      fields_heard(&events, pager),
      [(WILL_CHANGE_EVENT, vec![("index", Field::Number(0.0))])],
      "a touch at the pager itself is one release"
    );
    touched(&mut document, items[0], TOUCH_START);
    touched(&mut document, items[0], TOUCH_CANCEL);
    assert_eq!(fields_heard(&events, pager), []);
  }

  #[test]
  fn willchange_is_clamped_to_the_last_page() {
    let (mut document, events) = with_component_events(PageConfig::default());
    let pager = child(&mut document, VIEWPAGER_TAG, PAGER);
    for _ in 0..2 {
      element_under(&mut document, pager, VIEWPAGER_ITEM_TAG, "width: 400px");
    }
    document.layout();
    listen(&mut document, pager, WILL_CHANGE_EVENT);
    scrolled(&mut document, pager, x(600.0));
    assert_eq!(document.scroll_offset(pager), x(600.0));
    touched(&mut document, pager, TOUCH_END);
    assert_eq!(
      fields_heard(&events, pager),
      [(WILL_CHANGE_EVENT, vec![("index", Field::Number(1.0))])]
    );
    for (fraction, count, expected) in [
      (2.5, 5, 3.0),
      (1.49, 5, 1.0),
      (-0.6, 5, 0.0),
      (9.0, 5, 4.0),
      (3.0, 0, 0.0),
    ] {
      assert_eq!(
        heading_page(fraction, count),
        expected,
        "{fraction} of {count}"
      );
    }
  }

  #[test]
  fn a_scroller_inside_a_page_is_not_the_pagers() {
    let (mut document, events, pager, items) = evented(SPELLINGS[0], PAGER, 3);
    let inner = element_under(
      &mut document,
      items[0],
      "scroll-view",
      "width: 100px; height: 50px",
    );
    element_under(
      &mut document,
      inner,
      "view",
      "height: 300px; flex-shrink: 0",
    );
    document.layout();
    rested(&mut document, pager, 400.0);
    listen(&mut document, pager, CHANGE_EVENT);
    listen(&mut document, pager, OFFSET_CHANGE_EVENT);
    document.scroll_to(pager, x(0.0));
    scrolled(&mut document, inner, Vector2D::new(0.0, 100.0));
    scroll_ended(&mut document, inner);
    assert_eq!(fields_heard(&events, pager), []);
  }
}

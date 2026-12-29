// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `scroll-coordinator` family: a collapsing header over a content slot.
//! A vertical drag in a scroll container inside the slot folds the header
//! away first and scrolls the content after, and the other way scrolls the
//! content back to its start first and unfolds the header after.
//!
//! Everything here is a UA sheet over machinery the engine already has, the
//! way [`super::viewpager`] is: translated from web-elements'
//! `x-foldview-ng.css`, with the component code that sheet leans on (a
//! `ResizeObserver`, a `scrollTop` cap, a touch handler) replaced by CSS.
//! Native's five tag names and web-core's five `x-foldview-*-ng` names all
//! reach it, so each rule names both spellings of its role.
//!
//! The slot reads the header's and the toolbar's sizes through
//! `anchor-size()`, which only an absolutely positioned box may use, which is
//! why the slot is one where web-core's is in flow. The header is an anchor
//! acceptable to the slot only when it comes before the slot in tree order; a
//! slot written first takes the `0px` fallback.
//!
//! Six rules are `!important`: web-core keeps each in its own `!important` or
//! in component code no author rule reaches, and native lays the boxes out
//! itself, while here the authored boxes are the layout, so a normal
//! declaration would let an author rule take the coordinator apart. Plain
//! author declarations such as a `top` on the slot or an `anchor-name` can
//! still break the geometry and are not pinned.
//!
//! The fold order is `scroll-capture-y: nearest forward` on every box in the
//! slot. Where the browser scrolls, it is the host's instead, which splits a
//! gesture between the coordinator and the content. web-core's `overscroll-behavior-y: none` on a
//! `scroll-view` in the slot, there to stop Safari's bounce, is not carried:
//! it would fence the chain and the coordinator would never unfold from inside
//! the content.
//!
//! For `enable-scroll="false"` the three references disagree; here the
//! coordinator is no longer user-scrollable and the content inside scrolls
//! itself. `header-over-slot` raises the header, the documented and native
//! meaning; web-core raises the slot, which contradicts its own docs.
//!
//! iOS's `getScrollInfo` and `scrollBy` on the coordinator are not built: an
//! undocumented native-only method stays unanswered.
//! `scroll-coordinator-slot-drag` has no behaviour to express, since a drag on
//! non-scrolling content in the slot already folds the coordinator, so its
//! `enable-drag` is not implemented.
//!
//! Deliberate differences: an auto-height coordinator collapses to its
//! toolbar, since absolutely positioned children never size their parent; a
//! taller slot extends the fold range, which the references cap; stray
//! children are shown, as `list-item` shows a cell outside a list; and a fling
//! continues from the fold into the content, as native does.

use crate::link::scroll::ScrollBehavior;
use crate::link::{CustomElement, MethodCall, MethodError, MethodOutcome, NodeId, Vector2D};

use super::scroll_container::{clamp_to_range, object, offset_px};
use super::{InvalidParams, LynxDocument, is_truthy};

pub const SCROLL_COORDINATOR_TAG: &str = "scroll-coordinator";
pub const X_FOLDVIEW_TAG: &str = "x-foldview-ng";
pub(super) const SCROLL_COORDINATOR_HEADER_TAG: &str = "scroll-coordinator-header";
pub(super) const X_FOLDVIEW_HEADER_TAG: &str = "x-foldview-header-ng";
pub(super) const SCROLL_COORDINATOR_TOOLBAR_TAG: &str = "scroll-coordinator-toolbar";
pub(super) const X_FOLDVIEW_TOOLBAR_TAG: &str = "x-foldview-toolbar-ng";
pub(super) const SCROLL_COORDINATOR_SLOT_TAG: &str = "scroll-coordinator-slot";
pub(super) const X_FOLDVIEW_SLOT_TAG: &str = "x-foldview-slot-ng";
pub(super) const SCROLL_COORDINATOR_SLOT_DRAG_TAG: &str = "scroll-coordinator-slot-drag";
pub(super) const X_FOLDVIEW_SLOT_DRAG_TAG: &str = "x-foldview-slot-drag-ng";

pub(super) const TAGS: [&str; 10] = [
  SCROLL_COORDINATOR_TAG,
  X_FOLDVIEW_TAG,
  SCROLL_COORDINATOR_HEADER_TAG,
  X_FOLDVIEW_HEADER_TAG,
  SCROLL_COORDINATOR_TOOLBAR_TAG,
  X_FOLDVIEW_TOOLBAR_TAG,
  SCROLL_COORDINATOR_SLOT_TAG,
  X_FOLDVIEW_SLOT_TAG,
  SCROLL_COORDINATOR_SLOT_DRAG_TAG,
  X_FOLDVIEW_SLOT_DRAG_TAG,
];

pub(super) const HOST_UA_RULES: &str = r#"
scroll-coordinator, x-foldview-ng {
  width: 100%; height: 100%; contain: content;
  overflow-x: clip; overscroll-behavior-y: contain;
}
scroll-coordinator, x-foldview-ng { overflow-y: scroll !important; }
scroll-coordinator, x-foldview-ng { flex-direction: column !important; linear-direction: column !important; }
scroll-coordinator[enable-scroll="false"], scroll-coordinator[scroll-enable="false"], x-foldview-ng[enable-scroll="false"], x-foldview-ng[scroll-enable="false"] { overflow-y: hidden !important; }
"#;

pub(super) const ROLE_UA_RULES: &str = r"scroll-coordinator-header, x-foldview-header-ng {
  top: 0; left: 0; width: 100%;
  anchor-name: --lynx-scroll-coordinator-header;
}
scroll-coordinator-header, x-foldview-header-ng { position: absolute !important; }
scroll-coordinator-toolbar, x-foldview-toolbar-ng {
  top: 0; z-index: 2; flex: 0 0 auto;
  anchor-name: --lynx-scroll-coordinator-toolbar;
}
scroll-coordinator-toolbar, x-foldview-toolbar-ng { position: sticky !important; }
scroll-coordinator-slot, x-foldview-slot-ng {
  left: 0; width: 100%; contain: strict;
  top: anchor-size(--lynx-scroll-coordinator-header height, 0px);
  height: calc(100% - anchor-size(--lynx-scroll-coordinator-toolbar height, 0px));
}
scroll-coordinator-slot, x-foldview-slot-ng { position: absolute !important; }
";

pub(super) const SCROLL_UA_RULES: &str = r#"scroll-coordinator[bounces]:not([bounces="false"]),
x-foldview-ng[bounces]:not([bounces="false"]) { overscroll-behavior-y: contain-bounce; }
scroll-coordinator-slot *, x-foldview-slot-ng * { scroll-capture-y: nearest forward; }
"#;

pub(super) const RAISED_HEADER_UA_RULES: &str = r#"scroll-coordinator[header-over-slot]:not([header-over-slot="false"]) > scroll-coordinator-header,
scroll-coordinator[header-over-slot]:not([header-over-slot="false"]) > wrapper > scroll-coordinator-header,
x-foldview-ng[header-over-slot]:not([header-over-slot="false"]) > x-foldview-header-ng,
x-foldview-ng[header-over-slot]:not([header-over-slot="false"]) > wrapper > x-foldview-header-ng { z-index: 1; }
"#;

pub(super) fn define(document: &mut LynxDocument) {
  document.define(SCROLL_COORDINATOR_TAG, Box::new(ScrollCoordinator));
  document.define(X_FOLDVIEW_TAG, Box::new(ScrollCoordinator));
}

struct ScrollCoordinator;

impl CustomElement for ScrollCoordinator {
  fn invoke(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    if call.name != "setFoldExpanded" {
      return MethodOutcome::NotFound;
    }
    match set_fold_expanded(document, element, call.params) {
      Ok(()) => MethodOutcome::Done,
      Err(InvalidParams) => MethodOutcome::Failed(MethodError::InvalidParams),
    }
  }
}

pub(super) fn set_fold_expanded(
  document: &mut LynxDocument,
  coordinator: NodeId,
  params: &str,
) -> Result<(), InvalidParams> {
  let params = object(params)?;
  let offset = params
    .get("offset")
    .and_then(|offset| offset_px(document, offset))
    .ok_or(InvalidParams)?;
  let behavior = if params.get("smooth").is_none_or(is_truthy) {
    ScrollBehavior::Smooth
  } else {
    ScrollBehavior::Instant
  };
  let Some(scroll_box) = document.scroll_box(coordinator) else {
    return Ok(());
  };
  let target = clamp_to_range(offset, scroll_box.max_offset().y);
  document.scroll_to_with(
    coordinator,
    Vector2D::new(scroll_box.offset.x, target),
    behavior,
  );
  Ok(())
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::scroll::ScrollBehavior;
  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::{Display, Overflow};
  use crate::link::{MethodCall, MethodError, MethodOutcome, NodeId, Vector2D};

  use super::super::test_support::{
    TestDocument as _, child, document, element_under, overflow, style_of, with_config,
  };
  use super::super::{LynxDocument, PageConfig};
  use super::{
    SCROLL_COORDINATOR_HEADER_TAG, SCROLL_COORDINATOR_SLOT_DRAG_TAG, SCROLL_COORDINATOR_SLOT_TAG,
    SCROLL_COORDINATOR_TAG, SCROLL_COORDINATOR_TOOLBAR_TAG, TAGS, X_FOLDVIEW_HEADER_TAG,
    X_FOLDVIEW_SLOT_DRAG_TAG, X_FOLDVIEW_SLOT_TAG, X_FOLDVIEW_TAG, X_FOLDVIEW_TOOLBAR_TAG,
  };

  #[derive(Debug, Clone, Copy)]
  struct Spelling {
    coordinator: &'static str,
    header: &'static str,
    toolbar: &'static str,
    slot: &'static str,
    slot_drag: &'static str,
  }

  const SPELLINGS: [Spelling; 2] = [
    Spelling {
      coordinator: SCROLL_COORDINATOR_TAG,
      header: SCROLL_COORDINATOR_HEADER_TAG,
      toolbar: SCROLL_COORDINATOR_TOOLBAR_TAG,
      slot: SCROLL_COORDINATOR_SLOT_TAG,
      slot_drag: SCROLL_COORDINATOR_SLOT_DRAG_TAG,
    },
    Spelling {
      coordinator: X_FOLDVIEW_TAG,
      header: X_FOLDVIEW_HEADER_TAG,
      toolbar: X_FOLDVIEW_TOOLBAR_TAG,
      slot: X_FOLDVIEW_SLOT_TAG,
      slot_drag: X_FOLDVIEW_SLOT_DRAG_TAG,
    },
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

  struct Built {
    coordinator: NodeId,
    toolbar: Option<NodeId>,
    header: NodeId,
    slot: NodeId,
  }

  fn build(
    document: &mut LynxDocument,
    spelling: Spelling,
    style: &str,
    toolbar: Option<u32>,
    header: u32,
  ) -> Built {
    let coordinator = child(document, spelling.coordinator, style);
    let toolbar = toolbar.map(|height| {
      element_under(
        document,
        coordinator,
        spelling.toolbar,
        &format!("height: {height}px"),
      )
    });
    let header = element_under(
      document,
      coordinator,
      spelling.header,
      &format!("height: {header}px"),
    );
    let slot = element_under(document, coordinator, spelling.slot, "");
    Built {
      coordinator,
      toolbar,
      header,
      slot,
    }
  }

  fn assert_values(document: &LynxDocument, element: NodeId, tag: &str, expected: &[(&str, &str)]) {
    for (property, expected) in expected {
      assert_eq!(
        value(document, element, property),
        *expected,
        "{tag} {property}"
      );
    }
  }

  #[test]
  fn the_coordinator_is_a_vertical_scroll_container_in_a_column() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      document.layout();

      let tag = spelling.coordinator;
      assert_eq!(
        overflow(&document, built.coordinator),
        (Overflow::Hidden, Overflow::Scroll),
        "the clipped x computes to `hidden` beside a scrolling y: {tag}"
      );
      assert_values(
        &document,
        built.coordinator,
        tag,
        &[
          ("width", "100%"),
          ("height", "100%"),
          ("contain", "content"),
          ("overscroll-behavior-y", "contain"),
          ("overscroll-behavior-x", "auto"),
          ("flex-direction", "column"),
          ("linear-direction", "column"),
          ("position", "relative"),
          ("box-sizing", "border-box"),
          ("z-index", "auto"),
        ],
      );
      assert_eq!(
        *style_of(&document, built.coordinator).get_display(),
        Display::Linear
      );
    }
  }

  #[test]
  fn the_header_is_absolute_at_the_top_and_names_its_anchor() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      document.layout();
      assert_values(
        &document,
        built.header,
        spelling.header,
        &[
          ("position", "absolute"),
          ("top", "0px"),
          ("left", "0px"),
          ("width", "100%"),
          ("anchor-name", "--lynx-scroll-coordinator-header"),
          ("z-index", "auto"),
          ("box-sizing", "border-box"),
        ],
      );
      assert_eq!(
        *style_of(&document, built.header).get_display(),
        Display::Linear
      );
    }
  }

  #[test]
  fn the_toolbar_is_sticky_on_top_and_names_its_anchor() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", Some(10), 0);
      document.layout();
      let toolbar = built.toolbar.expect("built with a toolbar");
      assert_values(
        &document,
        toolbar,
        spelling.toolbar,
        &[
          ("position", "sticky"),
          ("top", "0px"),
          ("z-index", "2"),
          ("flex-grow", "0"),
          ("flex-shrink", "0"),
          ("flex-basis", "auto"),
          ("anchor-name", "--lynx-scroll-coordinator-toolbar"),
        ],
      );
      assert_eq!(*style_of(&document, toolbar).get_display(), Display::Linear);
    }
  }

  #[test]
  fn the_slot_is_absolute_below_the_header_and_reads_both_anchors() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      document.layout();
      assert_values(
        &document,
        built.slot,
        spelling.slot,
        &[
          ("position", "absolute"),
          ("left", "0px"),
          ("width", "100%"),
          ("contain", "strict"),
          (
            "top",
            "anchor-size(--lynx-scroll-coordinator-header height, 0px)",
          ),
          (
            "height",
            "calc(100% - anchor-size(--lynx-scroll-coordinator-toolbar height, 0px))",
          ),
        ],
      );
      assert_eq!(
        *style_of(&document, built.slot).get_display(),
        Display::Linear
      );
    }
  }

  #[test]
  fn everything_inside_the_slot_captures_forward() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      let scroller = element_under(&mut document, built.slot, "scroll-view", "");
      let deep = element_under(&mut document, scroller, "list", "");
      let drag = element_under(&mut document, built.slot, spelling.slot_drag, "");
      document.layout();
      for element in [scroller, deep, drag] {
        assert_eq!(
          value(&document, element, "scroll-capture-y"),
          "nearest forward"
        );
        assert_eq!(value(&document, element, "scroll-capture-x"), "auto");
      }
      for element in [built.coordinator, built.header, built.slot] {
        assert_eq!(value(&document, element, "scroll-capture-y"), "auto");
      }
    }
  }

  #[test]
  fn slot_drag_is_a_plain_container() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      let drag = element_under(&mut document, built.slot, spelling.slot_drag, "");
      document.layout();
      assert_values(
        &document,
        drag,
        spelling.slot_drag,
        &[
          ("position", "relative"),
          ("box-sizing", "border-box"),
          ("width", "auto"),
          ("height", "auto"),
          ("z-index", "auto"),
          ("anchor-name", "none"),
        ],
      );
      assert_eq!(overflow(&document, drag), (Overflow::Clip, Overflow::Clip));
      assert_eq!(*style_of(&document, drag).get_display(), Display::Linear);
    }
  }

  #[test]
  fn every_role_follows_default_display_linear_both_ways() {
    for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      });
      let elements: Vec<_> = TAGS
        .iter()
        .map(|tag| (*tag, child(&mut document, tag, "")))
        .collect();
      document.layout();
      for (tag, element) in elements {
        assert_eq!(
          *style_of(&document, element).get_display(),
          expected,
          "{tag} linear={linear}"
        );
      }
    }
  }

  #[test]
  fn author_styles_cannot_undo_the_pinned_structure() {
    const SHEET: &str = "
            .c { overflow: hidden !important; flex-direction: row !important;
                 linear-direction: row !important; display: flex; }
            .h, .s { position: relative !important; }
            .t { position: static !important; }";
    for spelling in SPELLINGS {
      let mut document = document();
      document.add_adopted_stylesheet(SHEET);
      let built = build(
        &mut document,
        spelling,
        "overflow: visible; flex-direction: row; linear-direction: row; height: 600px",
        Some(200),
        400,
      );
      let toolbar = built.toolbar.expect("built with a toolbar");
      document.add_class_name(built.coordinator, "c");
      document.add_class_name(built.header, "h");
      document.add_class_name(built.slot, "s");
      document.add_class_name(toolbar, "t");
      for element in [built.header, built.slot, toolbar] {
        document.write_style(element, "position: static; height: 200px");
      }
      document.write_style(built.header, "position: static; height: 400px");
      document.layout();

      assert_eq!(
        overflow(&document, built.coordinator),
        (Overflow::Hidden, Overflow::Scroll)
      );
      assert_eq!(
        value(&document, built.coordinator, "flex-direction"),
        "column"
      );
      assert_eq!(
        value(&document, built.coordinator, "linear-direction"),
        "column"
      );
      assert_eq!(value(&document, built.header, "position"), "absolute");
      assert_eq!(value(&document, built.slot, "position"), "absolute");
      assert_eq!(value(&document, toolbar, "position"), "sticky");
      assert_eq!(rect(&document, built.slot), (0.0, 400.0, 393.0, 200.0));
    }
  }

  #[test]
  fn inline_important_cannot_undo_the_pins() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "height: 600px", Some(200), 400);
      let toolbar = built.toolbar.expect("built with a toolbar");
      document.write_style(
        built.coordinator,
        "height: 600px; overflow-y: visible !important; flex-direction: row !important",
      );
      document.write_style(built.header, "height: 400px; position: static !important");
      document.write_style(built.slot, "position: relative !important");
      document.write_style(toolbar, "height: 200px; position: static !important");
      document.layout();

      assert_eq!(overflow(&document, built.coordinator).1, Overflow::Scroll);
      assert_eq!(
        value(&document, built.coordinator, "flex-direction"),
        "column"
      );
      assert_eq!(value(&document, built.header, "position"), "absolute");
      assert_eq!(value(&document, built.slot, "position"), "absolute");
      assert_eq!(value(&document, toolbar, "position"), "sticky");
      assert_eq!(rect(&document, built.slot), (0.0, 400.0, 393.0, 400.0));
    }
  }

  #[test]
  fn the_defaults_are_author_overridable() {
    let mut document = document();
    let built = build(
      &mut document,
      SPELLINGS[0],
      "width: 300px; height: 600px; overscroll-behavior-y: auto; contain: none",
      Some(100),
      300,
    );
    let toolbar = built.toolbar.expect("built with a toolbar");
    document.write_style(toolbar, "height: 100px; z-index: 5");
    document.write_style(built.slot, "height: 250px; left: 10px; width: 200px");
    document.layout();
    assert_eq!(
      value(&document, built.coordinator, "overscroll-behavior-y"),
      "auto"
    );
    assert_eq!(value(&document, built.coordinator, "contain"), "none");
    assert_eq!(value(&document, toolbar, "z-index"), "5");
    assert_eq!(rect(&document, built.slot), (10.0, 300.0, 200.0, 250.0));
  }

  #[test]
  fn enable_scroll_false_leaves_the_coordinator_to_script() {
    for attribute in ["enable-scroll", "scroll-enable"] {
      for spelling in SPELLINGS {
        for (written, expected) in [
          ("false", Overflow::Hidden),
          ("true", Overflow::Scroll),
          ("", Overflow::Scroll),
        ] {
          let mut document = document();
          let built = build(&mut document, spelling, "", None, 0);
          document.set_attribute(built.coordinator, attribute, written);
          document.layout();
          assert_eq!(
            overflow(&document, built.coordinator),
            (Overflow::Hidden, expected),
            "{} {attribute}={written:?}",
            spelling.coordinator
          );
        }
      }
    }
  }

  #[test]
  fn bounces_stretches_the_fold_unless_it_says_false() {
    for (attribute, expected) in [
      (None, "contain"),
      (Some(""), "contain-bounce"),
      (Some("true"), "contain-bounce"),
      (Some("false"), "contain"),
    ] {
      for spelling in SPELLINGS {
        let mut document = document();
        let built = build(&mut document, spelling, "", None, 0);
        if let Some(attribute) = attribute {
          document.set_attribute(built.coordinator, "bounces", attribute);
        }
        document.layout();
        assert_eq!(
          value(&document, built.coordinator, "overscroll-behavior-y"),
          expected,
          "{} bounces={attribute:?}",
          spelling.coordinator
        );
      }
    }
  }

  #[test]
  fn header_over_slot_raises_the_header() {
    for (attribute, expected) in [
      (None, "auto"),
      (Some(""), "1"),
      (Some("true"), "1"),
      (Some("false"), "auto"),
    ] {
      for spelling in SPELLINGS {
        for wrapped in [false, true] {
          let mut document = document();
          let coordinator = child(&mut document, spelling.coordinator, "");
          let parent = if wrapped {
            element_under(&mut document, coordinator, "wrapper", "")
          } else {
            coordinator
          };
          let header = element_under(&mut document, parent, spelling.header, "");
          let slot = element_under(&mut document, parent, spelling.slot, "");
          if let Some(attribute) = attribute {
            document.set_attribute(coordinator, "header-over-slot", attribute);
          }
          document.layout();
          let case = format!("{} {attribute:?} wrapped={wrapped}", spelling.coordinator);
          assert_eq!(value(&document, header, "z-index"), expected, "{case}");
          assert_eq!(value(&document, slot, "z-index"), "auto", "{case}");
        }
      }
    }
  }

  #[test]
  fn the_slot_sits_under_the_header_and_fills_below_the_toolbar() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "height: 600px", Some(200), 400);
      document.layout();
      let toolbar = built.toolbar.expect("built with a toolbar");
      assert_eq!(rect(&document, toolbar), (0.0, 0.0, 393.0, 200.0));
      assert_eq!(rect(&document, built.header), (0.0, 0.0, 393.0, 400.0));
      assert_eq!(rect(&document, built.slot), (0.0, 400.0, 393.0, 400.0));
      let scroll_box = document
        .scroll_box(built.coordinator)
        .expect("a scroll container");
      assert_eq!(scroll_box.max_offset(), Vector2D::new(0.0, 200.0));
      assert!(scroll_box.user_scrollable.y);
    }
  }

  #[test]
  fn without_a_toolbar_the_slot_fills_the_scrollport() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "height: 600px", None, 400);
      document.layout();
      assert_eq!(rect(&document, built.slot), (0.0, 400.0, 393.0, 600.0));
      let scroll_box = document
        .scroll_box(built.coordinator)
        .expect("a scroll container");
      assert_eq!(scroll_box.max_offset(), Vector2D::new(0.0, 400.0));
    }
  }

  #[test]
  fn a_wrapper_around_the_roles_changes_nothing() {
    let mut document = document();
    let coordinator = child(&mut document, SCROLL_COORDINATOR_TAG, "height: 600px");
    let wrapper = element_under(&mut document, coordinator, "wrapper", "");
    element_under(
      &mut document,
      wrapper,
      SCROLL_COORDINATOR_TOOLBAR_TAG,
      "height: 200px",
    );
    element_under(
      &mut document,
      wrapper,
      SCROLL_COORDINATOR_HEADER_TAG,
      "height: 400px",
    );
    let slot = element_under(&mut document, wrapper, SCROLL_COORDINATOR_SLOT_TAG, "");
    document.layout();
    assert_eq!(rect(&document, slot), (0.0, 400.0, 393.0, 400.0));
    assert_eq!(
      document.scroll_box(coordinator).map(|b| b.max_offset()),
      Some(Vector2D::new(0.0, 200.0))
    );
  }

  #[test]
  fn folded_the_toolbar_covers_the_header_and_the_slot_fills_the_rest() {
    let mut document = document();
    let built = build(&mut document, SPELLINGS[0], "height: 600px", Some(200), 400);
    document.layout();
    document.scroll_to(built.coordinator, Vector2D::new(0.0, 1000.0));
    document.layout();
    assert_eq!(
      document.scroll_offset(built.coordinator),
      Vector2D::new(0.0, 200.0)
    );
    let toolbar = document
      .bounding_client_rect(built.toolbar.expect("built with a toolbar"))
      .expect("a toolbar box");
    let slot = document
      .bounding_client_rect(built.slot)
      .expect("a slot box");
    assert_eq!((toolbar.origin.y, toolbar.size.height), (0.0, 200.0));
    assert_eq!((slot.origin.y, slot.size.height), (200.0, 400.0));
  }

  #[test]
  fn enable_scroll_false_is_not_user_scrollable() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "height: 600px", Some(200), 400);
      document.set_attribute(built.coordinator, "enable-scroll", "false");
      document.layout();
      let scroll_box = document
        .scroll_box(built.coordinator)
        .expect("still a scroll container");
      assert_eq!(scroll_box.max_offset(), Vector2D::new(0.0, 200.0));
      assert!(!scroll_box.user_scrollable.y);
    }
  }

  fn invoke(
    document: &mut LynxDocument,
    element: NodeId,
    name: &str,
    params: &str,
  ) -> MethodOutcome {
    document.invoke_element_method(element, MethodCall { name, params })
  }

  fn carried(
    document: &mut LynxDocument,
    coordinator: NodeId,
  ) -> Option<(Vector2D<f32>, ScrollBehavior)> {
    document.layout_with_relevance();
    document.requested_scroll(coordinator)
  }

  fn foldable(spelling: Spelling) -> (LynxDocument, NodeId) {
    let mut document = document();
    let built = build(&mut document, spelling, "height: 600px", Some(200), 400);
    document.layout();
    (document, built.coordinator)
  }

  #[test]
  fn both_coordinator_tags_are_defined_elements() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "", None, 0);
      document.layout();
      assert!(
        document
          .matches(built.coordinator, ":defined")
          .expect("a valid selector"),
        "{}",
        spelling.coordinator
      );
    }
  }

  #[test]
  fn set_fold_expanded_is_smooth_by_default() {
    for spelling in SPELLINGS {
      let (mut document, coordinator) = foldable(spelling);
      assert_eq!(
        value(&document, coordinator, "scroll-snap-type"),
        "none",
        "{spelling:?}"
      );
      assert_eq!(
        invoke(
          &mut document,
          coordinator,
          "setFoldExpanded",
          r#"{"offset":30}"#
        ),
        MethodOutcome::Done,
        "{spelling:?}"
      );
      assert_eq!(
        document.scroll_offset(coordinator),
        Vector2D::zero(),
        "{spelling:?}"
      );
      assert_eq!(
        carried(&mut document, coordinator),
        Some((Vector2D::new(0.0, 30.0), ScrollBehavior::Smooth)),
        "{spelling:?}"
      );
    }
  }

  #[test]
  fn set_fold_expanded_is_instant_for_a_falsy_smooth() {
    for (smooth, behavior) in [
      ("false", ScrollBehavior::Instant),
      ("0", ScrollBehavior::Instant),
      ("\"\"", ScrollBehavior::Instant),
      ("null", ScrollBehavior::Instant),
      ("true", ScrollBehavior::Smooth),
      ("1", ScrollBehavior::Smooth),
      ("\"no\"", ScrollBehavior::Smooth),
    ] {
      for spelling in SPELLINGS {
        let (mut document, coordinator) = foldable(spelling);
        let params = format!(r#"{{"offset":"30px","smooth":{smooth}}}"#);
        assert_eq!(
          invoke(&mut document, coordinator, "setFoldExpanded", &params),
          MethodOutcome::Done,
          "{spelling:?} {params}"
        );
        let moved = if behavior == ScrollBehavior::Instant {
          30.0
        } else {
          0.0
        };
        assert_eq!(
          document.scroll_offset(coordinator),
          Vector2D::new(0.0, moved),
          "{spelling:?} {params}"
        );
        assert_eq!(
          carried(&mut document, coordinator),
          Some((Vector2D::new(0.0, 30.0), behavior)),
          "{spelling:?} {params}"
        );
      }
    }
  }

  #[test]
  fn set_fold_expanded_clamps_to_the_fold_range() {
    for spelling in SPELLINGS {
      let (mut document, coordinator) = foldable(spelling);
      assert_eq!(
        invoke(
          &mut document,
          coordinator,
          "setFoldExpanded",
          r#"{"offset":"1e9px"}"#
        ),
        MethodOutcome::Done
      );
      assert_eq!(
        carried(&mut document, coordinator),
        Some((Vector2D::new(0.0, 200.0), ScrollBehavior::Smooth)),
        "{spelling:?}"
      );
      for (params, expected) in [
        (r#"{"offset":1e308,"smooth":false}"#, 200.0),
        (r#"{"offset":-5,"smooth":false}"#, 0.0),
        (r#"{"offset":"-5px","smooth":false}"#, 0.0),
      ] {
        document.scroll_to(coordinator, Vector2D::new(0.0, 100.0));
        assert_eq!(
          invoke(&mut document, coordinator, "setFoldExpanded", params),
          MethodOutcome::Done,
          "{spelling:?} {params}"
        );
        assert_eq!(
          document.scroll_offset(coordinator),
          Vector2D::new(0.0, expected),
          "{spelling:?} {params}"
        );
      }
    }
  }

  #[test]
  fn set_fold_expanded_converts_rpx_and_reads_a_unitless_string() {
    for spelling in SPELLINGS {
      let (mut document, coordinator) = foldable(spelling);
      invoke(
        &mut document,
        coordinator,
        "setFoldExpanded",
        r#"{"offset":"10rpx","smooth":false}"#,
      );
      let offset = document.scroll_offset(coordinator).y;
      assert!((offset - 5.24).abs() < 1e-4, "{spelling:?} {offset}");
      invoke(
        &mut document,
        coordinator,
        "setFoldExpanded",
        r#"{"offset":"12.5","smooth":false}"#,
      );
      assert_eq!(
        document.scroll_offset(coordinator),
        Vector2D::new(0.0, 12.5),
        "{spelling:?}"
      );
    }
  }

  #[test]
  fn set_fold_expanded_refuses_a_missing_or_unreadable_offset() {
    for params in [
      "{}",
      r#"{"smooth":false}"#,
      r#"{"offset":"abc"}"#,
      r#"{"offset":"10vh"}"#,
      r#"{"offset":""}"#,
      r#"{"offset":null}"#,
      r#"{"offset":true}"#,
      r#"{"offset":[10]}"#,
      "null",
      "[1]",
      "30",
      "not json",
    ] {
      for spelling in SPELLINGS {
        let (mut document, coordinator) = foldable(spelling);
        document.scroll_to(coordinator, Vector2D::new(0.0, 30.0));
        assert_eq!(
          invoke(&mut document, coordinator, "setFoldExpanded", params),
          MethodOutcome::Failed(MethodError::InvalidParams),
          "{spelling:?} {params}"
        );
        assert_eq!(
          document.scroll_offset(coordinator),
          Vector2D::new(0.0, 30.0),
          "{spelling:?} {params}"
        );
        assert_eq!(
          document.requested_scroll(coordinator),
          None,
          "{spelling:?} {params}"
        );
      }
    }
  }

  #[test]
  fn set_fold_expanded_scrolls_a_coordinator_the_user_cannot() {
    for attribute in ["enable-scroll", "scroll-enable"] {
      for spelling in SPELLINGS {
        let (mut document, coordinator) = foldable(spelling);
        document.set_attribute(coordinator, attribute, "false");
        document.layout();
        assert_eq!(
          invoke(
            &mut document,
            coordinator,
            "setFoldExpanded",
            r#"{"offset":50,"smooth":false}"#,
          ),
          MethodOutcome::Done
        );
        assert_eq!(
          document.scroll_offset(coordinator),
          Vector2D::new(0.0, 50.0),
          "{spelling:?} {attribute}"
        );
      }
    }
  }

  #[test]
  fn a_coordinator_with_no_box_moves_nothing() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "display: none", Some(200), 400);
      document.layout();
      assert_eq!(
        invoke(
          &mut document,
          built.coordinator,
          "setFoldExpanded",
          r#"{"offset":50}"#
        ),
        MethodOutcome::Done,
        "{spelling:?}"
      );
      assert_eq!(
        document.scroll_offset(built.coordinator),
        Vector2D::zero(),
        "{spelling:?}"
      );
      document.layout_with_relevance();
    }
  }

  #[test]
  fn the_coordinator_answers_set_fold_expanded_alone() {
    for spelling in SPELLINGS {
      let (mut document, coordinator) = foldable(spelling);
      for name in ["getScrollInfo", "scrollBy", "scrollTo", "selectTab"] {
        assert_eq!(
          invoke(&mut document, coordinator, name, r#"{"offset":10}"#),
          MethodOutcome::NotFound,
          "{spelling:?} {name}"
        );
      }
      assert_eq!(document.requested_scroll(coordinator), None);
      assert_eq!(document.scroll_offset(coordinator), Vector2D::zero());
    }
  }

  #[test]
  fn the_other_roles_have_no_set_fold_expanded() {
    for spelling in SPELLINGS {
      let mut document = document();
      let built = build(&mut document, spelling, "height: 600px", Some(200), 400);
      document.layout();
      for element in [
        built.header,
        built.toolbar.expect("built with a toolbar"),
        built.slot,
      ] {
        assert_eq!(
          invoke(
            &mut document,
            element,
            "setFoldExpanded",
            r#"{"offset":10}"#
          ),
          MethodOutcome::NotFound,
          "{spelling:?}"
        );
      }
    }
  }
}

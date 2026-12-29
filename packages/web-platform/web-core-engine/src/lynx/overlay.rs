// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `overlay` tag, and `x-overlay-ng`: Lynx's modal layer, built the way
//! web-core builds it, a host that generates no box and a `<dialog>` in its UA
//! shadow tree that enters the document engine's top layer and carries the
//! content.
//!
//! It is a Lynx-only component, and web-core's structure is the one followed.
//! `overlay` and `<dialog>` are peers, not one inside the other's policy: they
//! share the top layer, the `::backdrop` rule and the event queue. Native
//! registers `overlay` and web-core maps it to `x-overlay-ng`; a compiled
//! bundle writes the JSX tag verbatim, so both are defined.
//!
//! The host is `display: contents`, and that is why it is not itself the
//! top-layer element: hidden is the dialog's state, so an author `display`
//! on the host gives it a zero-sized box and the children stay hidden; and
//! an author background on the host paints nowhere, the dialog being
//! reachable only through `::part(dialog)`, as in web-core. web-core's 1px
//! `.overlay-placeholder`, which kept the dialog scrollable to stop a
//! browser's scroll chain, is not built: a top-layer element ends its scroll
//! chain by membership here, so `.overlay-inner` needs no `sticky` either.
//!
//! Only the first child renders, at the viewport's top-left, as in web-core
//! and native. The same rule applies to a `wrapper`'s first child, because
//! `ReactLynx` wraps conditional children; the wrapper's later children are
//! not hidden, as web-core hides only direct children. Hiding the other
//! children is the sheet's one `!important` for the tag: web-core pins it the
//! same way, and an author `display` on a second child would otherwise render
//! it where neither reference does.
//!
//! `visible` and `events-pass-through` count as set unless `"false"`, because
//! web-core drops a `"false"` attribute before its handler and this engine's
//! `__SetAttribute` stringifies `false`. A pass-through overlay is shown as a
//! manual popover rather than modally: a popover is the one top-layer element
//! HTML does not make the document inert for, which is the standard's way to
//! native's pass-through. web-core shows it modally and re-dispatches a
//! synthetic `click`, a browser workaround. Toggling the flag re-shows the
//! dialog and so raises it above later overlays.
//!
//! `showoverlay` and `dismissoverlay` fire on transitions only, where web-core
//! fires `showoverlay` again for every write of a showing value; removing a
//! shown overlay fires nothing, as in web-core and unlike native Android.
//! `layoutchange` observes the dialog's box, web-core's retarget, since the
//! host has none.
//!
//! Not implemented: `requestclose` (no keyboard or back input to send it);
//! native's `level` tiers (overlays stack in show order, as in web-core,
//! whose `z-index` ladder has no effect); `event-through`, read nowhere in
//! this engine yet; and the platform window and gesture attributes, which
//! have no counterpart in a one-window view and which web-core does not read.

use std::borrow::Cow;
use std::cell::OnceCell;
use std::rc::Rc;

use crate::link::html::dialog::{DIALOG_TAG, close, show_modal};
use crate::link::{CustomElement, Node, NodeId, ShadowSheet};

use super::{ComponentEvents, LynxDocument};

pub(super) const OVERLAY_TAG: &str = "overlay";
pub(super) const X_OVERLAY_TAG: &str = "x-overlay-ng";

pub(super) const CHILD_UA_RULES: &str = r"overlay > :first-child, x-overlay-ng > :first-child { position: absolute; top: 0; left: 0; }
overlay > wrapper > :first-child, x-overlay-ng > wrapper > :first-child { position: absolute; top: 0; left: 0; }
overlay > :not(:first-child), x-overlay-ng > :not(:first-child) { display: none !important; }
";

fn attribute_is_set(value: Option<&str>) -> bool {
  value.is_some_and(|value| value != "false")
}

const VISIBLE_ATTRIBUTE: &str = "visible";
const EVENTS_PASS_THROUGH_ATTRIBUTE: &str = "events-pass-through";
const SHOW_EVENT: &str = "showoverlay";
const DISMISS_EVENT: &str = "dismissoverlay";
const DIALOG_ID: &str = "dialog";
const INNER_CLASS: &str = "overlay-inner";

pub(super) const HOST_UA_RULES: &str = r"
overlay, x-overlay-ng {
  display: contents; position: fixed; top: 0;
  width: 0; max-width: 0; max-height: 0; contain: strict;
}
";

const SHADOW_RULES: &str = r#"
#dialog:is([open], :popover-open) {
  position: fixed; top: 0; right: 0; bottom: 0; left: 0;
  width: 100%; height: 100%; max-width: 100%; max-height: 100%;
  padding: 0; border: 0; margin: 0; background: transparent;
  overflow: scroll; overscroll-behavior: contain;
}
#dialog::backdrop { background-color: transparent; }
:host([events-pass-through]:not([events-pass-through="false"])) #dialog { pointer-events: none; }
.overlay-inner {
  display: flex; flex-direction: column; position: relative;
  width: 100%; height: 100%; pointer-events: none;
}
.overlay-inner > * { pointer-events: auto; }
slot { display: contents; }
"#;

pub(super) fn define(document: &mut LynxDocument, events: ComponentEvents) {
  let overlay: Rc<dyn CustomElement> = Rc::new(Overlay::new(events));
  document.define_shared(OVERLAY_TAG, Rc::clone(&overlay));
  document.define_shared(X_OVERLAY_TAG, overlay);
}

struct Overlay {
  events: ComponentEvents,
  shadow_sheet: OnceCell<ShadowSheet>,
}

impl Overlay {
  fn new(events: ComponentEvents) -> Self {
    Self {
      events,
      shadow_sheet: OnceCell::new(),
    }
  }

  fn show(&self, document: &mut LynxDocument, overlay: NodeId) {
    let dialog = shadow_dialog(document, overlay);
    show_dialog(document, overlay, dialog);
    self.events.queue(overlay, SHOW_EVENT);
  }
}

fn show_dialog(document: &mut LynxDocument, overlay: NodeId, dialog: NodeId) {
  close(document, dialog);
  if attribute_is_set(attribute(document, overlay, EVENTS_PASS_THROUGH_ATTRIBUTE).as_deref()) {
    document
      .show_popover(dialog)
      .expect("a hidden manual popover in a connected host shows");
  } else {
    show_modal(document, dialog).expect("a closed dialog in a connected host shows");
  }
}

fn hide_dialog(document: &mut LynxDocument, dialog: NodeId) {
  if document.popover_showing(dialog) {
    document
      .hide_popover(dialog)
      .expect("a showing manual popover hides");
  } else {
    close(document, dialog);
  }
}

impl CustomElement for Overlay {
  fn observed_attributes(&self) -> Vec<String> {
    vec![
      VISIBLE_ATTRIBUTE.to_owned(),
      EVENTS_PASS_THROUGH_ATTRIBUTE.to_owned(),
    ]
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    let shadow = document.attach_shadow(element);
    let sheet = self
      .shadow_sheet
      .get_or_init(|| document.parse_shadow_stylesheet(SHADOW_RULES));
    document.add_shadow_sheet(shadow, sheet);
    let dialog = document.create_element(DIALOG_TAG);
    document.set_id_attribute(dialog, Some(DIALOG_ID));
    document.set_attribute(dialog, "part", DIALOG_ID);
    document.set_attribute(dialog, "popover", "manual");
    let inner = document.create_element("div");
    document.set_classes(inner, INNER_CLASS);
    let slot = document.create_element("slot");
    document.append_child(inner, slot);
    document.append_child(dialog, inner);
    document.append_child(shadow, dialog);
  }

  fn connected_callback(&self, document: &mut LynxDocument, element: NodeId) {
    if attribute_is_set(attribute(document, element, VISIBLE_ATTRIBUTE).as_deref())
      && document.is_connected(element)
      && !document.in_top_layer(shadow_dialog(document, element))
    {
      self.show(document, element);
    }
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    name: &str,
    old: Option<&str>,
    new: Option<&str>,
  ) {
    let dialog = shadow_dialog(document, element);
    let shown = document.in_top_layer(dialog);
    if name == VISIBLE_ATTRIBUTE {
      if attribute_is_set(new) {
        if !shown && document.is_connected(element) {
          self.show(document, element);
        }
      } else {
        hide_dialog(document, dialog);
        if shown {
          self.events.queue(element, DISMISS_EVENT);
        }
      }
    } else {
      debug_assert_eq!(name, EVENTS_PASS_THROUGH_ATTRIBUTE);
      if shown && attribute_is_set(old) != attribute_is_set(new) {
        hide_dialog(document, dialog);
        show_dialog(document, element, dialog);
      }
    }
  }
}

fn shadow_dialog(document: &LynxDocument, overlay: NodeId) -> NodeId {
  dialog_of(document, overlay).expect("every overlay has its shadow dialog")
}

pub(super) fn dialog_of(document: &LynxDocument, element: NodeId) -> Option<NodeId> {
  let tag = document.get(element)?.tag_name()?;
  if tag != OVERLAY_TAG && tag != X_OVERLAY_TAG {
    return None;
  }
  document
    .shadow_root(element)
    .and_then(|root| document.get(root))
    .and_then(|root| root.children().find(|child| child.is_element()))
    .map(Node::id)
}

fn attribute<'a>(document: &'a LynxDocument, element: NodeId, name: &str) -> Option<Cow<'a, str>> {
  document.get(element).and_then(|node| node.attribute(name))
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::stylo::properties::PropertyId;
  use crate::link::stylo::values::computed::Display;
  use crate::link::{Node, NodeId};

  use super::super::test_support::{
    TestDocument as _, child, display, document, element_under, style_of, with_component_events,
  };
  use super::super::{ComponentEvent, ComponentEvents, LynxDocument, PageConfig};
  use super::{OVERLAY_TAG, X_OVERLAY_TAG, shadow_dialog};

  const VIEWPORT: (f32, f32) = (393.0, 727.0);

  const TAGS: [&str; 2] = [OVERLAY_TAG, X_OVERLAY_TAG];

  const HOST_CLASS: &str = ".host { display: flex; background-color: rgba(0, 255, 0, 0.2); \
                              width: 100%; height: 100%; }";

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

  fn value(document: &LynxDocument, element: NodeId, property: &str) -> String {
    let id = PropertyId::parse_enabled_for_all_content(property)
      .unwrap_or_else(|()| panic!("unknown property `{property}`"));
    let declaration = id
      .as_shorthand()
      .err()
      .unwrap_or_else(|| panic!("`{property}` is a shorthand"));
    style_of(document, element).computed_value_to_string(declaration)
  }

  fn matches(document: &LynxDocument, element: NodeId, selector: &str) -> bool {
    document
      .matches(element, selector)
      .expect("a valid selector")
  }

  fn first_element(document: &LynxDocument, parent: NodeId) -> NodeId {
    document
      .get(parent)
      .expect("live")
      .children()
      .find(|child| child.is_element())
      .map(Node::id)
      .expect("an element child")
  }

  fn queued(events: &ComponentEvents) -> Vec<(NodeId, &'static str)> {
    events
      .take()
      .into_iter()
      .map(|event| match event {
        ComponentEvent::Plain { node, name } => (node, name),
        other => panic!("no such event here: {other:?}"),
      })
      .collect()
  }

  fn is_modal(document: &LynxDocument, dialog: NodeId) -> bool {
    document
      .top_layer()
      .any(|entry| entry.element() == dialog && entry.blocks_document())
  }

  fn overlay(document: &mut LynxDocument, tag: &str) -> (NodeId, NodeId) {
    let overlay = child(document, tag, "");
    let content = element_under(
      document,
      overlay,
      "view",
      "width: 100px; height: 50px; background-color: red",
    );
    (overlay, content)
  }

  #[test]
  fn the_shadow_tree_is_a_dialog_holding_the_slot_and_the_host_has_no_box() {
    for tag in TAGS {
      let mut document = document();
      let (overlay, content) = overlay(&mut document, tag);
      let second = element_under(&mut document, overlay, "view", "");
      let dialog = shadow_dialog(&document, overlay);
      let inner = first_element(&document, dialog);
      let slot = first_element(&document, inner);
      let node = document.get(dialog).expect("live");
      assert_eq!(node.tag_name(), Some("dialog"), "{tag}");
      assert_eq!(node.attribute("id").as_deref(), Some("dialog"), "{tag}");
      assert_eq!(node.attribute("part").as_deref(), Some("dialog"), "{tag}");
      assert_eq!(
        node.attribute("popover").as_deref(),
        Some("manual"),
        "{tag}"
      );
      assert_eq!(
        document
          .get(inner)
          .expect("live")
          .attribute("class")
          .as_deref(),
        Some("overlay-inner"),
        "{tag}"
      );
      assert_eq!(
        document.get(slot).expect("live").tag_name(),
        Some("slot"),
        "{tag}"
      );
      assert_eq!(document.assigned_nodes(slot), [content, second], "{tag}");
      assert_eq!(
        document.get(overlay).expect("live").child_ids(),
        [content, second],
        "{tag}"
      );

      for value in [None, Some("")] {
        if let Some(value) = value {
          document.set_attribute(overlay, "visible", value);
        }
        document.layout();
        assert_eq!(display(&document, overlay), Display::Contents, "{tag}");
        assert!(
          document.bounding_client_rect(overlay).is_none(),
          "{tag}: {value:?}"
        );
        assert!(!document.in_top_layer(overlay), "{tag}: {value:?}");
      }
    }
  }

  #[test]
  fn visible_opens_the_shadow_dialog_and_false_closes_it() {
    for tag in TAGS {
      for (linear, expected) in [(true, Display::Linear), (false, Display::Flex)] {
        let (mut document, _events) = with_component_events(PageConfig {
          default_display_linear: linear,
          ..PageConfig::default()
        });
        let (overlay, content) = overlay(&mut document, tag);
        let dialog = shadow_dialog(&document, overlay);
        document.layout();
        assert_eq!(display(&document, dialog), Display::None, "{tag}: absent");
        assert!(document.bounding_client_rect(content).is_none(), "{tag}");

        for (value, shown) in [("false", false), ("", true), ("true", true)] {
          document.set_attribute(overlay, "visible", value);
          document.layout();
          let expected = if shown { expected } else { Display::None };
          assert_eq!(display(&document, dialog), expected, "{tag}: {value:?}");
          assert_eq!(document.in_top_layer(dialog), shown, "{tag}: {value:?}");
          assert_eq!(
            matches(&document, dialog, ":open"),
            shown,
            "{tag}: {value:?}"
          );
          assert_eq!(
            document.bounding_client_rect(content).is_some(),
            shown,
            "{tag}: {value:?}"
          );
        }
        document.remove_attribute(overlay, "visible");
        document.layout();
        assert_eq!(display(&document, dialog), Display::None, "{tag}");
        assert!(!document.in_top_layer(dialog), "{tag}");
        assert!(document.bounding_client_rect(content).is_none(), "{tag}");
      }
    }
  }

  #[test]
  fn an_author_display_on_the_host_does_not_show_a_hidden_overlay() {
    for tag in TAGS {
      let mut document = document();
      document.add_adopted_stylesheet(HOST_CLASS);
      let (overlay, content) = overlay(&mut document, tag);
      document.set_classes(overlay, "host");
      document.layout();
      assert_eq!(display(&document, overlay), Display::Flex, "{tag}");
      assert_eq!(
        display(&document, shadow_dialog(&document, overlay)),
        Display::None,
        "{tag}"
      );
      assert!(
        document.bounding_client_rect(content).is_none(),
        "{tag}: the content stays hidden"
      );
      let (_, top, width, height) = rect(&document, overlay);
      assert_eq!((top, width, height), (0.0, 0.0, 0.0), "{tag}");
      for (property, expected) in [
        ("position", "fixed"),
        ("contain", "strict"),
        ("max-width", "0px"),
        ("max-height", "0px"),
      ] {
        assert_eq!(
          value(&document, overlay, property),
          expected,
          "{tag}: {property}"
        );
      }

      document.set_attribute(overlay, "visible", "");
      document.layout();
      assert_eq!(rect(&document, content), (0.0, 0.0, 100.0, 50.0), "{tag}");
      document.set_attribute(overlay, "visible", "false");
      document.layout();
      assert!(document.bounding_client_rect(content).is_none(), "{tag}");
    }
  }

  #[test]
  fn an_author_display_host_shown_beside_a_change_under_an_outer_boundary_shows() {
    for tag in TAGS {
      let mut document = document();
      document.add_adopted_stylesheet(HOST_CLASS);
      let container = child(
        &mut document,
        "view",
        "display: flex; contain: strict; width: 300px; height: 300px",
      );
      let wrapper = element_under(&mut document, container, "wrapper", "");
      let overlay = element_under(&mut document, wrapper, tag, "");
      document.set_classes(overlay, "host");
      let content = element_under(&mut document, overlay, "view", "width: 100px; height: 50px");
      let sibling = element_under(
        &mut document,
        container,
        "view",
        "width: 10px; height: 10px",
      );
      document.layout();
      assert!(document.bounding_client_rect(content).is_none(), "{tag}");

      document.set_attribute(overlay, "visible", "");
      document.write_style(sibling, "width: 20px; height: 10px");
      document.layout();
      let dialog = shadow_dialog(&document, overlay);
      assert_eq!(
        rect(&document, dialog),
        (0.0, 0.0, VIEWPORT.0, VIEWPORT.1),
        "{tag}"
      );
      assert_eq!(rect(&document, content), (0.0, 0.0, 100.0, 50.0), "{tag}");
      assert_eq!(rect(&document, sibling).2, 20.0, "{tag}: the outer change");
    }
  }

  #[test]
  fn an_author_display_host_shown_beside_a_root_reaching_change_shows() {
    for tag in TAGS {
      let mut document = document();
      document.add_adopted_stylesheet(HOST_CLASS);
      let wrapper = child(&mut document, "wrapper", "");
      let overlay = element_under(&mut document, wrapper, tag, "");
      document.set_classes(overlay, "host");
      let content = element_under(&mut document, overlay, "view", "width: 100px; height: 50px");
      document.layout();
      assert!(document.bounding_client_rect(content).is_none(), "{tag}");

      document.set_attribute(overlay, "visible", "");
      let added = child(&mut document, "view", "width: 10px; height: 10px");
      document.layout();
      let dialog = shadow_dialog(&document, overlay);
      assert_eq!(
        rect(&document, dialog),
        (0.0, 0.0, VIEWPORT.0, VIEWPORT.1),
        "{tag}"
      );
      assert_eq!(rect(&document, content), (0.0, 0.0, 100.0, 50.0), "{tag}");
      assert_eq!(rect(&document, added).2, 10.0, "{tag}: the appended child");
    }
  }

  #[test]
  fn the_viewport_is_filled_by_a_transparent_dialog_the_host_s_style_does_not_reach() {
    for tag in TAGS {
      let mut document = document();
      document.add_adopted_stylesheet(HOST_CLASS);
      document.add_adopted_stylesheet(
        "dialog { background-color: rgb(255, 0, 0); padding: 7px; } \
                 dialog::backdrop { background-color: rgb(255, 0, 0); }",
      );
      let (overlay, _) = overlay(&mut document, tag);
      document.set_classes(overlay, "host");
      document.set_attribute(overlay, "visible", "");
      document.layout();
      let dialog = shadow_dialog(&document, overlay);
      assert_eq!(rect(&document, dialog), (0.0, 0.0, VIEWPORT.0, VIEWPORT.1));
      for (property, expected) in [
        ("background-color", "rgba(0, 0, 0, 0)"),
        ("padding-top", "0px"),
        ("border-top-width", "0px"),
        ("margin-top", "0px"),
        ("max-width", "100%"),
      ] {
        assert_eq!(
          value(&document, dialog, property),
          expected,
          "{tag}: {property}"
        );
      }
      let (_, _, width, height) = rect(&document, overlay);
      assert_eq!((width, height), (0.0, 0.0), "{tag}");
    }
  }

  #[test]
  fn part_dialog_reaches_the_shadow_dialog() {
    for tag in TAGS {
      let mut document = document();
      document.add_adopted_stylesheet(&format!(
        "{tag}::part(dialog) {{ background-color: rgb(1, 2, 3); }}"
      ));
      let (overlay, _) = overlay(&mut document, tag);
      document.set_attribute(overlay, "visible", "");
      document.layout();
      let dialog = shadow_dialog(&document, overlay);
      assert_eq!(
        value(&document, dialog, "background-color"),
        "rgb(1, 2, 3)",
        "{tag}"
      );
    }
  }

  #[test]
  fn the_dialog_fills_the_viewport_and_only_the_first_child_renders() {
    for tag in TAGS {
      let mut document = document();
      let wrapper = child(
        &mut document,
        "view",
        "margin: 300px 0 0 40px; width: 50px; height: 50px; \
                 transform: translate(10px, 10px); overflow: clip",
      );
      let overlay = element_under(&mut document, wrapper, tag, "");
      let first = element_under(&mut document, overlay, "view", "width: 100px; height: 50px");
      let second = element_under(
        &mut document,
        overlay,
        "view",
        "display: flex; width: 30px; height: 30px",
      );
      document.set_attribute(overlay, "visible", "true");
      document.layout();
      let dialog = shadow_dialog(&document, overlay);
      assert_eq!(
        rect(&document, dialog),
        (0.0, 0.0, VIEWPORT.0, VIEWPORT.1),
        "{tag}"
      );
      assert_eq!(
        rect(&document, first_element(&document, dialog)),
        (0.0, 0.0, VIEWPORT.0, VIEWPORT.1),
        "{tag}: `.overlay-inner` fills the dialog"
      );
      assert_eq!(rect(&document, first), (0.0, 0.0, 100.0, 50.0), "{tag}");
      assert_eq!(display(&document, second), Display::None, "{tag}");
      assert!(document.bounding_client_rect(second).is_none(), "{tag}");
    }
  }

  #[test]
  fn the_first_child_through_a_wrapper_sits_at_the_viewport_s_top_left() {
    for tag in TAGS {
      let mut document = document();
      let overlay = child(&mut document, tag, "");
      let wrapper = element_under(&mut document, overlay, "wrapper", "");
      let first = element_under(&mut document, wrapper, "view", "width: 100px; height: 50px");
      let sibling = element_under(&mut document, wrapper, "view", "width: 30px; height: 20px");
      document.set_attribute(overlay, "visible", "");
      document.layout();
      assert_eq!(display(&document, wrapper), Display::Contents, "{tag}");
      assert_eq!(rect(&document, first), (0.0, 0.0, 100.0, 50.0), "{tag}");
      assert_ne!(display(&document, sibling), Display::None, "{tag}");
      assert_eq!(
        rect(&document, sibling),
        (0.0, 0.0, 30.0, 20.0),
        "{tag}: the sibling renders, in `.overlay-inner`'s flow"
      );
    }
  }

  #[test]
  fn events_pass_through_decides_whether_the_overlay_blocks_the_document() {
    const MODAL: (bool, bool, bool) = (true, false, true);
    const POPOVER: (bool, bool, bool) = (false, true, false);
    for tag in TAGS {
      let mut document = document();
      let (overlay, _) = overlay(&mut document, tag);
      let dialog = shadow_dialog(&document, overlay);
      let modal = |document: &mut LynxDocument| {
        document.layout();
        (
          matches(document, dialog, ":modal"),
          matches(document, dialog, ":popover-open"),
          matches(document, dialog, ":open"),
        )
      };
      document.set_attribute(overlay, "visible", "");
      assert!(document.in_top_layer(dialog), "{tag}");
      assert!(is_modal(&document, dialog), "{tag}");
      assert_eq!(modal(&mut document), MODAL, "{tag}");

      assert_eq!(value(&document, dialog, "pointer-events"), "auto", "{tag}");

      document.set_attribute(overlay, "events-pass-through", "");
      assert!(document.in_top_layer(dialog), "{tag}");
      assert!(!is_modal(&document, dialog), "{tag}");
      assert_eq!(modal(&mut document), POPOVER, "{tag}: a popover");
      for (property, expected) in [
        ("pointer-events", "none"),
        ("position", "fixed"),
        ("overflow-y", "scroll"),
        ("overscroll-behavior-y", "contain"),
      ] {
        assert_eq!(
          value(&document, dialog, property),
          expected,
          "{tag}: {property}"
        );
      }
      assert_eq!(rect(&document, dialog), (0.0, 0.0, VIEWPORT.0, VIEWPORT.1));
      document.set_attribute(overlay, "events-pass-through", "false");
      assert!(is_modal(&document, dialog), "{tag}: `\"false\"`");
      document.set_attribute(overlay, "events-pass-through", "true");
      assert!(!is_modal(&document, dialog), "{tag}");
      document.remove_attribute(overlay, "events-pass-through");
      assert!(is_modal(&document, dialog), "{tag}");
      assert_eq!(modal(&mut document), MODAL, "{tag}");
      assert_eq!(document.top_layer().count(), 1, "{tag}");

      document.remove_attribute(overlay, "visible");
      document.set_attribute(overlay, "events-pass-through", "");
      assert!(!document.in_top_layer(dialog), "{tag}: hidden stays out");
      document.set_attribute(overlay, "visible", "");
      assert!(document.in_top_layer(dialog), "{tag}");
      assert!(!is_modal(&document, dialog), "{tag}");
      assert_eq!(modal(&mut document), POPOVER, "{tag}");
      document.remove_attribute(overlay, "visible");
      assert_eq!(modal(&mut document), (false, false, false), "{tag}");
      assert!(!document.in_top_layer(dialog), "{tag}");
    }
  }

  #[test]
  fn an_event_at_the_dialog_reaches_the_page_as_one_at_the_overlay() {
    for tag in TAGS {
      let mut document = document();
      let page = document.document_element().id();
      let (overlay, _) = overlay(&mut document, tag);
      let dialog = shadow_dialog(&document, overlay);
      document.set_attribute(overlay, "visible", "");
      let steps = document.event_steps(dialog, true, true);
      let light: Vec<(NodeId, NodeId)> = steps
        .steps()
        .iter()
        .filter(|step| !step.capture && [overlay, page].contains(&step.node))
        .map(|step| (step.node, step.target))
        .collect();
      assert_eq!(
        light,
        vec![(overlay, overlay), (page, overlay)],
        "{tag}: the host is the target outside the shadow tree"
      );
    }
  }

  #[test]
  fn visible_transitions_queue_showoverlay_and_dismissoverlay() {
    for tag in TAGS {
      for removal in [None, Some("false")] {
        let (mut document, events) = with_component_events(PageConfig::default());
        let (overlay, _) = overlay(&mut document, tag);
        let dialog = shadow_dialog(&document, overlay);
        assert_eq!(queued(&events), vec![], "{tag}");
        document.set_attribute(overlay, "visible", "true");
        assert_eq!(queued(&events), vec![(overlay, "showoverlay")], "{tag}");
        document.set_attribute(overlay, "visible", "");
        assert_eq!(queued(&events), vec![], "{tag}: still shown");
        document.set_attribute(overlay, "events-pass-through", "");
        assert_eq!(
          queued(&events),
          vec![(dialog, "close")],
          "{tag}: nothing at the host for pass-through"
        );
        match removal {
          None => document.remove_attribute(overlay, "visible"),
          Some(value) => document.set_attribute(overlay, "visible", value),
        }
        assert!(!document.in_top_layer(dialog), "{tag}: {removal:?}");
        assert_eq!(
          queued(&events),
          vec![(overlay, "dismissoverlay")],
          "{tag}: {removal:?}: a popover hides with no `close`"
        );
        document.set_attribute(overlay, "visible", "false");
        assert_eq!(queued(&events), vec![], "{tag}: already hidden");

        document.remove_attribute(overlay, "events-pass-through");
        document.set_attribute(overlay, "visible", "");
        assert_eq!(queued(&events), vec![(overlay, "showoverlay")], "{tag}");
        match removal {
          None => document.remove_attribute(overlay, "visible"),
          Some(value) => document.set_attribute(overlay, "visible", value),
        }
        assert_eq!(
          queued(&events),
          vec![(dialog, "close"), (overlay, "dismissoverlay")],
          "{tag}: {removal:?}"
        );
      }
    }
  }

  #[test]
  fn connection_shows_a_visible_overlay_and_removal_fires_nothing() {
    for tag in TAGS {
      let (mut document, events) = with_component_events(PageConfig::default());
      let page = document.document_element().id();
      let overlay = document.create_element(tag);
      let dialog = shadow_dialog(&document, overlay);
      document.set_attribute(overlay, "visible", "");
      assert!(!document.in_top_layer(dialog), "{tag}");
      assert_eq!(queued(&events), vec![], "{tag}: disconnected");

      document.append_child(page, overlay);
      assert!(document.in_top_layer(dialog), "{tag}");
      assert!(is_modal(&document, dialog), "{tag}");
      assert_eq!(queued(&events), vec![(overlay, "showoverlay")], "{tag}");

      document.remove_element(overlay);
      assert!(!document.in_top_layer(dialog), "{tag}");
      assert_eq!(queued(&events), vec![], "{tag}: removal fires nothing");

      document.append_child(page, overlay);
      assert!(document.in_top_layer(dialog), "{tag}");
      assert!(is_modal(&document, dialog), "{tag}");
      assert_eq!(
        queued(&events),
        vec![(dialog, "close"), (overlay, "showoverlay")],
        "{tag}: reconnected"
      );

      document.remove_element(overlay);
      document.remove_attribute(overlay, "visible");
      document.append_child(page, overlay);
      document.layout();
      assert!(!document.in_top_layer(dialog), "{tag}");
      assert!(!matches(&document, dialog, ":open"), "{tag}");
      assert_eq!(display(&document, dialog), Display::None, "{tag}");
      assert_eq!(queued(&events), vec![(dialog, "close")], "{tag}");

      document.set_attribute(overlay, "events-pass-through", "");
      document.set_attribute(overlay, "visible", "");
      assert!(document.popover_showing(dialog), "{tag}");
      document.remove_element(overlay);
      assert!(!document.popover_showing(dialog), "{tag}");
      document.append_child(page, overlay);
      assert!(document.popover_showing(dialog), "{tag}");
      assert_eq!(
        queued(&events),
        vec![(overlay, "showoverlay"), (overlay, "showoverlay")],
        "{tag}"
      );

      let hidden = document.create_element(tag);
      document.set_attribute(hidden, "visible", "false");
      document.append_child(page, hidden);
      assert!(
        !document.in_top_layer(shadow_dialog(&document, hidden)),
        "{tag}"
      );
      assert_eq!(queued(&events), vec![], "{tag}");
    }
  }

  #[test]
  fn a_shown_overlay_made_pass_through_while_detached_still_hides() {
    for tag in TAGS {
      let (mut document, events) = with_component_events(PageConfig::default());
      let page = document.document_element().id();
      let (overlay, content) = overlay(&mut document, tag);
      let dialog = shadow_dialog(&document, overlay);
      document.set_attribute(overlay, "visible", "");
      document.remove_element(overlay);
      document.set_attribute(overlay, "events-pass-through", "");
      queued(&events);
      document.append_child(page, overlay);
      assert!(document.popover_showing(dialog), "{tag}");
      assert!(!matches(&document, dialog, ":open"), "{tag}");
      assert_eq!(
        queued(&events),
        vec![(dialog, "close"), (overlay, "showoverlay")],
        "{tag}"
      );

      document.remove_attribute(overlay, "visible");
      document.layout();
      assert!(!document.in_top_layer(dialog), "{tag}");
      assert_eq!(display(&document, dialog), Display::None, "{tag}");
      assert!(document.bounding_client_rect(content).is_none(), "{tag}");
      assert_eq!(queued(&events), vec![(overlay, "dismissoverlay")], "{tag}");
    }
  }

  #[test]
  fn overlays_stack_in_the_order_they_were_shown() {
    let mut document = document();
    let (first, _) = overlay(&mut document, OVERLAY_TAG);
    let (second, _) = overlay(&mut document, X_OVERLAY_TAG);
    document.set_attribute(second, "visible", "");
    document.set_attribute(first, "visible", "");
    let layer: Vec<NodeId> = document
      .top_layer()
      .map(crate::link::TopLayerEntry::element)
      .collect();
    assert_eq!(
      layer,
      vec![
        shadow_dialog(&document, second),
        shadow_dialog(&document, first)
      ]
    );
  }
}

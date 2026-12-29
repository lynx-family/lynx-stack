// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Restyle damage — what a style change means for downstream layout/paint.

use stylo::properties::ComputedValues;
use stylo::servo::restyle_damage::ServoRestyleDamage;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct StyleDamage(ServoRestyleDamage);

impl StyleDamage {
  pub(crate) fn from_style_change(
    mut damage: ServoRestyleDamage,
    paragraph_limits_changed: bool,
    paint_only: bool,
  ) -> Option<Self> {
    if paragraph_limits_changed {
      damage.insert(ServoRestyleDamage::RELAYOUT);
    } else if damage == ServoRestyleDamage::REPAINT && !paint_only {
      damage.insert(ServoRestyleDamage::REBUILD_STACKING_CONTEXT);
    }
    (!damage.is_empty()).then_some(Self(damage))
  }

  #[must_use]
  pub(crate) fn is_paint_only(self) -> bool {
    self.0 == ServoRestyleDamage::REPAINT
  }

  #[must_use]
  pub(crate) fn needs_relayout(self) -> bool {
    self.0.contains(ServoRestyleDamage::RELAYOUT)
  }

  #[must_use]
  #[cfg(test)]
  fn needs_overflow_recalculation(self) -> bool {
    self.0.contains(ServoRestyleDamage::RECALCULATE_OVERFLOW)
  }

  #[must_use]
  #[cfg(test)]
  fn needs_stacking_context_rebuild(self) -> bool {
    self
      .0
      .contains(ServoRestyleDamage::REBUILD_STACKING_CONTEXT)
  }

  #[must_use]
  #[cfg(test)]
  fn needs_repaint(self) -> bool {
    self.0.contains(ServoRestyleDamage::REPAINT)
  }
}

#[inline]
fn struct_eq<S: PartialEq>(a: &S, b: &S) -> bool {
  std::ptr::eq(a, b) || a == b
}

pub(crate) fn is_paint_only_change(
  old: &ComputedValues,
  new: &ComputedValues,
  paragraph_limits_changed: bool,
  inline_truncation_changed: bool,
) -> bool {
  if paragraph_limits_changed || inline_truncation_changed {
    return false;
  }
  if old.effective_zoom != new.effective_zoom || old.writing_mode != new.writing_mode {
    return false;
  }
  if !(struct_eq(old.get_box(), new.get_box())
    && struct_eq(old.get_column(), new.get_column())
    && struct_eq(old.get_counters(), new.get_counters())
    && struct_eq(old.get_font(), new.get_font())
    && struct_eq(old.get_inherited_svg(), new.get_inherited_svg())
    && struct_eq(old.get_margin(), new.get_margin())
    && struct_eq(old.get_padding(), new.get_padding())
    && struct_eq(old.get_position(), new.get_position())
    && struct_eq(old.get_svg(), new.get_svg())
    && struct_eq(old.get_ui(), new.get_ui()))
  {
    return false;
  }
  let (old_border, new_border) = (old.get_border(), new.get_border());
  if !std::ptr::eq(old_border, new_border)
    && (old_border.border_top_width != new_border.border_top_width
      || old_border.border_right_width != new_border.border_right_width
      || old_border.border_bottom_width != new_border.border_bottom_width
      || old_border.border_left_width != new_border.border_left_width
      || old_border.border_top_style != new_border.border_top_style
      || old_border.border_right_style != new_border.border_right_style
      || old_border.border_bottom_style != new_border.border_bottom_style
      || old_border.border_left_style != new_border.border_left_style
      || old_border.border_top_left_radius != new_border.border_top_left_radius
      || old_border.border_top_right_radius != new_border.border_top_right_radius
      || old_border.border_bottom_right_radius != new_border.border_bottom_right_radius
      || old_border.border_bottom_left_radius != new_border.border_bottom_left_radius)
  {
    return false;
  }
  let (old_effects, new_effects) = (old.get_effects(), new.get_effects());
  if !std::ptr::eq(old_effects, new_effects)
    && (old_effects.opacity.to_bits() != new_effects.opacity.to_bits()
      || old_effects.filter != new_effects.filter
      || old_effects.backdrop_filter != new_effects.backdrop_filter
      || old_effects.mix_blend_mode != new_effects.mix_blend_mode)
  {
    return false;
  }
  let (old_text, new_text) = (old.get_text(), new.get_text());
  if !std::ptr::eq(old_text, new_text) && old_text.text_overflow != new_text.text_overflow {
    return false;
  }
  let (old_inherited_text, new_inherited_text) =
    (old.get_inherited_text(), new.get_inherited_text());
  if !std::ptr::eq(old_inherited_text, new_inherited_text)
    && (old_inherited_text.letter_spacing != new_inherited_text.letter_spacing
      || old_inherited_text.text_align != new_inherited_text.text_align
      || old_inherited_text.text_indent != new_inherited_text.text_indent
      || old_inherited_text.word_break != new_inherited_text.word_break
      || old_inherited_text._webkit_text_stroke_width
        != new_inherited_text._webkit_text_stroke_width
      || old_inherited_text.forced_color_adjust != new_inherited_text.forced_color_adjust
      || old_inherited_text._webkit_text_security != new_inherited_text._webkit_text_security
      || old_inherited_text.text_wrap_mode != new_inherited_text.text_wrap_mode
      || old_inherited_text.text_wrap_style != new_inherited_text.text_wrap_style
      || old_inherited_text.white_space_collapse != new_inherited_text.white_space_collapse)
  {
    return false;
  }
  let (old_ui, new_ui) = (old.get_inherited_ui(), new.get_inherited_ui());
  if !std::ptr::eq(old_ui, new_ui) && old_ui.pointer_events != new_ui.pointer_events {
    return false;
  }
  let (old_inherited_box, new_inherited_box) = (old.get_inherited_box(), new.get_inherited_box());
  std::ptr::eq(old_inherited_box, new_inherited_box)
    || (old_inherited_box.writing_mode == new_inherited_box.writing_mode
      && old_inherited_box.visibility == new_inherited_box.visibility
      && old_inherited_box.direction == new_inherited_box.direction
      && old_inherited_box.text_orientation == new_inherited_box.text_orientation)
}

#[cfg(test)]
mod tests {
  use super::StyleDamage;
  use crate::test_common::{Doc, rgb};
  use crate::tree::document::NodeId;

  type DamageSummary = Vec<(NodeId, StyleDamage)>;

  fn flush(doc: &mut Doc) -> DamageSummary {
    let mut summary = Vec::new();
    doc
      .dom
      .flush_styles_with_damage_sink(&mut |node_id, damage| {
        summary.push((node_id, damage));
      });
    summary
  }

  fn damage_of(summary: &DamageSummary, id: NodeId) -> Option<StyleDamage> {
    summary
      .iter()
      .find_map(|&(node_id, damage)| (node_id == id).then_some(damage))
  }

  #[test]
  fn class_flip_on_color_rule_reports_repaint_only() {
    let mut doc = Doc::with_css(".hot { color: rgb(255, 0, 0) }");
    let el = doc.el(doc.root, "view");
    let initial = flush(&mut doc);
    assert!(initial.is_empty(), "initial styling produces no damage");

    doc.add_class(el, "hot");
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, el).expect("the flipped node carries damage");
    assert!(damage.needs_repaint());
    assert!(!damage.needs_relayout());
    assert!(!damage.needs_overflow_recalculation());
    assert!(!damage.needs_stacking_context_rebuild());
    assert_eq!(summary.len(), 1, "only the flipped node is damaged");
  }

  #[test]
  fn class_flip_on_width_rule_reports_relayout() {
    let mut doc = Doc::with_css(".wide { width: 100px }");
    let el = doc.el(doc.root, "view");
    flush(&mut doc);

    doc.add_class(el, "wide");
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, el).expect("the flipped node carries damage");
    assert!(damage.needs_relayout());
    assert!(damage.needs_repaint());
    assert!(damage.needs_overflow_recalculation());
  }

  #[test]
  fn inline_width_change_reports_relayout() {
    let mut doc = Doc::new();
    let el = doc.el(doc.root, "view");
    doc.set_inline(el, "width: 10px");
    let initial = flush(&mut doc);
    assert!(initial.is_empty(), "initial styling produces no damage");

    doc.set_inline(el, "width: 20px");
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, el).expect("the inline width change carries damage");
    assert!(damage.needs_relayout());
  }

  #[test]
  fn registered_non_inherited_custom_property_change_reports_repaint_only() {
    let mut doc = Doc::with_css(
      "@property --limit { syntax: '<integer>'; inherits: false; initial-value: -1; }",
    );
    let el = doc.el(doc.root, "view");
    let child = doc.el(el, "view");
    doc.dom.set_inline_style_property(el, "--limit", "1");
    flush(&mut doc);
    assert_eq!(doc.value(el, "--limit"), "1");
    assert_eq!(doc.value(child, "--limit"), "-1");

    doc.dom.set_inline_style_property(el, "--limit", "2");
    let summary = flush(&mut doc);
    let damage = damage_of(&summary, el).expect("the registered property changed");
    assert!(damage.needs_repaint());
    assert!(!damage.needs_relayout());
    assert_eq!(doc.value(el, "--limit"), "2");
    assert_eq!(doc.value(child, "--limit"), "-1");
  }

  #[test]
  fn paragraph_limit_damage_tracks_effective_values() {
    for (property, initial) in [
      ("--lynx-text-maxline", "0"),
      ("--lynx-text-maxlength", "-1"),
    ] {
      let mut doc = Doc::with_css(&format!(
        "@property {property} {{ syntax: '<integer>'; inherits: false; initial-value: {initial}; }}"
      ));
      doc.define_lynx_text("text");
      let label = doc.el(doc.root, "text.label");
      flush(&mut doc);

      for (value, computed, relayout) in [
        ("1", "1", true),
        ("01", "1", false),
        ("2", "2", true),
        ("2px", initial, true),
        ("invalid", initial, false),
        ("calc(1 + 1)", "2", true),
        ("calc(1.5)", "2", false),
        ("1.5", initial, true),
        ("-1", "-1", false),
      ] {
        doc.dom.set_inline_style_property(label, property, value);
        let summary = flush(&mut doc);
        assert_eq!(doc.value(label, property), computed, "{property}: {value}");
        let damage = damage_of(&summary, label);
        if let Some(damage) = damage {
          assert!(damage.needs_repaint());
        }
        assert_eq!(
          damage.is_some_and(StyleDamage::needs_relayout),
          relayout,
          "{property}: changing to {value}"
        );
      }
    }
  }

  #[test]
  fn empty_flip_structural_path_reports_relayout() {
    let mut doc = Doc::with_css(".box:empty { height: 50px }");
    let box_id = doc.el(doc.root, "view.box");
    flush(&mut doc);
    assert_eq!(doc.value(box_id, "height"), "50px");

    let child = doc.el(box_id, "view");
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, box_id).expect(":empty flip damages the container");
    assert!(damage.needs_relayout());
    assert_eq!(doc.value(box_id, "height"), "auto");
    assert!(damage_of(&summary, child).is_none());
  }

  #[test]
  fn edge_child_structural_path_reports_relayout() {
    let mut doc = Doc::with_css(".list > view:first-child { width: 30px }");
    let list = doc.el(doc.root, "view.list");
    let first = doc.el(list, "view");
    flush(&mut doc);
    assert_eq!(doc.value(first, "width"), "30px");

    let new_first = doc.dom.create_element("view");
    doc.dom.insert_before(list, new_first, Some(first));
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, first).expect("displaced first-child re-styles");
    assert!(damage.needs_relayout());
    assert_eq!(doc.value(first, "width"), "auto");
    assert_eq!(doc.value(new_first, "width"), "30px");
  }

  #[test]
  fn damage_is_cleared_after_harvest() {
    let mut doc = Doc::with_css(".wide { width: 100px }");
    let el = doc.el(doc.root, "view");
    flush(&mut doc);

    doc.add_class(el, "wide");
    let first = flush(&mut doc);
    assert!(!first.is_empty(), "the incremental flush reports damage");

    let second = flush(&mut doc);
    assert!(second.is_empty(), "damage must not survive the harvest");
  }

  #[test]
  fn display_none_flip_reports_relayout_and_leaves_no_stale_state() {
    let mut doc = Doc::with_css(".gone { display: none }");
    let parent = doc.el(doc.root, "view");
    let child = doc.el(parent, "view");
    flush(&mut doc);
    assert!(doc.dom.get(child).unwrap().computed_style().is_some());

    doc.add_class(parent, "gone");
    let summary = flush(&mut doc);
    let damage = damage_of(&summary, parent).expect("the display flip damages the node");
    assert!(damage.needs_relayout());

    let second = flush(&mut doc);
    assert!(second.is_empty(), "no stale damage from the pruned subtree");
  }

  #[test]
  fn sibling_invalidation_damage_is_harvested_and_cleared() {
    let mut doc = Doc::with_css(".a + .b { color: rgb(255, 0, 0) }");
    let a = doc.el(doc.root, "view");
    let b = doc.el(doc.root, "view.b");
    let initial = flush(&mut doc);
    assert!(initial.is_empty(), "initial styling produces no damage");
    assert_ne!(doc.color(b), rgb(255, 0, 0));

    doc.add_class(a, "a");
    let summary = flush(&mut doc);

    let damage = damage_of(&summary, b).expect("the invalidated sibling carries damage");
    assert!(damage.needs_repaint());
    assert!(!damage.needs_relayout());
    assert_eq!(doc.color(b), rgb(255, 0, 0));

    let second = flush(&mut doc);
    assert!(second.is_empty(), "no leaked damage after the flush");
  }

  #[test]
  fn pure_paint_properties_report_repaint_only() {
    for (initial, updated, label) in [
      ("color: rgb(0, 0, 0);", "color: rgb(255, 0, 0);", "color"),
      (
        "background-color: rgb(0, 0, 0);",
        "background-color: rgb(0, 128, 255);",
        "background-color",
      ),
      (
        "background-image: linear-gradient(red, blue);",
        "background-image: linear-gradient(green, yellow);",
        "background-image",
      ),
      (
        "outline: 2px solid rgb(0, 0, 0);",
        "outline: 2px solid rgb(0, 200, 0);",
        "outline-color",
      ),
      (
        "outline: 2px solid rgb(0, 0, 0);",
        "outline: 4px dashed rgb(0, 200, 0);",
        "outline-width-style",
      ),
      (
        "background-position: 0px 0px;",
        "background-position: 10px 20px;",
        "background-position",
      ),
    ] {
      let mut doc = Doc::new();
      let el = doc.el(doc.root, "view");
      doc.set_inline(el, initial);
      flush(&mut doc);

      doc.set_inline(el, updated);
      let summary = flush(&mut doc);

      let damage =
        damage_of(&summary, el).unwrap_or_else(|| panic!("{label}: expected repaint damage"));
      assert!(damage.is_paint_only(), "{label}: must be paint-only");
      assert!(damage.needs_repaint(), "{label}: must need repaint");
      assert!(
        !damage.needs_relayout(),
        "{label}: must not invalidate layout"
      );
      assert!(
        !damage.needs_stacking_context_rebuild(),
        "{label}: must not rebuild stacking contexts"
      );
      assert!(
        !damage.needs_overflow_recalculation(),
        "{label}: must not recalculate overflow"
      );
    }
  }

  #[test]
  fn stylo_higher_damage_is_never_downgraded_to_repaint() {
    use stylo::servo::restyle_damage::ServoRestyleDamage;

    for (raw, label) in [
      (ServoRestyleDamage::RELAYOUT, "RELAYOUT"),
      (
        ServoRestyleDamage::RECALCULATE_OVERFLOW,
        "RECALCULATE_OVERFLOW",
      ),
      (
        ServoRestyleDamage::REBUILD_STACKING_CONTEXT,
        "REBUILD_STACKING_CONTEXT",
      ),
    ] {
      let damage = StyleDamage::from_style_change(raw, false, true)
        .unwrap_or_else(|| panic!("{label}: expected damage"));
      assert!(
        !damage.is_paint_only(),
        "{label}: must not downgrade to paint-only"
      );
      assert_eq!(damage.0, raw, "{label}: must preserve Stylo damage bits");
    }

    for (initial, updated, expect_relayout, expect_overflow, label) in [
      (
        "border: 4px solid rgb(0, 0, 0);",
        "border: 4px solid rgb(255, 0, 0);",
        true,
        true,
        "border-color",
      ),
      (
        "box-shadow: 0 2px 4px rgb(0, 0, 0);",
        "box-shadow: 0 4px 8px rgb(255, 0, 0);",
        true,
        true,
        "box-shadow",
      ),
      (
        "text-decoration-line: underline; text-decoration-color: rgb(0, 0, 0);",
        "text-decoration-line: underline; text-decoration-color: rgb(255, 0, 0);",
        false,
        true,
        "text-decoration-color",
      ),
    ] {
      let mut doc = Doc::new();
      let el = doc.el(doc.root, "view");
      doc.set_inline(el, initial);
      flush(&mut doc);

      doc.set_inline(el, updated);
      let summary = flush(&mut doc);
      let damage =
        damage_of(&summary, el).unwrap_or_else(|| panic!("{label}: expected style damage"));
      assert!(!damage.is_paint_only(), "{label}: must not downgrade");
      assert_eq!(
        damage.needs_relayout(),
        expect_relayout,
        "{label}: relayout"
      );
      assert_eq!(
        damage.needs_overflow_recalculation(),
        expect_overflow,
        "{label}: overflow"
      );
    }
  }

  #[test]
  fn non_paint_only_repaint_upgrades_to_stacking_context_rebuild() {
    use stylo::servo::restyle_damage::ServoRestyleDamage;

    let upgraded = StyleDamage::from_style_change(ServoRestyleDamage::REPAINT, false, false)
      .expect("REPAINT + !paint_only must emit damage");
    assert!(upgraded.needs_stacking_context_rebuild());
    assert!(!upgraded.needs_relayout());
    assert!(!upgraded.is_paint_only());

    for (initial, updated, label) in [
      ("opacity: 0.5;", "opacity: 0.8;", "opacity 0.5->0.8"),
      (
        "filter: blur(2px);",
        "filter: blur(4px);",
        "filter blur->blur",
      ),
      (
        "backdrop-filter: none;",
        "backdrop-filter: blur(2px);",
        "backdrop-filter",
      ),
      (
        "pointer-events: auto;",
        "pointer-events: none;",
        "pointer-events",
      ),
    ] {
      let mut doc = Doc::new();
      let el = doc.el(doc.root, "view");
      doc.set_inline(el, initial);
      flush(&mut doc);

      doc.set_inline(el, updated);
      let summary = flush(&mut doc);
      let damage = damage_of(&summary, el).unwrap_or_else(|| panic!("{label}: expected damage"));
      assert!(
        damage.needs_stacking_context_rebuild(),
        "{label}: must rebuild stacking context"
      );
      assert!(!damage.is_paint_only(), "{label}: must not stay paint-only");
    }
  }

  #[test]
  fn visual_tree_and_layout_properties_are_rejected_as_paint_only() {
    for (initial, updated, label) in [
      (
        "position: relative; z-index: 1;",
        "position: relative; z-index: 2;",
        "z-index",
      ),
      ("opacity: 1;", "opacity: 0.5;", "opacity 1->0.5"),
      ("opacity: 0.5;", "opacity: 0.8;", "opacity 0.5->0.8"),
      (
        "transform: translateX(0px);",
        "transform: translateX(10px);",
        "transform",
      ),
      ("filter: none;", "filter: blur(2px);", "filter none->blur"),
      (
        "filter: blur(2px);",
        "filter: blur(4px);",
        "filter blur->blur",
      ),
      (
        "backdrop-filter: none;",
        "backdrop-filter: blur(2px);",
        "backdrop-filter",
      ),
      ("visibility: visible;", "visibility: hidden;", "visibility"),
      (
        "pointer-events: auto;",
        "pointer-events: none;",
        "pointer-events",
      ),
      (
        "border-radius: 0px;",
        "border-radius: 8px;",
        "border-radius",
      ),
      ("overflow: visible;", "overflow: hidden;", "overflow"),
      ("width: 10px;", "width: 20px;", "width"),
      ("fill: rgb(0, 0, 0);", "fill: rgb(255, 0, 0);", "fill"),
      ("stroke-width: 1px;", "stroke-width: 2px;", "stroke-width"),
    ] {
      let mut doc = Doc::new();
      let el = doc.el(doc.root, "view");
      doc.set_inline(el, initial);
      flush(&mut doc);
      let old = doc
        .dom
        .get(el)
        .and_then(crate::tree::node::Node::computed_style)
        .expect("old style");

      doc.set_inline(el, updated);
      flush(&mut doc);
      let new = doc
        .dom
        .get(el)
        .and_then(crate::tree::node::Node::computed_style)
        .expect("new style");

      assert!(
        !super::is_paint_only_change(&old, &new, false, false),
        "{label}: must NOT be classified as paint-only"
      );
    }
  }
}

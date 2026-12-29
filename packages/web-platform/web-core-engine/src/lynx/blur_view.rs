// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `blur-view` component: the container whose `blur-radius` attribute
//! blurs what is behind it.
//!
//! `backdrop-filter` is implemented, W3C-style, in the cascade, and the element a host
//! draws the box with gets the computed value: the attribute is
//! reflected as a `backdrop-filter: blur(…)` presentational hint. Native
//! registers `blur-view` and web-core `x-blur-view`, which a compiled
//! `.web.bundle` writes into the tree verbatim, so both names are defined.
//!
//! The radius is a CSS length, not a number. web-core and iOS drop the unit,
//! Android and Harmony honor it. Unit conversion is the styling engine's job,
//! so the attribute's text goes into the cascade as a CSS length. Only a bare
//! number is rewritten (`25` to `25px`), since it is not a CSS length and
//! every reference reads it as pixels.
//!
//! The hint setter treats an invalid value as a no-op, which would leave an
//! earlier radius standing, and the grammar that decides validity is the
//! patched stylo's; so every write clears the hint first and then sets it.
//!
//! The UA sheet treats both tags as views, as native does (its blur view is a
//! view to layout). web-core makes `x-blur-view` a row flex container that
//! always clips; matching that would need a per-tag `!important` exception,
//! which the sheet forbids. The author's own `backdrop-filter` outranks the
//! attribute, which is web-core's ordering too.
//!
//! Every platform-only property (`blur-effect`, the glass options, …) is
//! ignored, as web-core ignores them. Backgrounds and borders paint normally,
//! as in web-core and unlike iOS, where the view is a `UIVisualEffectView`.

use std::borrow::Cow;

use crate::link::{CustomElement, NodeId};

use super::LynxDocument;

pub(super) const BLUR_VIEW_TAG: &str = "blur-view";
pub(super) const X_BLUR_VIEW_TAG: &str = "x-blur-view";

const BLUR_RADIUS_ATTRIBUTE: &str = "blur-radius";
const BACKDROP_FILTER: &str = "backdrop-filter";

pub(super) fn define(document: &mut LynxDocument) {
  for tag in [BLUR_VIEW_TAG, X_BLUR_VIEW_TAG] {
    document.define(tag, Box::new(BlurView));
  }
}

struct BlurView;

impl CustomElement for BlurView {
  fn observed_attributes(&self) -> Vec<String> {
    vec![BLUR_RADIUS_ATTRIBUTE.to_owned()]
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    debug_assert_eq!(
      name, BLUR_RADIUS_ATTRIBUTE,
      "`blur-view` observes `blur-radius` alone"
    );
    document.set_presentational_hint(element, BACKDROP_FILTER, "");
    let Some(radius) = new.map(str::trim).filter(|value| !value.is_empty()) else {
      return;
    };
    document.set_presentational_hint(
      element,
      BACKDROP_FILTER,
      &format!("blur({})", blur_length(radius)),
    );
  }
}

fn blur_length(value: &str) -> Cow<'_, str> {
  match value.parse::<f32>() {
    Ok(number) if number.is_finite() && number >= 0.0 => Cow::Owned(format!("{number}px")),
    _ => Cow::Borrowed(value),
  }
}

#[cfg(test)]
mod tests {
  use crate::link::NodeId;
  use crate::link::stylo::values::computed::Filter;

  use super::super::LynxDocument;
  use super::super::test_support::{child, document, element_under, style_of};
  use super::{BLUR_RADIUS_ATTRIBUTE, BLUR_VIEW_TAG, X_BLUR_VIEW_TAG};

  const TAGS: [&str; 2] = [BLUR_VIEW_TAG, X_BLUR_VIEW_TAG];

  const TWENTY_RPX: f32 = 628.0 / 60.0;
  const TWO_VW: f32 = 471.0 / 60.0;

  fn blur_radius(document: &LynxDocument, element: NodeId) -> Option<f32> {
    let style = style_of(document, element);
    let filters = &style.get_effects().backdrop_filter.0;
    assert!(
      filters.len() <= 1,
      "the reflection writes one filter function, not {filters:?}"
    );
    filters.first().map(|filter| match filter {
      Filter::Blur(radius) => radius.0.px(),
      other => panic!("the reflection writes `blur()`, not {other:?}"),
    })
  }

  fn blurred(document: &mut LynxDocument, tag: &str, style: &str, radius: &str) -> NodeId {
    let element = child(document, tag, style);
    document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, radius);
    document.layout();
    element
  }

  #[test]
  fn a_bare_radius_becomes_one_blur_in_pixels() {
    for tag in TAGS {
      let mut document = document();
      let element = blurred(&mut document, tag, "", "25");
      assert_eq!(
        blur_radius(&document, element),
        Some(25.0),
        "web-core's `parseFloat` and every native platform read an \
                 unsuffixed radius as pixels: {tag}"
      );
    }
  }

  #[test]
  fn a_number_is_a_radius_however_it_is_spelled() {
    for (written, expected) in [
      ("5.", 5.0),
      ("+5", 5.0),
      (".5", 0.5),
      ("5e0", 5.0),
      ("0", 0.0),
    ] {
      let mut document = document();
      let element = blurred(&mut document, BLUR_VIEW_TAG, "", written);
      assert_eq!(
        blur_radius(&document, element),
        Some(expected),
        "{written:?} is a number both references read as pixels"
      );
    }
  }

  #[test]
  fn a_unit_resolves_through_the_cascade() {
    let mut document = document();
    let relative = blurred(&mut document, BLUR_VIEW_TAG, "font-size: 20px", "1.5em");
    let viewport = blurred(&mut document, BLUR_VIEW_TAG, "", "20rpx");
    let percent = blurred(&mut document, BLUR_VIEW_TAG, "", "2vw");
    document.layout();

    assert_eq!(
      blur_radius(&document, relative),
      Some(30.0),
      "`em` resolves against the element's own font size"
    );
    let rpx = blur_radius(&document, viewport).expect("`rpx` is a length the patched stylo knows");
    assert!(
      (rpx - TWENTY_RPX).abs() < 1e-4,
      "1rpx = viewport width / 750: {rpx} is not {TWENTY_RPX}"
    );
    let vw = blur_radius(&document, percent).expect("`vw` is a length");
    assert!(
      (vw - TWO_VW).abs() < 1e-4,
      "`vw` resolves against the viewport: {vw} is not {TWO_VW}"
    );
  }

  #[test]
  fn a_missing_or_rejected_radius_leaves_no_backdrop_filter() {
    for tag in TAGS {
      let mut document = document();
      let element = child(&mut document, tag, "");
      document.layout();
      assert_eq!(
        blur_radius(&document, element),
        None,
        "a blur view with no attribute filters nothing: {tag}"
      );

      document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, "25");
      document.remove_attribute(element, BLUR_RADIUS_ATTRIBUTE);
      document.layout();
      assert_eq!(
        blur_radius(&document, element),
        None,
        "removing the attribute removes the hint: {tag}"
      );

      for rejected in [
        "", " ", "abc", "-4px", "-4", "10qq", "inf", "NaN", "none", "25px)",
      ] {
        document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, "25");
        document.layout();
        assert_eq!(blur_radius(&document, element), Some(25.0), "{tag}");

        document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, rejected);
        document.layout();
        assert_eq!(
          blur_radius(&document, element),
          None,
          "a rejected radius clears the hint rather than keeping the \
                     one before it: {tag} {rejected:?}"
        );
      }
    }
  }

  #[test]
  fn a_radius_cannot_smuggle_in_a_second_declaration() {
    let mut document = document();
    let element = blurred(
      &mut document,
      BLUR_VIEW_TAG,
      "",
      "10px); background-color: rgb(255 0 0",
    );

    assert_eq!(blur_radius(&document, element), None);
    assert_eq!(
      style_of(&document, element)
        .get_background()
        .background_color,
      crate::link::stylo::values::computed::Color::TRANSPARENT_BLACK,
      "nothing but `backdrop-filter` is ever written"
    );
  }

  #[test]
  fn a_padded_radius_is_the_same_radius() {
    let mut document = document();
    let element = blurred(&mut document, BLUR_VIEW_TAG, "", "  7px\n");
    assert_eq!(blur_radius(&document, element), Some(7.0));
  }

  #[test]
  fn author_style_outranks_the_attribute() {
    let mut document = document();
    let element = blurred(
      &mut document,
      BLUR_VIEW_TAG,
      "backdrop-filter: blur(2px)",
      "25",
    );
    assert_eq!(
      blur_radius(&document, element),
      Some(2.0),
      "inline style outranks a presentational hint"
    );

    let sheeted = blurred(&mut document, X_BLUR_VIEW_TAG, "", "25");
    document.set_attribute(sheeted, "class", "frosted");
    document.add_adopted_stylesheet(".frosted { backdrop-filter: blur(3px); }");
    document.layout();
    assert_eq!(
      blur_radius(&document, sheeted),
      Some(3.0),
      "an author rule outranks a presentational hint too"
    );
  }

  #[test]
  fn a_blur_radius_on_another_tag_is_not_a_backdrop_filter() {
    let mut document = document();
    for tag in ["view", "image", "text", "scroll-view"] {
      let element = child(&mut document, tag, "");
      document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, "25");
      document.layout();
      assert_eq!(blur_radius(&document, element), None, "{tag}");
    }
  }

  #[test]
  fn a_blurred_box_captures_its_fixed_descendants() {
    for (radius, expected) in [("25", 10.0), ("", -50.0)] {
      let mut document = document();
      let host = blurred(
        &mut document,
        BLUR_VIEW_TAG,
        "width: 200px; height: 120px; margin-left: 60px",
        radius,
      );
      let fixed = element_under(
        &mut document,
        host,
        "view",
        "position: fixed; left: 10px; top: 20px; width: 30px; height: 40px",
      );
      document.layout();

      let layout = document
        .rounded_layout(fixed)
        .expect("the child is laid out");
      assert!(
        (layout.location.x - expected).abs() < f32::EPSILON,
        "radius {radius:?}: {} is not {expected}",
        layout.location.x
      );
    }
  }

  #[test]
  fn a_blur_view_lays_its_children_out() {
    for tag in TAGS {
      let mut document = document();
      let host = blurred(&mut document, tag, "width: 200px; height: 120px", "25");
      let inner = element_under(&mut document, host, "view", "width: 40px; height: 30px");
      document.layout();

      let layout = document.rounded_layout(inner).expect("laid out");
      assert!(
        (layout.size.width - 40.0).abs() < f32::EPSILON
          && (layout.size.height - 30.0).abs() < f32::EPSILON,
        "a blur view is a container, not a leaf: {tag}"
      );
    }
  }

  #[test]
  fn the_two_tag_names_behave_identically() {
    let mut document = document();
    let native = child(&mut document, BLUR_VIEW_TAG, "");
    let web = child(&mut document, X_BLUR_VIEW_TAG, "");
    for element in [native, web] {
      document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, "12px");
    }
    document.layout();

    assert_eq!(blur_radius(&document, native), Some(12.0));
    assert_eq!(
      blur_radius(&document, native),
      blur_radius(&document, web),
      "`blur-view` and `x-blur-view` are the same component"
    );
    assert_eq!(
      *style_of(&document, native).get_display(),
      *style_of(&document, web).get_display(),
      "and carry the same UA rules"
    );
  }
}

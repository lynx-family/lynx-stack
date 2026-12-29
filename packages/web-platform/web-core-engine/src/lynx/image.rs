// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `image` component joins how Lynx *writes* a picture (attributes on an
//! `image` element) and what the engine can lay out (replaced content): it
//! reflects the attributes into the element's sources and owns the UA rules
//! that shape the box it draws into ([`UA_RULES`]).
//!
//! `mode`, `auto-size` and the rest of what a picture's shape depends on are
//! attribute selectors, not node state: that is web-core's own spelling, it
//! needs no per-node field in the document engine, and author CSS outranks the
//! attribute. `blur-radius` is a presentational hint instead, because its
//! value is a length the sheet cannot spell as a finite set of literals; it
//! removes its hint before setting a new one, since an unparsable value is a
//! no-op that would keep the previous radius. A `load` or `error` known at the
//! `__SetAttribute` that names the source arrives inside a JavaScript call,
//! where nothing may dispatch, so it is queued for the entry's epilogue.
//!
//! An `<image>` box is CSS-sized, never bitmap-sized. `<image>` is a Lynx tag,
//! not `<img>`, so it follows Lynx: native measures it as a childless leaf
//! (zero on any axis without a constraint), and web-core gets the same with
//! `contain: strict`. Sizing it from the bitmap, as the replaced-content path
//! does, is what neither of them does. `contain: size` is the CSS spelling,
//! and a normal declaration on purpose, so that `image[auto-size]`'s `contain:
//! none` can outrank it.
//!
//! `auto-size` is the opt-out, and native's measurement under it is what CSS
//! does for a replaced element with `max-width: 100%; max-height: 100%`, which
//! web-core also writes. The maxima stop a size transferred through the ratio
//! from overflowing the parent; they clamp without re-deriving the other axis,
//! as both references do. Under `auto-size` web-core makes `mode` and
//! `blur-radius` inert as a side effect, not a decision; native keeps both
//! live, and so does this engine. A placeholder can size an `auto-size` box
//! until `src` has pixels, as on iOS and web-core; Android sizes from `src`
//! alone.
//!
//! The rules must stay after the container rules in the UA sheet: `image > *`
//! only ties with their `display` rules, so source order decides, and a test
//! guards the order rather than a selector list that would be a snapshot of
//! today's tags. A `text` inside an `image` is hidden like any other child.
//! Inside a `text`, an image keeps `contain: size`, which follows native
//! rather than web-core.
//!
//! `filter: blur(…)` blurs the whole element, background and border included,
//! and its ink overflows the box, where native and web-core blur only the
//! bitmap. Not built: `cap-insets`. The animation methods answer their
//! messages and change nothing: the browser plays an animated picture.
//!
//! The element's default accessibility role is a `role="img"` attribute it
//! writes on itself at construction (`super::accessibility`), so an author's
//! `role` replaces it as it would on the web platform.

use crate::link::{CustomElement, MethodCall, MethodOutcome, NodeId};
use crate::lynx::page::record::write_record_field;

use super::accessibility::write_role;
use super::image_sources::{ImageRole, ImageSources};
use super::{ComponentEvents, LynxDocument};

const ANIMATION_METHODS: [(&str, &str); 4] = [
  ("startAnimate", "Animation restarted."),
  ("pauseAnimation", "Animation paused."),
  ("resumeAnimation", "Animation resumed."),
  ("stopAnimation", "Animation stopped."),
];

pub const IMAGE_TAG: &str = "image";

pub(super) const UA_RULES: &str = r#"image { display: flex; contain: size; }
image[mode="aspectFit"] { object-fit: contain; }
image[mode="aspectFill"] { object-fit: cover; }
image[mode="center"] { object-fit: none; }
image[auto-size]:not([auto-size="false"]) { contain: none; max-width: 100%; max-height: 100%; }
image > * { display: none; }
"#;
const SRC_ATTRIBUTE: &str = "src";
const PLACEHOLDER_ATTRIBUTE: &str = "placeholder";
const BLUR_RADIUS_ATTRIBUTE: &str = "blur-radius";

const FILTER_PROPERTY: &str = "filter";

pub(super) fn define(
  document: &mut LynxDocument,
  outcomes: ComponentEvents,
  sources: ImageSources,
) {
  document.define(IMAGE_TAG, Box::new(Image { outcomes, sources }));
}

struct Image {
  outcomes: ComponentEvents,
  sources: ImageSources,
}

impl CustomElement for Image {
  fn observed_attributes(&self) -> Vec<String> {
    vec![
      SRC_ATTRIBUTE.to_owned(),
      PLACEHOLDER_ATTRIBUTE.to_owned(),
      BLUR_RADIUS_ATTRIBUTE.to_owned(),
    ]
  }

  fn constructed(&self, document: &mut LynxDocument, element: NodeId) {
    write_role(document, element, "img");
  }

  fn attribute_changed_callback(
    &self,
    document: &mut LynxDocument,
    element: NodeId,
    name: &str,
    _old: Option<&str>,
    new: Option<&str>,
  ) {
    match name {
      SRC_ATTRIBUTE => self.outcomes.queue_image(self.sources.set(
        document,
        element,
        ImageRole::Source,
        source(new),
      )),
      PLACEHOLDER_ATTRIBUTE => {
        let _ = self
          .sources
          .set(document, element, ImageRole::Placeholder, source(new));
      }
      BLUR_RADIUS_ATTRIBUTE => {
        document.set_presentational_hint(element, FILTER_PROPERTY, "");
        if let Some(radius) = source(new) {
          document.set_presentational_hint(element, FILTER_PROPERTY, &format!("blur({radius})"));
        }
      }
      other => debug_assert!(false, "`image` does not observe `{other}`"),
    }
  }

  fn freed(&self, element: NodeId) {
    self.sources.forget(element);
  }

  fn invoke(
    &self,
    _document: &mut LynxDocument,
    _element: NodeId,
    call: MethodCall<'_>,
  ) -> MethodOutcome {
    let Some((_, message)) = ANIMATION_METHODS
      .iter()
      .find(|(name, _)| *name == call.name)
    else {
      return MethodOutcome::NotFound;
    };
    let mut record = String::new();
    write_record_field(&mut record, message);
    MethodOutcome::Data(record)
  }
}

fn source(value: Option<&str>) -> Option<&str> {
  value.filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::link::stylo::computed_values::box_sizing;
  use crate::link::stylo::computed_values::object_fit::T as ObjectFit;
  use crate::link::stylo::values::computed::{Contain, Display};
  use crate::link::{MethodCall, MethodOutcome, NodeId, PictureKey};
  use crate::lynx::page::record::write_record_field;

  use super::super::test_support::{
    TestDocument as _, child, display, document, element_under, style_of, with_config,
    with_image_sources,
  };
  use super::super::{LynxDocument, PageConfig};
  use super::{
    ANIMATION_METHODS, BLUR_RADIUS_ATTRIBUTE, IMAGE_TAG, PLACEHOLDER_ATTRIBUTE, SRC_ATTRIBUTE,
  };

  #[test]
  fn an_image_writes_its_default_role() {
    super::super::accessibility::assert_default_role(IMAGE_TAG, "img");
  }

  const SOURCE: &str = "app:///a.png";
  const PLACEHOLDER: &str = "app:///holding.png";
  const AUTO_SIZE_ATTRIBUTE: &str = "auto-size";
  const MODE_ATTRIBUTE: &str = "mode";
  const NATURAL: (f32, f32) = (40.0, 20.0);
  const NATURAL_PIXELS: (u32, u32) = (40, 20);

  fn image(document: &mut LynxDocument, style: &str) -> NodeId {
    child(document, IMAGE_TAG, style)
  }

  fn set(document: &mut LynxDocument, element: NodeId, name: &str, value: Option<&str>) {
    if let Some(value) = value {
      document.set_attribute(element, name, value);
    } else {
      document.remove_attribute(element, name);
    }
  }

  fn loaded_image(document: &mut LynxDocument, style: &str) -> NodeId {
    let element = image(document, style);
    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    document.set_picture(
      element,
      Some((PictureKey::Url(SOURCE.into()), Some(NATURAL_PIXELS))),
    );
    element
  }

  fn size_of(document: &mut LynxDocument, element: NodeId) -> (f32, f32) {
    document.layout();
    let layout = document
      .rounded_layout(element)
      .expect("the image is laid out");
    (layout.size.width, layout.size.height)
  }

  #[test]
  fn the_ua_sheet_gives_an_image_a_contained_border_box() {
    for linear in [true, false] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      });
      let element = image(&mut document, "");
      document.layout();

      let style = style_of(&document, element);
      assert_eq!(
        *style.get_box_sizing(),
        box_sizing::T::BorderBox,
        "an image is a border box like every other Lynx element: linear={linear}"
      );
      assert_eq!(
        *style.get_display(),
        Display::Flex,
        "`defaultDisplayLinear` reaches the container tags, and \
                 web-elements keeps `x-image` out of that list: linear={linear}"
      );
      assert_eq!(
        *style.get_contain(),
        Contain::SIZE | Contain::INLINE_SIZE | Contain::BLOCK_SIZE,
        "size containment, and nothing else: linear={linear}"
      );
    }
  }

  #[test]
  fn writing_src_makes_an_image_replaced_and_asks_the_host_for_it() {
    let mut document = document();
    let element = image(&mut document, "");
    assert!(
      document.take_wanted_images().is_empty(),
      "an image with no source asks for nothing"
    );

    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);

    assert_eq!(
      document.take_wanted_images(),
      vec![std::sync::Arc::<str>::from(SOURCE)],
      "the reflection binds the source, which is what asks the host for it"
    );
    assert!(
      document.take_wanted_images().is_empty(),
      "and asks exactly once"
    );

    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    assert!(
      document.take_wanted_images().is_empty(),
      "rewriting the value that was already there asks for nothing"
    );
  }

  #[test]
  fn an_unsized_image_is_not_sized_by_its_bitmap() {
    let mut document = document();
    let element = loaded_image(&mut document, "");

    assert_eq!(
      size_of(&mut document, element),
      (393.0, 0.0),
      "the cross axis still stretches to the linear container; the main axis is zero"
    );
  }

  #[test]
  fn a_width_alone_does_not_derive_a_height_from_the_bitmap() {
    let mut document = document();
    let element = loaded_image(&mut document, "width: 100px");

    assert_eq!(
      size_of(&mut document, element),
      (100.0, 0.0),
      "the natural ratio is contents, and a size-contained box has none"
    );
  }

  #[test]
  fn an_authored_box_is_the_whole_box() {
    let mut document = document();
    let element = loaded_image(&mut document, "width: 100px; height: 60px; padding: 10px");

    assert_eq!(
      size_of(&mut document, element),
      (100.0, 60.0),
      "border-box sizing puts the padding inside the authored size"
    );
  }

  #[test]
  fn an_empty_or_removed_src_names_no_source() {
    let bare = {
      let mut document = document();
      let element = loaded_image(&mut document, "width: 100px");
      document.remove_attribute(element, SRC_ATTRIBUTE);
      let _ = document.take_wanted_images();
      size_of(&mut document, element)
    };

    for value in ["", " "] {
      let mut document = document();
      let element = image(&mut document, "width: 100px");
      document.set_attribute(element, SRC_ATTRIBUTE, value);

      let wanted = document.take_wanted_images();
      if value.is_empty() {
        assert!(
          wanted.is_empty(),
          "an empty source names nothing, as in web-core and native"
        );
        assert_eq!(
          size_of(&mut document, element),
          bare,
          "and lays out exactly like an image whose source was removed"
        );
      } else {
        assert_eq!(
          wanted,
          vec![std::sync::Arc::<str>::from(value)],
          "nothing else is trimmed or normalized: the registry keys on \
                     the raw string the page wrote"
        );
      }
    }
  }

  #[test]
  fn a_src_on_another_tag_is_not_an_image_source() {
    let mut document = document();
    let view = child(&mut document, "view", "width: 100px; height: 60px");
    let inner = element_under(&mut document, view, "view", "width: 10px; height: 10px");
    document.set_attribute(view, SRC_ATTRIBUTE, SOURCE);

    assert_eq!(document.take_wanted_images(), []);
    document.layout();
    assert_eq!(
      document.rounded_layout(inner).expect("laid out").size.width,
      10.0,
      "the view keeps its children"
    );
  }

  #[test]
  fn nothing_inside_an_image_generates_a_box() {
    for sourced in [false, true] {
      let mut document = document();
      let element = image(&mut document, "width: 100px; height: 60px");
      if sourced {
        document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
      }
      let children = [
        "view",
        "scroll-view",
        "list",
        "blur-view",
        "x-blur-view",
        "wrapper",
        "raw-text",
        "x-foreign",
      ]
      .map(|tag| (tag, element_under(&mut document, element, tag, "")));
      document.layout();

      for (tag, child) in children {
        assert_eq!(
          display(&document, child),
          Display::None,
          "an image renders its bitmap and nothing else: {tag}, sourced={sourced}"
        );
      }
    }
  }

  #[test]
  fn a_text_inside_an_image_is_suppressed_like_any_other_child() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    let text = element_under(&mut document, element, "text", "");
    document.layout();

    assert_eq!(display(&document, text), Display::None);

    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    document.layout();
    assert_eq!(
      document
        .rounded_layout(text)
        .map(|layout| layout.size.height),
      Some(0.0),
      "being replaced hides every child whatever the cascade decided"
    );
  }

  #[test]
  fn an_image_inside_a_text_is_still_content() {
    let mut document = document();
    let text = child(&mut document, "text", "");
    let element = element_under(&mut document, text, IMAGE_TAG, "");
    document.layout();

    assert_eq!(
      display(&document, element),
      Display::Flex,
      "`text > image` is more specific than this module's bare tag rule"
    );
  }

  #[test]
  fn a_placeholder_is_asked_for_exactly_like_a_source() {
    for (attribute, url, other) in [
      (SRC_ATTRIBUTE, SOURCE, "app:///b.png"),
      (PLACEHOLDER_ATTRIBUTE, PLACEHOLDER, "app:///holding-2.png"),
    ] {
      let mut document = document();
      let element = image(&mut document, "width: 100px; height: 60px");
      assert_eq!(document.take_wanted_images(), []);

      set(&mut document, element, attribute, Some(url));
      assert_eq!(
        document.take_wanted_images(),
        vec![std::sync::Arc::<str>::from(url)],
        "{attribute} binds on write, which is what asks the host for it",
      );

      set(&mut document, element, attribute, Some(url));
      assert!(
        document.take_wanted_images().is_empty(),
        "{attribute}: rewriting the value already there asks for nothing",
      );

      for cleared in [Some(""), None] {
        set(&mut document, element, attribute, cleared);
        assert!(
          document.take_wanted_images().is_empty(),
          "{attribute}={cleared:?} names nothing",
        );
      }

      set(&mut document, element, attribute, Some(other));
      assert_eq!(
        document.take_wanted_images(),
        vec![std::sync::Arc::<str>::from(other)],
        "{attribute}: and nothing is trimmed or resolved on the way",
      );
    }
  }

  #[test]
  fn an_empty_or_removed_placeholder_leaves_the_element_nothing_to_draw() {
    let (mut document, _, sources) = with_image_sources(PageConfig::default());
    let parent = child(&mut document, "view", "display: flex; flex-direction: row");
    let element = element_under(&mut document, parent, IMAGE_TAG, "");
    document.set_attribute(element, AUTO_SIZE_ATTRIBUTE, "");
    document.set_attribute(element, PLACEHOLDER_ATTRIBUTE, PLACEHOLDER);
    let _ = super::super::apply_image_events(
      &mut document,
      &sources,
      &[crate::link::ImageEvent::Loaded {
        source: std::sync::Arc::from(PLACEHOLDER),
        width: NATURAL_PIXELS.0,
        height: NATURAL_PIXELS.1,
      }],
    );
    assert_eq!(size_of(&mut document, element), NATURAL);

    for cleared in [Some(""), None] {
      set(&mut document, element, PLACEHOLDER_ATTRIBUTE, cleared);
      assert_eq!(
        size_of(&mut document, element),
        (0.0, 0.0),
        "placeholder={cleared:?} leaves no bitmap and so no size",
      );
      set(
        &mut document,
        element,
        PLACEHOLDER_ATTRIBUTE,
        Some(PLACEHOLDER),
      );
      assert_eq!(size_of(&mut document, element), NATURAL);
    }
  }

  #[test]
  fn a_source_and_a_placeholder_are_two_concurrent_requests() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    document.set_attribute(element, PLACEHOLDER_ATTRIBUTE, PLACEHOLDER);
    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);

    let mut wanted = document.take_wanted_images();
    wanted.sort();
    let mut expected = vec![
      std::sync::Arc::<str>::from(PLACEHOLDER),
      std::sync::Arc::<str>::from(SOURCE),
    ];
    expected.sort();
    assert_eq!(wanted, expected);
  }

  fn object_fit(document: &LynxDocument, element: NodeId) -> ObjectFit {
    *style_of(document, element).get_object_fit()
  }

  #[test]
  fn the_mode_attribute_selects_an_object_fit() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    for (mode, fit) in [
      (Some("aspectFit"), ObjectFit::Contain),
      (Some("aspectFill"), ObjectFit::Cover),
      (Some("center"), ObjectFit::None),
      (Some("scaleToFill"), ObjectFit::Fill),
      (Some("aspectfit"), ObjectFit::Fill),
      (Some("ASPECTFIT"), ObjectFit::Fill),
      (Some("contain"), ObjectFit::Fill),
      (Some(""), ObjectFit::Fill),
      (Some("aspectFit"), ObjectFit::Contain),
      (None, ObjectFit::Fill),
    ] {
      set(&mut document, element, MODE_ATTRIBUTE, mode);
      document.layout();
      assert_eq!(object_fit(&document, element), fit, "mode={mode:?}");
      assert_eq!(
        document
          .get(element)
          .unwrap()
          .attribute(MODE_ATTRIBUTE)
          .as_deref(),
        mode,
        "and the attribute itself is never rewritten",
      );
    }
  }

  #[test]
  fn author_css_outranks_the_mode_attribute() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    document.set_attribute(element, MODE_ATTRIBUTE, "aspectFit");
    document.add_class_name(element, "override");
    document.add_adopted_stylesheet("@layer fits { .override { object-fit: cover; } }");
    document.layout();
    assert_eq!(object_fit(&document, element), ObjectFit::Cover);
    assert_eq!(
      document
        .get(element)
        .unwrap()
        .attribute(MODE_ATTRIBUTE)
        .as_deref(),
      Some("aspectFit"),
      "the author declaration wins the cascade without touching the attribute",
    );

    document.remove_class_name(element, "override");
    document.layout();
    assert_eq!(object_fit(&document, element), ObjectFit::Contain);
  }

  #[test]
  fn auto_size_lifts_size_containment() {
    const CONTAINED: Contain = Contain::from_bits_retain(
      Contain::SIZE.bits() | Contain::INLINE_SIZE.bits() | Contain::BLOCK_SIZE.bits(),
    );

    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    for (value, contain) in [
      (None, CONTAINED),
      (Some(""), Contain::empty()),
      (Some("false"), CONTAINED),
      (Some("true"), Contain::empty()),
      (Some("auto-size"), Contain::empty()),
      (Some("false"), CONTAINED),
      (None, CONTAINED),
      (Some(""), Contain::empty()),
    ] {
      set(&mut document, element, AUTO_SIZE_ATTRIBUTE, value);
      document.layout();
      assert_eq!(
        *style_of(&document, element).get_contain(),
        contain,
        "auto-size={value:?}",
      );
    }
  }

  #[test]
  fn auto_size_sizes_the_box_from_its_bitmap() {
    for (direction, inner, expected) in [
      ("column", "width: 500px; height: 400px", (500.0, 400.0)),
      ("column", "width: 40px", (40.0, 20.0)),
      ("column", "height: 50px", (100.0, 50.0)),
      ("row", "width: 500px; height: 400px", (500.0, 400.0)),
      ("row", "width: 40px", (40.0, 1000.0)),
      ("row", "height: 50px", (100.0, 50.0)),
    ] {
      let mut document = document();
      let outer = child(
        &mut document,
        "view",
        &format!("display: flex; flex-direction: {direction}; width: 1000px; height: 1000px"),
      );
      let inner = element_under(
        &mut document,
        outer,
        "view",
        &format!("display: flex; {inner}"),
      );
      let element = element_under(&mut document, inner, IMAGE_TAG, "");
      document.set_attribute(element, AUTO_SIZE_ATTRIBUTE, "");
      document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
      document.set_picture(
        element,
        Some((PictureKey::Url(SOURCE.into()), Some(NATURAL_PIXELS))),
      );

      assert_eq!(
        size_of(&mut document, element),
        expected,
        "{direction} / {inner}",
      );
    }
  }

  #[test]
  fn an_authored_axis_outranks_the_bitmap_under_auto_size() {
    for (own, expected) in [
      ("width: 100px; height: 60px", (100.0, 60.0)),
      ("width: 100px", (100.0, 50.0)),
      ("height: 60px", (120.0, 60.0)),
      ("", NATURAL),
    ] {
      let mut document = document();
      let parent = child(&mut document, "view", "display: flex; flex-direction: row");
      let element = element_under(&mut document, parent, IMAGE_TAG, own);
      document.set_attribute(element, AUTO_SIZE_ATTRIBUTE, "");
      document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
      document.set_picture(
        element,
        Some((PictureKey::Url(SOURCE.into()), Some(NATURAL_PIXELS))),
      );

      assert_eq!(size_of(&mut document, element), expected, "{own:?}");
    }
  }

  #[test]
  fn flipping_auto_size_after_a_layout_resizes_the_box() {
    let mut document = document();
    let element = loaded_image(&mut document, "width: 100px");
    assert_eq!(size_of(&mut document, element), (100.0, 0.0));

    for (value, expected) in [
      (Some(""), (100.0, 50.0)),
      (Some("false"), (100.0, 0.0)),
      (Some(""), (100.0, 50.0)),
      (None, (100.0, 0.0)),
    ] {
      set(&mut document, element, AUTO_SIZE_ATTRIBUTE, value);
      assert_eq!(size_of(&mut document, element), expected, "{value:?}");
    }
  }

  fn blur(document: &LynxDocument, element: NodeId) -> Option<f32> {
    use crate::link::stylo::values::computed::effects::Filter;

    match style_of(document, element).get_effects().filter.0.first() {
      Some(Filter::Blur(radius)) => Some(radius.0.px()),
      _ => None,
    }
  }

  #[test]
  fn blur_radius_reflects_into_a_filter() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    for (value, expected) in [
      (Some("10px"), Some(10.0)),
      (Some("2em"), Some(32.0)),
      (Some("garbage"), None),
      (Some("10px"), Some(10.0)),
      (Some("10"), None),
      (Some("10px"), Some(10.0)),
      (Some("10px); color: red"), None),
      (Some("10px"), Some(10.0)),
      (Some(""), None),
      (Some("10px"), Some(10.0)),
      (None, None),
    ] {
      set(&mut document, element, BLUR_RADIUS_ATTRIBUTE, value);
      document.layout();
      assert_eq!(blur(&document, element), expected, "blur-radius={value:?}");
      assert_eq!(
        document
          .get(element)
          .unwrap()
          .attribute(BLUR_RADIUS_ATTRIBUTE)
          .as_deref(),
        value,
        "and the attribute itself is never rewritten",
      );
    }
  }

  #[test]
  fn author_css_outranks_the_blur_radius_attribute() {
    let mut document = document();
    let element = image(&mut document, "width: 100px; height: 60px");
    document.set_attribute(element, BLUR_RADIUS_ATTRIBUTE, "10px");
    document.add_class_name(element, "override");
    document.add_adopted_stylesheet("@layer blurs { .override { filter: none; } }");
    document.layout();
    assert_eq!(blur(&document, element), None);
    assert_eq!(
      document
        .get(element)
        .unwrap()
        .attribute(BLUR_RADIUS_ATTRIBUTE)
        .as_deref(),
      Some("10px"),
      "the author declaration wins the cascade without touching the attribute",
    );

    document.remove_class_name(element, "override");
    document.layout();
    assert_eq!(blur(&document, element), Some(10.0));
  }

  #[test]
  fn the_four_animation_methods_answer_their_messages() {
    let mut document = document();
    let image = image(&mut document, "");
    let mut invoke =
      |name| document.invoke_element_method(image, MethodCall { name, params: "{}" });
    for (name, message) in ANIMATION_METHODS {
      let mut record = String::new();
      write_record_field(&mut record, message);
      assert_eq!(invoke(name), MethodOutcome::Data(record), "{name}");
    }
    assert_eq!(invoke("restartAnimate"), MethodOutcome::NotFound);
  }
}

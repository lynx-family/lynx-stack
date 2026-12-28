// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `lynx-svg` component: Lynx's vector picture tag, drawn as one image.
//!
//! A Lynx page names it `svg`; the document element is `lynx-svg`, because the
//! tag `svg` is left for the SVG element itself. The name is mapped where
//! web-core maps its tags ([`crate::lynx::page::tag`]).
//!
//! Lynx never treats an SVG document as a subtree: native renders a URL in
//! `src` or markup in `content` at the element's layout size, and web-core's
//! `x-svg` is a shadow `<img>` that renders no light-DOM child. So the tag is
//! a Lynx-only component that shares its name with the SVG element, and both
//! attributes become the element's one source in [`ImageSources`], sharing the
//! whole image pipeline with `<image>`.
//!
//! `content` is never made into a URL or fetched: the document engine files
//! the markup under a synthetic source named by its hash, so identical markup
//! on any number of elements is one entry. It is forgotten with the last
//! element that presents it.
//!
//! The last attribute written wins, as in web-core, where both assign the
//! shadow `<img>`'s `src`. An empty or removed `content` leaves the current
//! source as it is: web-core and native differ here, and this follows
//! web-core.
//!
//! Unlike `<image>` there is no `contain: size`: an unsized `<svg>` lays out
//! at its natural size. web-core's `contain: content` is not adopted, since
//! the element is a replaced leaf here. `lynx-svg > *` has the same source
//! order constraint as `image > *` ([`super::image`]'s module docs).
//!
//! Only `load` is dispatched, as both references expose `bindload` alone. Its
//! detail is the element's layout size, not the document's intrinsic size,
//! following native.
//!
//! Like `<image>`, it writes `role="img"` on itself at construction as its
//! default accessibility role (`super::accessibility`).

use crate::link::{CustomElement, NodeId};
pub(super) use crate::lynx::page::tag::SVG_TAG;

use super::accessibility::write_role;
use super::image_sources::{ImageRole, ImageSources};
use super::{ComponentEvents, LynxDocument};

pub(super) const UA_RULES: &str = r"lynx-svg { display: flex; }
lynx-svg > * { display: none; }
";

const SRC_ATTRIBUTE: &str = "src";
const CONTENT_ATTRIBUTE: &str = "content";

pub(super) fn define(
  document: &mut LynxDocument,
  outcomes: ComponentEvents,
  sources: ImageSources,
) {
  document.define(SVG_TAG, Box::new(Svg { outcomes, sources }));
}

pub(crate) fn is_svg(document: &LynxDocument, node: NodeId) -> bool {
  document
    .get(node)
    .and_then(crate::link::Node::tag_name)
    .is_some_and(|tag| tag == SVG_TAG)
}

struct Svg {
  outcomes: ComponentEvents,
  sources: ImageSources,
}

impl CustomElement for Svg {
  fn observed_attributes(&self) -> Vec<String> {
    vec![SRC_ATTRIBUTE.to_owned(), CONTENT_ATTRIBUTE.to_owned()]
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
    let new = new.filter(|value| !value.is_empty());
    let outcome = match name {
      SRC_ATTRIBUTE => self.sources.set(document, element, ImageRole::Source, new),
      CONTENT_ATTRIBUTE => new.and_then(|content| {
        self
          .sources
          .set_document(document, element, content.as_bytes())
      }),
      other => {
        debug_assert!(false, "`svg` does not observe `{other}`");
        None
      }
    };
    self.outcomes.queue_image(outcome);
  }

  fn freed(&self, element: NodeId) {
    self.sources.forget(element);
  }
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use std::sync::Arc;

  use crate::link::stylo::computed_values::box_sizing;
  use crate::link::stylo::values::computed::{Contain, Display};
  use crate::link::{ImageEvent, NodeId, PictureKey};

  use super::super::test_support::{
    child, display, document, element_under, style_of, with_config, with_image_sources,
  };
  use super::super::{
    ComponentEvent, ComponentEvents, ImageOutcome, ImageSources, LynxDocument, PageConfig,
    apply_image_events,
  };
  use super::{CONTENT_ATTRIBUTE, SRC_ATTRIBUTE, SVG_TAG, is_svg};

  #[test]
  fn an_svg_writes_its_default_role() {
    super::super::accessibility::assert_default_role(SVG_TAG, "img");
  }

  const SOURCE: &str = "app:///a.svg";
  const OTHER_SOURCE: &str = "app:///b.svg";
  const MARKUP: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"/>"#;
  const OTHER_MARKUP: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>"#;

  fn svg(document: &mut LynxDocument, style: &str) -> NodeId {
    child(document, SVG_TAG, style)
  }

  fn loaded(source: &str) -> ImageEvent {
    ImageEvent::Loaded {
      source: Arc::from(source),
      width: 30,
      height: 15,
    }
  }

  fn outcome(node: NodeId, width: u32, height: u32) -> ImageOutcome {
    ImageOutcome::Loaded {
      node,
      width,
      height,
    }
  }

  fn images() -> (LynxDocument, ComponentEvents, ImageSources) {
    with_image_sources(PageConfig::default())
  }

  fn source_of(document: &LynxDocument, element: NodeId) -> Option<String> {
    match document.picture(element) {
      Some(PictureKey::Url(source)) => Some(source.to_string()),
      _ => None,
    }
  }

  fn parses(document: &mut LynxDocument) -> usize {
    document.take_document_requests().len()
  }

  fn answered(source: Arc<str>, markup: &[u8]) -> ImageEvent {
    let markup = std::str::from_utf8(markup).expect("the text of an attribute");
    let length = |name: &str| {
      let (_, rest) = markup.split_once(&format!(r#" {name}=""#))?;
      rest.split_once('"')?.0.parse().ok()
    };
    match (length("width"), length("height")) {
      (Some(width), Some(height)) => ImageEvent::Loaded {
        source,
        width,
        height,
      },
      _ => ImageEvent::Failed { source },
    }
  }

  fn answer_requests(document: &mut LynxDocument, sources: &ImageSources) -> Vec<ImageOutcome> {
    let reports: Vec<ImageEvent> = document
      .take_document_requests()
      .into_iter()
      .map(|(source, bytes)| answered(source, &bytes))
      .collect();
    apply_image_events(document, sources, &reports)
  }

  fn queued(events: &ComponentEvents) -> Vec<ImageOutcome> {
    events
      .take()
      .into_iter()
      .map(|event| match event {
        ComponentEvent::Image(outcome) => outcome,
        other => panic!("no such event here: {other:?}"),
      })
      .collect()
  }

  fn size_of(document: &mut LynxDocument, element: NodeId) -> (f32, f32) {
    document.layout();
    let layout = document
      .rounded_layout(element)
      .expect("the svg is laid out");
    (layout.size.width, layout.size.height)
  }

  #[test]
  fn the_ua_sheet_gives_an_svg_an_uncontained_flex_border_box() {
    for linear in [true, false] {
      let mut document = with_config(PageConfig {
        default_display_linear: linear,
        ..PageConfig::default()
      });
      let element = svg(&mut document, "");
      document.layout();

      let style = style_of(&document, element);
      assert_eq!(*style.get_box_sizing(), box_sizing::T::BorderBox);
      assert_eq!(
        *style.get_display(),
        Display::Flex,
        "x-svg.css's display, outside the defaultDisplayLinear list: linear={linear}"
      );
      assert_eq!(
        *style.get_contain(),
        Contain::empty(),
        "no size containment: an unsized svg takes its natural size"
      );
    }
  }

  #[test]
  fn an_unsized_svg_lays_out_at_its_natural_size_and_a_sized_one_at_its_css_size() {
    let (mut document, _, sources) = images();
    let holder = child(
      &mut document,
      "view",
      "display: flex; flex-direction: row; align-items: flex-start",
    );
    let natural = element_under(&mut document, holder, SVG_TAG, "");
    let sized = element_under(&mut document, holder, SVG_TAG, "width: 120px; height: 80px");
    let inline = element_under(&mut document, holder, SVG_TAG, "");
    for element in [natural, sized] {
      document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    }
    document.set_attribute(inline, CONTENT_ATTRIBUTE, MARKUP);
    let _ = apply_image_events(&mut document, &sources, &[loaded(SOURCE)]);
    let _ = answer_requests(&mut document, &sources);

    assert_eq!(size_of(&mut document, natural), (30.0, 15.0));
    assert_eq!(size_of(&mut document, sized), (120.0, 80.0));
    assert_eq!(size_of(&mut document, inline), (10.0, 5.0));
  }

  #[test]
  fn writing_src_asks_the_host_for_it() {
    let mut document = document();
    let element = svg(&mut document, "");
    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    assert_eq!(
      document.take_wanted_images(),
      vec![Arc::<str>::from(SOURCE)]
    );
    assert_eq!(parses(&mut document), 0, "a URL is the host's to fetch");
  }

  #[test]
  fn content_is_queued_as_a_document_request() {
    let mut document = document();
    let element = svg(&mut document, "");
    let markup = r##"<svg fill="#f00">50% é</svg>"##;
    document.set_attribute(element, CONTENT_ATTRIBUTE, markup);

    assert_eq!(document.take_wanted_images(), []);
    let requests = document.take_document_requests();
    assert_eq!(requests.len(), 1);
    let (source, bytes) = &requests[0];
    assert_eq!(&**bytes, markup.as_bytes(), "the bytes as written");
    assert!(source.starts_with("svg-content:"), "{source}");
    assert_eq!(source_of(&document, element).as_deref(), Some(&**source));
  }

  #[test]
  fn the_last_attribute_written_wins() {
    let (mut document, _, sources) = images();
    let element = svg(&mut document, "");

    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(SOURCE)]),
      Vec::new(),
      "`content` replaced `src`, so `src`'s load is nobody's"
    );
    assert_eq!(
      answer_requests(&mut document, &sources),
      vec![outcome(element, 10, 5)]
    );

    document.set_attribute(element, SRC_ATTRIBUTE, OTHER_SOURCE);
    assert_eq!(
      apply_image_events(&mut document, &sources, &[loaded(OTHER_SOURCE)]),
      vec![outcome(element, 30, 15)],
      "and `src` written after `content` replaces it again"
    );
  }

  #[test]
  fn an_empty_or_removed_src_names_no_source() {
    let (mut document, _, sources) = images();
    let element = svg(&mut document, "");
    document.set_attribute(element, SRC_ATTRIBUTE, "");
    assert_eq!(document.take_wanted_images(), []);

    for clear in [Some(""), None] {
      document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
      if let Some(value) = clear {
        document.set_attribute(element, SRC_ATTRIBUTE, value);
      } else {
        document.remove_attribute(element, SRC_ATTRIBUTE);
      }
      document.layout();
      assert!(
        document.rounded_layout(element).is_some(),
        "the element still has a box: {clear:?}"
      );
      assert_eq!(
        apply_image_events(&mut document, &sources, &[loaded(SOURCE)]),
        Vec::new(),
        "a cleared `src` answers for nobody: {clear:?}"
      );
    }
  }

  #[test]
  fn an_empty_or_removed_content_keeps_the_current_source() {
    for clear in [Some(""), None] {
      let clear_content = |document: &mut LynxDocument, element| {
        if let Some(value) = clear {
          document.set_attribute(element, CONTENT_ATTRIBUTE, value);
        } else {
          document.remove_attribute(element, CONTENT_ATTRIBUTE);
        }
      };

      let (mut document, _, sources) = images();
      let element = svg(&mut document, "");
      document.set_attribute(element, CONTENT_ATTRIBUTE, "");
      assert!(
        document.take_wanted_images().is_empty() && parses(&mut document) == 0,
        "an empty `content` names nothing: {clear:?}"
      );

      document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
      document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
      let _ = document.take_wanted_images();
      clear_content(&mut document, element);
      assert!(document.take_wanted_images().is_empty(), "{clear:?}");
      assert_eq!(
        apply_image_events(&mut document, &sources, &[loaded(SOURCE)]),
        vec![outcome(element, 30, 15)],
        "`src` is still the source: {clear:?}"
      );

      let (mut document, _, sources) = images();
      let element = svg(&mut document, "");
      document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
      clear_content(&mut document, element);
      assert_eq!(
        answer_requests(&mut document, &sources),
        vec![outcome(element, 10, 5)],
        "the markup is still the source: {clear:?}"
      );
    }
  }

  #[test]
  fn a_settled_source_is_queued_at_the_bind() {
    let (mut document, events, sources) = images();
    let _ = apply_image_events(&mut document, &sources, &[loaded(SOURCE)]);
    let first = svg(&mut document, "");
    document.set_attribute(first, CONTENT_ATTRIBUTE, MARKUP);
    let _ = answer_requests(&mut document, &sources);
    assert!(queued(&events).is_empty(), "the first bind was pending");

    let element = svg(&mut document, "");
    document.set_attribute(element, SRC_ATTRIBUTE, SOURCE);
    document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
    assert_eq!(
      queued(&events),
      vec![outcome(element, 30, 15), outcome(element, 10, 5)]
    );
    assert_eq!(parses(&mut document), 0, "the markup was already parsed");
  }

  #[test]
  fn two_elements_with_the_same_content_share_one_source() {
    let (mut document, _, sources) = images();
    let first = svg(&mut document, "");
    let second = svg(&mut document, "");
    for element in [first, second] {
      document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
    }
    assert_eq!(source_of(&document, first), source_of(&document, second));
    assert_eq!(
      answer_requests(&mut document, &sources),
      vec![outcome(first, 10, 5), outcome(second, 10, 5)],
      "one parse settles both"
    );
  }

  #[test]
  fn a_content_change_reparses_once_per_distinct_markup() {
    let (mut document, events, sources) = images();
    let element = svg(&mut document, "");

    document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
    assert_eq!(answer_requests(&mut document, &sources).len(), 1);
    let first = source_of(&document, element).expect("a source");

    document.set_attribute(element, CONTENT_ATTRIBUTE, OTHER_MARKUP);
    assert_eq!(
      answer_requests(&mut document, &sources),
      vec![outcome(element, 20, 20)],
      "new markup is one parse"
    );
    assert!(
      !document.knows_image_source(&first),
      "the markup nobody presents is forgotten"
    );

    document.set_attribute(element, CONTENT_ATTRIBUTE, OTHER_MARKUP);
    assert_eq!(parses(&mut document), 0, "the same markup again");

    let sibling = svg(&mut document, "");
    let _ = queued(&events);
    document.set_attribute(sibling, CONTENT_ATTRIBUTE, OTHER_MARKUP);
    assert_eq!(parses(&mut document), 0, "a sibling's settled markup");
    assert_eq!(queued(&events), vec![outcome(sibling, 20, 20)]);

    document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP);
    assert_eq!(
      answer_requests(&mut document, &sources),
      vec![outcome(element, 10, 5)],
      "forgotten markup is parsed afresh"
    );
  }

  #[test]
  fn is_svg_names_the_tag_alone() {
    let mut document = document();
    let element = svg(&mut document, "");
    let image = child(&mut document, "image", "");
    assert!(is_svg(&document, element));
    assert!(!is_svg(&document, image));
  }

  #[test]
  fn nothing_inside_an_svg_generates_a_box() {
    for sourced in [None, Some(SRC_ATTRIBUTE), Some(CONTENT_ATTRIBUTE)] {
      let mut document = document();
      let element = svg(&mut document, "width: 100px; height: 60px");
      match sourced {
        Some(SRC_ATTRIBUTE) => document.set_attribute(element, SRC_ATTRIBUTE, SOURCE),
        Some(_) => document.set_attribute(element, CONTENT_ATTRIBUTE, MARKUP),
        None => {}
      }
      let children = [
        "view",
        "scroll-view",
        "list",
        "blur-view",
        "x-blur-view",
        "wrapper",
        "raw-text",
        "path",
        "rect",
      ]
      .map(|tag| (tag, element_under(&mut document, element, tag, "")));
      document.layout();

      for (tag, child) in children {
        assert_eq!(
          display(&document, child),
          Display::None,
          "an svg draws its picture and nothing else: {tag}, sourced={sourced:?}"
        );
      }
    }
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Verifies that the properties in lynx_properties.txt, and the shorthands and
// longhands related to them, are the ones an author may write, and that a
// property serializes under a name that parses to it.

use std::collections::HashSet;

use stylo::context::QuirksMode;
use stylo::properties::declaration_block::parse_style_attribute;
use stylo::properties::{
  LonghandId, NonCustomPropertyId, PropertyDeclarationBlock, PropertyId, ShorthandId,
};
use stylo::stylesheets::{CssRuleType, UrlExtraData};

/// Whether `name` parses as a content-enabled property (the gate every author
/// stylesheet / CSSOM `setProperty` funnels through).
fn is_content_enabled(name: &str) -> bool {
  PropertyId::parse_enabled_for_all_content(name).is_ok()
}

const LYNX_PROPERTY_SEEDS: &str =
  include_str!("../../../vendor/stylo/properties/lynx_properties.txt");
const OMITTED_PROPERTIES: &[&str] = &[
  "-x-auto-font-size",
  "-x-auto-font-size-line-ranges",
  "-x-auto-font-size-preset-sizes",
  "-x-caret-gradient",
  "-x-caret-height",
  "-x-caret-radius",
  "-x-caret-width",
  "-x-handle-color",
  "-x-handle-size",
  "linear-cross-gravity",
  "linear-gravity",
  "linear-layout-gravity",
  // Lynx has no outline-offset (outlines are flush rings; see
  // lynx/core/style/outline_data.h) and it is not part of the `outline`
  // shorthand's closure — pin it out so a codegen change cannot expose it.
  "outline-offset",
];

fn lynx_property_seeds() -> impl Iterator<Item = &'static str> {
  LYNX_PROPERTY_SEEDS.lines().filter_map(|raw| {
    let name = raw.split('#').next().unwrap().trim();
    (!name.is_empty()).then_some(name)
  })
}

#[test]
fn lynx_supported_properties_are_content_enabled() {
  for name in lynx_property_seeds() {
    assert!(
      is_content_enabled(name),
      "`{name}` is Lynx-supported and must stay content-enabled under the `lynx` feature",
    );
  }
}

#[test]
fn deliberately_omitted_properties_are_absent() {
  for name in OMITTED_PROPERTIES {
    assert!(
      !is_content_enabled(name),
      "`{name}` is deliberately omitted from the Lynx property source"
    );
  }
}

#[test]
fn shorthand_longhand_closure_is_authorable() {
  // Each representative starts outside the official seed list and is pulled
  // in by a supported shorthand or longhand relation.
  for name in [
    "animation-range-end",
    "animation-range-start",
    "animation-timeline",
    "background-attachment",
    "border-image",
    "border-image-source",
    // The `contain-intrinsic-size` shorthand is seeded; its physical
    // longhands are pulled in by the closure (the logical block/inline pair
    // stays disabled — see lynx_disabled_properties / lynx_containment).
    "contain-intrinsic-height",
    "contain-intrinsic-width",
    // Likewise the `container` shorthand is seeded and the closure pulls in
    // both css-contain-3 longhands.
    "container-name",
    "container-type",
    "font",
    "font-kerning",
    // The `overscroll-behavior` shorthand is seeded; the closure pulls in
    // its physical longhands (the logical block/inline pair stays
    // disabled — see lynx_disabled_properties / lynx_scroll_properties).
    "overscroll-behavior-x",
    "overscroll-behavior-y",
    // The `scroll-margin` / `scroll-padding` shorthands are seeded; the
    // closure pulls in their physical sides.
    "scroll-margin-top",
    "scroll-margin-left",
    "scroll-padding-bottom",
    "scroll-padding-right",
    // The `scroll-timeline` / `view-timeline` shorthands are seeded; the
    // closure pulls in their scroll-animations-1 longhands.
    "scroll-timeline-axis",
    "scroll-timeline-name",
    "view-timeline-axis",
    "view-timeline-inset",
    "view-timeline-name",
    "font-stretch",
    "font-width",
    "font-variant",
    "grid",
    "grid-area",
    "grid-template",
    "grid-template-areas",
    "inset",
    "mask-position",
    "place-content",
    "place-items",
    "place-self",
    "text-decoration-color",
    "text-decoration-line",
    "text-decoration-style",
    "transition-behavior",
  ] {
    assert!(
      is_content_enabled(name),
      "`{name}` belongs to the shorthand closure"
    );
  }
}

#[test]
fn internal_storage_longhands_are_not_authorable() {
  // Internal storage exists only to satisfy Stylo invariants. Anything
  // reached through the supported shorthand/longhand closure belongs in
  // `shorthand_longhand_closure_is_authorable` instead. `-servo-top-layer`
  // is in the name table for UA sheets but is never content-enabled; see
  // lynx_top_layer.
  for name in [
    "-moz-default-appearance",
    "-servo-top-layer",
    "animation-composition",
    "color-scheme",
  ] {
    assert!(
      !is_content_enabled(name),
      "internal storage property `{name}` must not be content-enabled"
    );
  }
}

#[test]
fn undocumented_canonical_spellings_do_not_leak_through_aliases() {
  // These declarations are compiled because the documented unprefixed alias
  // maps to them, but only the Lynx spelling belongs in the name table.
  for name in [
    "-webkit-text-stroke",
    "-webkit-text-stroke-color",
    "-webkit-text-stroke-width",
    "all",
  ] {
    assert!(!is_content_enabled(name), "`{name}` is not a Lynx spelling");
  }
}

#[test]
fn text_stroke_ids_have_the_names_authors_write() {
  assert_eq!(ShorthandId::WebkitTextStroke.name(), "text-stroke");
  assert_eq!(
    LonghandId::WebkitTextStrokeWidth.name(),
    "text-stroke-width"
  );
  assert_eq!(
    LonghandId::WebkitTextStrokeColor.name(),
    "text-stroke-color"
  );
  for name in [
    "-webkit-text-stroke",
    "-webkit-text-stroke-width",
    "-webkit-text-stroke-color",
  ] {
    assert!(
      PropertyId::parse_unchecked_for_testing(name).is_err(),
      "`{name}` must not be in the name table"
    );
  }
}

fn parse_block(css: &str) -> PropertyDeclarationBlock {
  let url_data = UrlExtraData::from(::url::Url::parse("https://example.com/").unwrap());
  parse_style_attribute(
    css,
    &url_data,
    None,
    QuirksMode::NoQuirks,
    CssRuleType::Style,
  )
}

#[test]
fn text_stroke_declarations_serialize_to_text_that_parses() {
  for css in [
    "text-stroke: 1px red;",
    "text-stroke-width: 2px;",
    "text-stroke-color: red;",
  ] {
    let block = parse_block(css);
    assert!(!block.is_empty(), "`{css}` must parse");
    let mut text = String::new();
    block.to_css(&mut text).unwrap();
    assert_eq!(text, css);
    assert_eq!(parse_block(&text).declarations(), block.declarations());
  }
}

/// The longhand or shorthand an author selects by writing `name`, if any.
fn authored_property(name: &str) -> Option<NonCustomPropertyId> {
  let id = PropertyId::parse_enabled_for_all_content(name).ok()?;
  Some(id.non_custom_id()?.unaliased())
}

#[test]
fn every_authorable_property_has_a_name_that_parses_to_it() {
  // A property without any name that parses is internal storage or UA-only.
  let authorable: HashSet<_> = NonCustomPropertyId::iter()
    .map(NonCustomPropertyId::name)
    .chain(lynx_property_seeds())
    .filter_map(authored_property)
    .collect();
  for name in lynx_property_seeds() {
    assert!(authored_property(name).is_some(), "`{name}`");
  }
  for id in &authorable {
    let name = id.name();
    assert_eq!(authored_property(name), Some(*id), "`{name}`");
    for longhand in id.as_shorthand().iter().flat_map(|id| id.longhands()) {
      assert!(
        authorable.contains(&longhand.into()),
        "`{longhand:?}`, a longhand of `{name}`"
      );
    }
  }
}

#[test]
fn css_transforms_2_properties_are_content_enabled() {
  // Seeded as a W3C extension beyond Lynx's property index; see the comment
  // above `backface-visibility` in lynx_properties.txt. `transform-style`
  // was internal storage before; it is now in the authored closure.
  for name in [
    "backface-visibility",
    "perspective-origin",
    "transform-style",
  ] {
    assert!(
      is_content_enabled(name),
      "`{name}` must be content-enabled under the `lynx` feature"
    );
  }
}

#[test]
fn prefixed_transform_aliases_are_not_authorable() {
  // Upstream declares `-webkit-`/`-moz-` spellings for the transform
  // family (`extra_prefixes`, and the `-webkit-transform`/
  // `-webkit-perspective` legacy shorthands). The Lynx name table keeps
  // only the seeded spellings, so the new css-transforms-2 properties
  // behave as `transform`, `transform-origin` and `perspective` do.
  for name in [
    "-webkit-transform",
    "-webkit-transform-origin",
    "-webkit-perspective",
    "-webkit-backface-visibility",
    "-webkit-perspective-origin",
    "-webkit-transform-style",
    "-moz-transform",
    "-moz-transform-origin",
    "-moz-perspective",
    "-moz-backface-visibility",
    "-moz-perspective-origin",
    "-moz-transform-style",
  ] {
    assert!(!is_content_enabled(name), "`{name}` is not a Lynx spelling");
  }
}

#[test]
fn custom_properties_are_still_supported() {
  // Custom properties go through a different id space and must be unaffected.
  assert!(is_content_enabled("--lynx-custom"));
}

#[test]
fn pref_gated_upstream_properties_are_force_enabled() {
  // Stock stylo keeps these behind an experimental servo pref or declares
  // them for gecko only, because servo does not implement them.
  // The experimental web runtime uses neither servo's layout nor its paint,
  // so that reason does not apply to it, and the `lynx` seed forces them
  // content-enabled through ALWAYS_ENABLED while leaving `servo_pref` in
  // place. `backdrop-filter` is the filter-effects-2 member of that set.
  for name in ["backdrop-filter", "offset-distance"] {
    assert!(
      is_content_enabled(name),
      "`{name}` is seeded for Lynx and must ignore its servo pref"
    );
  }
}

#[test]
fn container_query_properties_are_content_enabled() {
  // css-contain-3's container-query properties carry
  // `servo_pref = "layout.container-queries.enabled"` (false upstream). The
  // `container` shorthand is seeded so the closure pulls in both longhands
  // and ALWAYS_ENABLED forces all three on: `cqw`/`cqh` are a standard
  // implementation, which needs an element to be able to declare itself a
  // size query container. The `@container` rule itself stays gecko-only.
  for name in ["container", "container-name", "container-type"] {
    assert!(
      is_content_enabled(name),
      "`{name}` must be content-enabled so `cqw`/`cqh` can resolve \
             against a real size query container"
    );
  }
}

#[test]
fn containment_hints_are_content_enabled() {
  for name in ["contain", "will-change"] {
    assert!(
      is_content_enabled(name),
      "the standard `{name}` property must be content-enabled"
    );
  }
}

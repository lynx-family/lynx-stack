// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Representative end-to-end tests for every Lynx-specific value grammar
//! family. Parsing goes through the same author declaration path used by
//! stylesheets and inline style.

use stylo::color::AbsoluteColor;
use stylo::context::QuirksMode;
use stylo::properties::declaration_block::{parse_one_declaration_into, parse_style_attribute};
use stylo::properties::{PropertyDeclaration, PropertyId, SourcePropertyDeclaration};
use stylo::stylesheets::{CssRuleType, Origin, UrlExtraData};
use stylo::values::animated::{Animate, Procedure};
use stylo::values::computed::ColorPropertyValue;
use stylo::values::specified::align::AlignFlags;
use stylo::values::specified::TransitionProperty;
use stylo_traits::ParsingMode;

fn url_data() -> UrlExtraData {
  UrlExtraData::from(::url::Url::parse("https://example.com/").unwrap())
}

fn parse_declaration(name: &str, value: &str) -> Result<SourcePropertyDeclaration, ()> {
  let id = PropertyId::parse_enabled_for_all_content(name)?;
  let mut declarations = SourcePropertyDeclaration::default();
  parse_one_declaration_into(
    &mut declarations,
    id,
    value,
    Origin::Author,
    &url_data(),
    None,
    ParsingMode::DEFAULT,
    QuirksMode::NoQuirks,
    CssRuleType::Style,
  )?;
  Ok(declarations)
}

fn parses(name: &str, value: &str) -> bool {
  parse_declaration(name, value).is_ok()
}

fn accepts(name: &str, values: &[&str]) {
  for value in values {
    assert!(parses(name, value), "expected `{name}: {value}` to parse");
  }
}

fn rejects(name: &str, values: &[&str]) {
  for value in values {
    assert!(
      !parses(name, value),
      "expected `{name}: {value}` to be rejected"
    );
  }
}

#[test]
fn generated_text_content_parses_from_author_css() {
  accepts(
    "content",
    &[
      "normal",
      "none",
      "'prefix'",
      "attr(text)",
      "'[' attr(text) ']'",
      "attr(text, 'fallback')",
    ],
  );
  rejects("content", &["attr()", "10px", "unquoted-text"]);
}

#[test]
fn sizing_position_and_numeric_grammars() {
  accepts("position", &["relative", "absolute", "fixed", "sticky"]);
  rejects("position", &["static"]);
  accepts("visibility", &["visible", "hidden"]);
  rejects("visibility", &["collapse"]);
  accepts(
    "aspect-ratio",
    &["auto", "1", "16 / 9", "auto 16 / 9", "16 / 9 auto"],
  );
  rejects("aspect-ratio", &["none", "auto auto"]);

  accepts(
    "width",
    &[
      "auto",
      "10px",
      "20%",
      "min-content",
      "max-content",
      "fit-content",
      "fit-content(30px)",
    ],
  );
  rejects("width", &["none", "-1px"]);
  accepts(
    "height",
    &["auto", "10px", "20%", "min-content", "max-content"],
  );
  accepts(
    "min-width",
    &["auto", "0", "10px", "25%", "min-content", "max-content"],
  );
  accepts("min-height", &["auto", "10px", "min-content"]);
  rejects("min-width", &["none", "-1px"]);
  rejects("min-height", &["none", "-1px"]);
  accepts("max-width", &["0", "10px", "25%"]);
  rejects("max-width", &["none", "max-content", "-1px"]);

  accepts("column-gap", &["normal", "0", "10px", "25%"]);
  accepts("row-gap", &["normal", "0", "10px", "25%"]);
  rejects("column-gap", &["-1px"]);
  rejects("row-gap", &["-1px"]);
  accepts("z-index", &["auto", "-2", "0", "3"]);
  rejects("z-index", &["1.5"]);
  accepts("perspective", &["none", "10px"]);
  rejects("perspective", &["auto", "-1px"]);
}

#[test]
fn length_and_angle_units_are_the_documented_subset() {
  accepts(
    "width",
    &[
      "1px", "1rpx", "1em", "1rem", "1vw", "1vh", "1cqw", "1cqh", "0",
    ],
  );
  rejects(
    "width",
    &[
      "1ppx", "1sp", "1cm", "1pt", "1ex", "1vmin", "1dvw", "1cqi", "1cqb", "1cqmin", "1cqmax",
    ],
  );
  accepts(
    "transform",
    &["rotate(1deg)", "rotate(1rad)", "rotate(1turn)"],
  );
  rejects("transform", &["rotate(1grad)"]);
}

#[test]
fn random_is_not_a_math_function() {
  // Upstream enables css-values-5 `random()` by default; the `lynx` grammar
  // keeps it out.
  rejects("width", &["random(1px, 2px)", "calc(random(1px, 2px) * 2)"]);
  rejects("opacity", &["random(0, 1)"]);
  accepts("width", &["calc(1px * 2)"]);
}

#[test]
fn typography_grammars() {
  accepts(
    "font-size",
    &["14px", "1.25em", "120%", "medium", "smaller", "larger"],
  );
  accepts(
    "font-style",
    &["normal", "italic", "oblique", "oblique 10deg"],
  );
  accepts(
    "font-weight",
    &[
      "normal", "bold", "bolder", "lighter", "1", "100", "550", "1000", "100.5",
    ],
  );
  rejects("font-weight", &["0", "1001"]);
  accepts(
    "line-height",
    &["normal", "1.2", "20px", "120%", "calc(1 + 1)"],
  );
  accepts("letter-spacing", &["0", "1px", "0.1em"]);
  rejects("letter-spacing", &["normal", "10%"]);
}

#[test]
fn user_select_keywords() {
  // css-ui-4 §"Content Selection": the four standard keywords plus the
  // `contain` the Servo build carries. The `-webkit-` and `-moz-` aliases
  // stay outside the Lynx surface, as every prefixed spelling does.
  accepts("user-select", &["auto", "text", "none", "contain", "all"]);
  rejects("user-select", &["element", "toggle", "text none"]);
  rejects("-webkit-user-select", &["none"]);
}

#[test]
fn overflow_anchor_keywords() {
  // css-scroll-anchoring-1 §2.3: `auto | none`.
  accepts("overflow-anchor", &["auto", "none"]);
  rejects("overflow-anchor", &["visible", "auto none"]);
}

#[test]
fn alignment_and_text_keyword_grammars() {
  accepts(
    "align-content",
    &[
      "stretch",
      "start",
      "end",
      "flex-start",
      "flex-end",
      "center",
      "space-between",
      "space-around",
    ],
  );
  rejects("align-content", &["normal", "baseline", "space-evenly"]);
  accepts("justify-content", &["stretch", "center", "space-evenly"]);
  rejects("justify-content", &["normal", "left", "safe center"]);
  accepts(
    "align-self",
    &[
      "auto",
      "stretch",
      "center",
      "start",
      "end",
      "flex-start",
      "flex-end",
      "baseline",
    ],
  );
  rejects("align-self", &["normal", "self-start", "safe center"]);
  accepts(
    "justify-self",
    &["auto", "stretch", "center", "start", "end", "baseline"],
  );
  rejects("justify-self", &["normal", "flex-start", "safe center"]);
  accepts("align-items", &["stretch", "baseline", "flex-end"]);
  rejects(
    "align-items",
    &["auto", "normal", "self-start", "safe center"],
  );
  accepts(
    "justify-items",
    &["stretch", "center", "start", "end", "baseline"],
  );
  rejects("justify-items", &["normal", "auto", "flex-start"]);
  accepts("place-self", &["center", "flex-start center", "baseline"]);
  rejects("place-self", &["flex-start"]);
  accepts("place-items", &["center", "baseline center", "baseline"]);
  rejects("place-items", &["flex-start"]);

  accepts("text-align", &["start", "end", "left", "right", "center"]);
  rejects("text-align", &["justify", "match-parent", "-webkit-center"]);
  accepts("text-overflow", &["clip", "ellipsis"]);
  rejects("text-overflow", &["clip ellipsis", "\"more\""]);
  // Line keywords combine (W3C `mixed` grammar; the C++ handler stores both
  // flags for "underline line-through"), but `none` only appears alone.
  accepts(
    "text-decoration-line",
    &[
      "none",
      "underline",
      "line-through",
      "underline line-through",
      "line-through underline",
    ],
  );
  rejects(
    "text-decoration-line",
    &[
      "overline",
      "blink",
      "underline overline",
      "underline underline",
      "none underline",
    ],
  );
}

// ------------------------------------------------------------------------
// `<baseline-position>` (css-align-3 §4.2) on the item and self alignment
// properties, on both axes. Native Lynx stops at `baseline`, on the block
// axis only (`FlexAlignType` ends at `kBaseline`; `JustifyType` has no
// baseline). The `lynx` grammar takes the whole `<baseline-position>` on
// `align-items`, `align-self`, `justify-items` and `justify-self`, because a
// card under web-core gets it from the browser and the experimental web
// runtime has to behave as web-core does.
// `first baseline` is the same value as `baseline` and serializes as
// `baseline`.
// ------------------------------------------------------------------------

/// Each `<baseline-position>`: the value, its serialization and its computed
/// alignment flags.
const BASELINE_POSITIONS: [(&str, &str, AlignFlags); 5] = [
  ("baseline", "baseline", AlignFlags::BASELINE),
  ("first baseline", "baseline", AlignFlags::BASELINE),
  ("last baseline", "last baseline", AlignFlags::LAST_BASELINE),
  ("FIRST Baseline", "baseline", AlignFlags::BASELINE),
  ("Last BASELINE", "last baseline", AlignFlags::LAST_BASELINE),
];

/// Values that are not a `<baseline-position>` and that no other part of a
/// Lynx alignment grammar accepts either.
const NOT_BASELINE_POSITIONS: [&str; 9] = [
  "first",
  "last",
  "baseline first",
  "baseline last",
  "first last baseline",
  "last baseline baseline",
  "first-baseline",
  "last-baseline",
  "safe last baseline",
];

/// The value of `property` in an inline style block holding `declarations`.
fn serialized_from(declarations: &str, property: &str) -> String {
  let block = parse_style_attribute(
    declarations,
    &url_data(),
    None,
    QuirksMode::NoQuirks,
    CssRuleType::Style,
  );
  let mut out = String::new();
  block
    .property_value_to_css(
      &PropertyId::parse_enabled_for_all_content(property).unwrap(),
      &mut out,
    )
    .unwrap();
  out
}

fn serialized(name: &str, value: &str) -> String {
  serialized_from(&format!("{name}: {value}"), name)
}

/// The computed alignment flags of the alignment longhand `name: value`.
fn computed_alignment(name: &str, value: &str) -> AlignFlags {
  use stylo::values::computed::{Context, ToComputedValue};

  let mut declarations = parse_declaration(name, value)
    .unwrap_or_else(|_| panic!("`{name}: {value}` must parse"))
    .declarations;
  assert_eq!(declarations.len(), 1, "`{name}` is a longhand");
  let declaration = declarations.remove(0);
  let device = test_device();
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| match declaration {
    PropertyDeclaration::AlignItems(ref value) => value.to_computed_value(context).0,
    PropertyDeclaration::JustifyItems(ref value) => value.to_computed_value(context).computed.0 .0,
    PropertyDeclaration::AlignSelf(ref value) | PropertyDeclaration::JustifySelf(ref value) => {
      value.to_computed_value(context).0
    }
    ref other => panic!("`{name}: {value}` parsed to {other:?}"),
  })
}

/// Checks that every `<baseline-position>` parses on `name`, serializes as
/// css-align-3 says, re-parses from its serialization and computes to its
/// alignment flags.
fn assert_baseline_positions(name: &str) {
  for (value, serialization, flags) in BASELINE_POSITIONS {
    assert!(parses(name, value), "expected `{name}: {value}` to parse");
    assert_eq!(serialized(name, value), serialization, "`{name}: {value}`");
    assert_eq!(
      serialized(name, serialization),
      serialization,
      "`{name}: {serialization}` must round-trip"
    );
    assert_eq!(computed_alignment(name, value), flags, "`{name}: {value}`");
  }
  rejects(name, &NOT_BASELINE_POSITIONS);
}

#[test]
fn the_item_and_self_alignment_properties_take_every_baseline_position() {
  for name in ["align-items", "align-self", "justify-items", "justify-self"] {
    assert_baseline_positions(name);
  }
}

#[test]
fn the_content_distribution_properties_take_no_baseline_position() {
  // `align-content` and `justify-content` keep their own Lynx grammar,
  // which has no baseline keyword at all; the extension covers the item and
  // self alignment properties only.
  for name in ["align-content", "justify-content", "place-content"] {
    rejects(name, &["baseline", "first baseline", "last baseline"]);
  }
}

#[test]
fn place_items_and_place_self_carry_a_baseline_position_on_either_axis() {
  for (shorthand, align, justify) in [
    ("place-items", "align-items", "justify-items"),
    ("place-self", "align-self", "justify-self"),
  ] {
    // `(value, align longhand, justify longhand, shorthand)`
    // serializations. One value is copied to both axes.
    for (value, align_value, justify_value, serialization) in [
      ("baseline", "baseline", "baseline", "baseline"),
      ("first baseline", "baseline", "baseline", "baseline"),
      (
        "last baseline",
        "last baseline",
        "last baseline",
        "last baseline",
      ),
      (
        "last baseline center",
        "last baseline",
        "center",
        "last baseline center",
      ),
      (
        "center last baseline",
        "center",
        "last baseline",
        "center last baseline",
      ),
      (
        "first baseline last baseline",
        "baseline",
        "last baseline",
        "baseline last baseline",
      ),
      (
        "last baseline baseline",
        "last baseline",
        "baseline",
        "last baseline baseline",
      ),
    ] {
      let declarations = format!("{shorthand}: {value}");
      assert_eq!(
        serialized_from(&declarations, align),
        align_value,
        "`{declarations}`"
      );
      assert_eq!(
        serialized_from(&declarations, justify),
        justify_value,
        "`{declarations}`"
      );
      assert_eq!(
        serialized(shorthand, value),
        serialization,
        "`{declarations}`"
      );
    }
    rejects(
      shorthand,
      &[
        "first",
        "last",
        "baseline first",
        "baseline last",
        "first last baseline",
        "first-baseline",
        "safe last baseline",
        "last baseline baseline baseline",
      ],
    );
  }
}

#[test]
fn colors_images_and_gradients() {
  accepts(
    "color",
    &[
      "red",
      "#1234",
      "rgb(1, 2, 3)",
      "hsl(120 100% 50%)",
      // css-color-4 system colors (the HTML `<dialog>` defaults).
      "Canvas",
      "canvastext",
      "LinkText",
      "linear-gradient(red, blue)",
      "radial-gradient(red 0%, blue 100%)",
      "conic-gradient(red 0, blue 1)",
    ],
  );
  rejects(
    "color",
    &[
      "currentcolor",
      "hwb(0 0% 0%)",
      "lab(50% 0 0)",
      "color-mix(in srgb, red, blue)",
      "repeating-linear-gradient(red, blue)",
      "linear-gradient(red)",
      "linear-gradient(red 10px, blue 20px)",
      "linear-gradient(red 0% 20%, blue)",
    ],
  );

  accepts(
    "background-image",
    &["none", "url(\"image.png\")", "linear-gradient(red, blue)"],
  );
  rejects(
    "background-image",
    &[
      "image-set(url(\"a.png\") 1x)",
      "cross-fade(url(\"a.png\"), url(\"b.png\"), 50%)",
      "repeating-radial-gradient(red, blue)",
    ],
  );
  accepts(
    "background-clip",
    &["border-box", "padding-box", "content-box", "border-area"],
  );
}

#[test]
fn solid_text_colors_remain_interpolable() {
  let from = ColorPropertyValue::Color(AbsoluteColor::BLACK);
  let to = ColorPropertyValue::Color(AbsoluteColor::WHITE);
  let middle = from
    .animate(&to, Procedure::Interpolate { progress: 0.5 })
    .expect("solid Lynx text colors must interpolate");

  let ColorPropertyValue::Color(middle) = middle else {
    panic!("solid color interpolation must stay a solid color");
  };
  assert_ne!(middle, AbsoluteColor::BLACK);
  assert_ne!(middle, AbsoluteColor::WHITE);
}

#[test]
fn supported_shorthands_keep_their_complete_standard_grammar() {
  accepts(
    "background-position",
    &["left top", "right 10px bottom 20px"],
  );
  accepts("white-space", &["pre-wrap", "preserve nowrap"]);
  accepts("border-image", &["url(\"border.png\") 30 / 10px / 2 round"]);
  accepts("font", &["italic 700 14px/20px serif"]);
  accepts("place-items", &["center stretch"]);
}

#[test]
fn effects_and_motion_grammars() {
  accepts(
    "filter",
    &[
      "none",
      "blur(2px)",
      "brightness(120%)",
      "contrast(1.2) grayscale(30%)",
      "saturate(2)",
    ],
  );
  rejects(
    "filter",
    &[
      "sepia(1)",
      "invert(1)",
      "hue-rotate(10deg)",
      "drop-shadow(1px 1px red)",
    ],
  );
  // `backdrop-filter` reuses the same `Filter` list type, so its grammar is
  // the `filter` grammar exactly.
  accepts(
    "backdrop-filter",
    &[
      "none",
      "blur(4px) brightness(0.5)",
      "contrast(1.2) grayscale(30%)",
      "saturate(2)",
    ],
  );
  rejects(
    "backdrop-filter",
    &[
      "sepia(1)",
      "invert(1)",
      "hue-rotate(10deg)",
      "drop-shadow(1px 1px red)",
    ],
  );
  accepts(
    "box-shadow",
    &[
      "1px 2px 3px red",
      "1px 2px",
      "inset 1px 2px red",
      "1px 2px red, inset 3px 4px 5px blue",
    ],
  );
  accepts("text-shadow", &["1px 2px 3px red"]);
  rejects(
    "text-shadow",
    &[
      "red 1px 2px 3px",
      "1px 2px red",
      "1px 2px 3px red, 0 0 1px blue",
    ],
  );

  accepts(
    "clip-path",
    &[
      "none",
      "inset(1px)",
      "circle(50%)",
      "ellipse(40% 30%)",
      "path(\"M 0 0 L 1 1\")",
      "url(#clip)",
    ],
  );
  rejects("clip-path", &["polygon(0 0, 100% 100%)", "border-box"]);
  accepts(
    "offset-path",
    &["inset(1px)", "circle(50%)", "path(\"M 0 0 L 1 1\")"],
  );
  rejects(
    "offset-path",
    &[
      "none",
      "ray(45deg)",
      "url(#path)",
      "polygon(0 0, 100% 100%)",
    ],
  );
  accepts("offset-distance", &["0", "0%", "50%", "100%", "10px"]);
  rejects("offset-distance", &["1", "100% foo", "auto"]);
  accepts("offset-rotate", &["auto", "0deg", "180deg", "1turn"]);
  rejects(
    "offset-rotate",
    &["reverse", "auto 10deg", "-1deg", "361deg"],
  );
}

#[test]
fn transform_cursor_and_timing_grammars() {
  accepts(
    "transform",
    &[
      "none",
      "translate(10px, 20px)",
      "scale(1.5)",
      "rotate(45deg)",
      "skew(10deg, 20deg)",
    ],
  );
  rejects(
    "transform",
    &[
      "scale(50%)",
      "scaleZ(2)",
      "scale3d(1, 2, 3)",
      "rotate3d(1, 0, 0, 45deg)",
      "perspective(100px)",
    ],
  );
  accepts("transform-origin", &["center", "left top", "25% 75%"]);
  rejects("transform-origin", &["left top 10px"]);
  accepts("cursor", &["auto", "pointer", "grab", "zoom-in"]);
  rejects("cursor", &["url(\"cursor.png\"), pointer", "-moz-grab"]);

  accepts(
    "animation-timing-function",
    &[
      "linear",
      "ease",
      "steps(2, end)",
      "cubic-bezier(0, 0, 1, 1)",
      "square-bezier(0.5, 0.5)",
    ],
  );
  rejects("animation-timing-function", &["linear(0, 1)"]);
  // css-animations-2's `auto`, admitted with the scroll-animations-1
  // timelines it fills (native Lynx rejects it).
  accepts("animation-duration", &["0s", "250ms", "auto"]);
  rejects("animation-duration", &["100", "-1s"]);
}

#[test]
fn css_transforms_2_keywords_and_positions() {
  // css-transforms-2 `transform-style: flat | preserve-3d`.
  for value in ["flat", "preserve-3d"] {
    assert_eq!(serialized("transform-style", value), value);
  }
  rejects(
    "transform-style",
    &["auto", "preserve3d", "flat preserve-3d"],
  );

  // css-transforms-2 `backface-visibility: visible | hidden`.
  for value in ["visible", "hidden"] {
    assert_eq!(serialized("backface-visibility", value), value);
  }
  rejects("backface-visibility", &["collapse", "visible hidden"]);

  // css-transforms-2 `perspective-origin: <position>`: one, two or four
  // values, a missing axis serialized as `center`. Lengths follow the
  // `lynx` length grammar, so `rpx` parses and `cm` does not.
  for (value, serialization) in [
    ("center", "center center"),
    ("left", "left center"),
    ("top", "center top"),
    ("10px", "10px center"),
    ("25%", "25% center"),
    ("left top", "left top"),
    ("top left", "left top"),
    ("right bottom", "right bottom"),
    ("center top", "center top"),
    ("10px 20px", "10px 20px"),
    ("25% 75%", "25% 75%"),
    ("10px 75%", "10px 75%"),
    ("left 20px", "left 20px"),
    ("25% bottom", "25% bottom"),
    ("10rpx 20px", "10rpx 20px"),
    ("right 10px bottom 20%", "right 10px bottom 20%"),
  ] {
    assert_eq!(
      serialized("perspective-origin", value),
      serialization,
      "`perspective-origin: {value}`"
    );
  }
  rejects(
    "perspective-origin",
    &[
      "auto",
      "left top 10px",
      "left 10px top",
      "10px left",
      "top bottom",
      "1cm 2px",
    ],
  );
}

#[test]
fn grid_and_lynx_layout_grammars() {
  accepts(
    "grid-column-start",
    &["auto", "1", "-2", "header", "span 2", "span header"],
  );
  rejects("grid-column-start", &["0", "span -1"]);
  accepts("grid-column-end", &["span 2", "span header"]);
  accepts(
    "grid-template-columns",
    &[
      "none",
      "10px 1fr",
      "min-content",
      "minmax(10px, 1fr)",
      "[start] 10px",
      "repeat(3, 20px)",
      "repeat(2, 10px 20px)",
      "repeat(auto-fit, 20px)",
    ],
  );
  rejects("grid-template-columns", &["repeat(2)"]);

  // css-grid-3 `fit-tolerance`, which parameterizes `display: grid-lanes`:
  // normal | <length-percentage [0,∞]> | infinite.
  accepts(
    "fit-tolerance",
    &[
      "normal",
      "infinite",
      "0",
      "10px",
      "50%",
      "1em",
      "calc(1em + 2px)",
    ],
  );
  rejects(
    "fit-tolerance",
    &[
      // The range is [0,∞]; negative lengths and percentages are
      // rejected at parse time, not clamped.
      "-1px",
      "-5%",
      "auto",
      "none",
      // Unitless non-zero numbers are not lengths outside quirks mode.
      "5",
      // Each alternative is a single value; the keywords take no
      // companion length.
      "normal 1px",
      "infinite 1px",
    ],
  );
  // The draft renamed the property from `flow-tolerance`; the old name is
  // not kept as an alias.
  rejects("flow-tolerance", &["normal", "0", "infinite"]);

  accepts(
    "linear-direction",
    &["row", "row-reverse", "column", "column-reverse"],
  );
  rejects("linear-direction", &["horizontal", "vertical", "normal"]);
  accepts("linear-weight", &["0", "1.5"]);
  rejects("linear-weight", &["-1"]);
  accepts("relative-id", &["1", "10"]);
  rejects("relative-id", &["-1", "0", "none"]);
  accepts("relative-align-top", &["none", "parent", "1"]);
  rejects("relative-align-top", &["0", "-1"]);
  accepts("relative-top-of", &["none", "1"]);
  rejects("relative-top-of", &["parent", "0", "-1"]);
  accepts(
    "relative-center",
    &["none", "vertical", "horizontal", "both"],
  );
  accepts("relative-layout-once", &["true", "false"]);
}

#[test]
fn w3c_will_change_grammar() {
  accepts(
    "contain",
    &[
      "none",
      "strict",
      "content",
      "size",
      "inline-size",
      "layout",
      "style",
      "paint",
      "layout paint",
    ],
  );
  rejects("contain", &["none layout", "strict paint", "content size"]);
  accepts(
    "will-change",
    &[
      "auto",
      "transform",
      "opacity",
      "contain",
      "scroll-position",
      "contents",
      "transform, opacity",
    ],
  );
  rejects("will-change", &["none", "all", "will-change"]);
}

// ------------------------------------------------------------------------
// `fit-tolerance` (css-grid-3 §4.2) is the one Lynx-gated longhand whose
// computed value keeps a keyword alongside a `<length-percentage>`: `normal`'s
// used value is `1em` and `infinite`'s is unbounded, both of which layout
// resolves, so the cascade must hand the keywords through untouched.
// Percentages resolve against the grid-axis content box size of the grid lanes
// container and therefore survive as percentages too.
// ------------------------------------------------------------------------

/// A device whose viewport is 375×667 CSS px, with a 16px base font size —
/// enough for `em` to resolve at computed-value time.
fn test_device() -> stylo::device::Device {
  use euclid::{Scale, Size2D};
  use stylo::media_queries::MediaType;
  use stylo::properties::{style_structs, ComputedValues};
  use stylo::queries::values::PrefersColorScheme;
  use stylo::servo::media_features::PointerCapabilities;
  use stylo_traits::{CSSPixel, DevicePixel};

  #[derive(Debug)]
  struct TestFontMetricsProvider;

  impl stylo::device::servo::FontMetricsProvider for TestFontMetricsProvider {
    fn query_font_metrics(
      &self,
      _vertical: bool,
      _font: &style_structs::Font,
      _base_size: stylo::values::computed::CSSPixelLength,
      _flags: stylo::values::specified::font::QueryFontMetricsFlags,
    ) -> stylo::font_metrics::FontMetrics {
      stylo::font_metrics::FontMetrics::default()
    }

    fn base_size_for_generic(
      &self,
      _generic: stylo::values::computed::font::GenericFontFamily,
    ) -> stylo::values::computed::Length {
      stylo::values::computed::Length::new(16.0)
    }
  }

  let default_values =
    ComputedValues::initial_values_with_font_override(style_structs::Font::initial_values());
  stylo::device::Device::new(
    default_values,
    Box::new(TestFontMetricsProvider),
    "Submit".into(),
    (0, 0),
    stylo::device::servo::MediaData {
      media_type: MediaType::screen(),
      viewport_size: Size2D::<f32, CSSPixel>::new(375.0, 667.0),
      device_size: Size2D::<f32, DevicePixel>::new(750.0, 1334.0),
      device_pixel_ratio: Scale::<f32, CSSPixel, DevicePixel>::new(2.0),
      quirks_mode: QuirksMode::NoQuirks,
      prefers_color_scheme: PrefersColorScheme::Light,
      prefers_contrast: stylo::queries::values::PrefersContrast::NoPreference,
      prefers_reduced_motion: stylo::queries::values::PrefersReducedMotion::NoPreference,
      prefers_reduced_transparency:
        stylo::queries::values::PrefersReducedTransparency::NoPreference,
      primary_pointer_capabilities: PointerCapabilities::default(),
      all_pointer_capabilities: PointerCapabilities::default(),
    },
  )
}

fn parse_fit_tolerance(css: &str) -> Result<stylo::values::specified::length::FitTolerance, ()> {
  use cssparser::Parser as CssParser;
  use stylo::parser::{Parse, ParserContext};
  use stylo::substitution::AttrTaint;

  let url_data = url_data();
  let context = ParserContext::new(
    Origin::Author,
    &url_data,
    None,
    ParsingMode::DEFAULT,
    QuirksMode::NoQuirks,
    Default::default(),
    None,
    None,
    AttrTaint::default(),
  );
  let mut parser = CssParser::new(css);
  parser
    .parse_entirely(|input| stylo::values::specified::length::FitTolerance::parse(&context, input))
    .map_err(|_| ())
}

#[test]
fn fit_tolerance_round_trips_through_serialization() {
  use stylo_traits::ToCss;

  for css in ["normal", "infinite", "10px", "50%"] {
    assert_eq!(
      parse_fit_tolerance(css).unwrap().to_css_string(),
      css,
      "`fit-tolerance: {css}` must serialize back to itself"
    );
  }
}

#[test]
fn fit_tolerance_keeps_its_keywords_at_computed_value_time() {
  use stylo::values::computed::ToComputedValue;
  use stylo::values::computed::{length::FitTolerance as ComputedFitTolerance, Context};
  use stylo::values::specified::length::FitTolerance as SpecifiedFitTolerance;

  let device = test_device();
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| {
    assert!(matches!(
      SpecifiedFitTolerance::Normal.to_computed_value(context),
      ComputedFitTolerance::Normal
    ));
    assert!(matches!(
      SpecifiedFitTolerance::Infinite.to_computed_value(context),
      ComputedFitTolerance::Infinite
    ));

    // A font-relative length is absolutized by the cascade (16px base).
    let computed = parse_fit_tolerance("1em")
      .unwrap()
      .to_computed_value(context);
    let ComputedFitTolerance::LengthPercentage(length) = computed else {
      panic!("`fit-tolerance: 1em` must compute to a <length-percentage>");
    };
    assert_eq!(length.0.to_length().map(|l| l.px()), Some(16.0));

    // A percentage stays a percentage: it resolves against the grid-axis
    // content box size, which only layout knows.
    let computed = parse_fit_tolerance("50%")
      .unwrap()
      .to_computed_value(context);
    let ComputedFitTolerance::LengthPercentage(percentage) = computed else {
      panic!("`fit-tolerance: 50%` must compute to a <length-percentage>");
    };
    assert_eq!(percentage.0.to_length(), None);
  });
}

#[test]
fn transition_property_all_parses_as_upstream() {
  // The `all` property is not in the Lynx name table, but `all` is a keyword
  // of `transition-property`. The shorthand leaves it out where it is the
  // initial value, which it does not do for an unsupported identifier.
  for (declaration, longhand, shorthand) in [
    ("transition: all", "all", "all"),
    ("transition: all 1s", "all", "1s"),
    ("transition: ALL 0.5s linear", "all", "0.5s linear"),
    ("transition: all 1s, width 2s", "all, width", "1s, width 2s"),
  ] {
    assert_eq!(
      serialized_from(declaration, "transition-property"),
      longhand
    );
    assert_eq!(serialized_from(declaration, "transition"), shorthand);
  }
  assert_eq!(serialized("transition-property", "ALL"), "all");
  rejects("transition-property", &["all none", "all, none"]);
  assert!(!parses("all", "initial"));
}

fn transition_property(value: &str) -> TransitionProperty {
  let declarations = parse_declaration("transition-property", value)
    .unwrap_or_else(|_| panic!("`transition-property: {value}` must parse"))
    .declarations;
  match declarations[0] {
    PropertyDeclaration::TransitionProperty(ref properties) => properties.0[0].clone(),
    ref other => panic!("`transition-property: {value}` parsed to {other:?}"),
  }
}

#[test]
fn transition_property_text_stroke_serializes_to_the_name_it_parses() {
  for name in ["text-stroke", "text-stroke-width", "text-stroke-color"] {
    let property = transition_property(name);
    assert!(
      matches!(property, TransitionProperty::NonCustom(_)),
      "`{name}`"
    );
    let text = serialized("transition-property", name);
    assert_eq!(text, name);
    assert_eq!(transition_property(&text), property, "`{name}`");
    assert_eq!(
      serialized_from(&format!("transition: {name} 1s"), "transition"),
      format!("{name} 1s")
    );
  }
}

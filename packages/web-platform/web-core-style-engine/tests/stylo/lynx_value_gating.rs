// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Verifies the curated per-keyword value trimming under the `lynx` feature:
// `display` uses a Lynx value set, and `overflow{,-x,-y}` keeps the CSS one
// minus `auto`. `white-space` is a supported shorthand and therefore keeps
// Stylo's complete shorthand grammar, together with both component longhands.

use stylo::context::QuirksMode;
use stylo::properties::declaration_block::parse_one_declaration_into;
use stylo::properties::{PropertyDeclaration, PropertyId, SourcePropertyDeclaration};
use stylo::stylesheets::{CssRuleType, Origin, UrlExtraData};
use stylo::values::computed::DirectionProperty;
use stylo_traits::ParsingMode;

fn url_data() -> UrlExtraData {
  UrlExtraData::from(::url::Url::parse("https://example.com/").unwrap())
}

/// Parse `name: value` through the normal content path (the property itself
/// must be content-enabled, or this returns `Err`).
fn parse_value(name: &str, value: &str) -> Result<SourcePropertyDeclaration, ()> {
  let url_data = url_data();
  let id = PropertyId::parse_enabled_for_all_content(name)?;
  let mut declarations = SourcePropertyDeclaration::default();
  parse_one_declaration_into(
    &mut declarations,
    id,
    value,
    Origin::Author,
    &url_data,
    None,
    ParsingMode::DEFAULT,
    QuirksMode::NoQuirks,
    CssRuleType::Style,
  )?;
  Ok(declarations)
}

fn assert_accepts(name: &str, value: &str) {
  assert!(
    parse_value(name, value).is_ok(),
    "`{name}: {value}` is a Lynx-supported value and must parse under the `lynx` feature",
  );
}

fn assert_rejects(name: &str, value: &str) {
  assert!(
    parse_value(name, value).is_err(),
    "`{name}: {value}` is not a Lynx value and must be rejected under the `lynx` feature",
  );
}

#[test]
fn custom_properties_and_var_references_remain_enabled() {
  assert_accepts("--lynx-size", "12px");
  assert_accepts("width", "var(--lynx-size)");
  assert_accepts("width", "var(--missing, 10px)");
}

#[test]
fn display_keyword_gating() {
  // Lynx: none | contents | flex | grid, plus the css-grid-3 `grid-lanes`
  // extension and the Lynx-only linear | relative.
  // `grid` is force-enabled under `lynx` (grid_enabled() returns true), so it
  // parses out of the box — matching its grid-* longhands, which are enabled
  // the same way — without needing stylo's `layout.grid.enabled` pref.
  for value in [
    "none",
    "contents",
    "flex",
    "grid",
    "grid-lanes",
    "linear",
    "relative",
  ] {
    assert_accepts("display", value);
  }
  // Everything else in stylo's `display` grammar is gated out.
  for value in [
    "inline",
    "block",
    "inline-block",
    "inline-flex",
    "inline-grid",
    // No inline-level container value exists in the Lynx grammar, so the
    // css-grid-3 extension gets no inline-level partner.
    "inline-grid-lanes",
    "inline-table",
    "flow-root",
    "list-item",
    "table",
    "table-row",
    "table-cell",
    "table-caption",
    // The engine lays a Lynx text element out as a paragraph because of its
    // element kind; there is no `display` keyword for it.
    "-lynx-text",
    "lynx-text",
    "text",
  ] {
    assert_rejects("display", value);
  }
}

#[test]
fn overflow_keyword_gating() {
  // overflow / overflow-x / overflow-y: visible | hidden | scroll | clip.
  // Lynx's own CSS grammar ships only `visible | hidden`, but `overflow` is a
  // real CSS feature and the web target this is compiled for uses the other
  // two directly — `web-elements`' own `scroll-view.css` authors
  // `overflow-y: scroll` and `overflow-x: clip`.
  //
  // `auto` stays out (and with it the legacy `overlay` alias): it is the
  // "scrollbars only when needed" value, and Lynx shows scrollbars by an
  // attribute of the element, not by `overflow`, so for an author it would
  // not differ from `scroll`. Stylo itself
  // needs it to pair a `visible` axis in `to_scrollable()`, which pairs into
  // `hidden` under `lynx` instead.
  for prop in ["overflow", "overflow-x", "overflow-y"] {
    for value in ["visible", "hidden", "scroll", "clip"] {
      assert_accepts(prop, value);
    }
    assert_rejects(prop, "auto");
    assert_rejects(prop, "overlay");
  }
}

#[test]
fn white_space_uses_the_complete_shorthand_grammar() {
  for value in [
    "normal",
    "nowrap",
    "pre",
    "pre-wrap",
    "pre-line",
    "break-spaces",
    "preserve nowrap",
  ] {
    assert_accepts("white-space", value);
  }
  assert_accepts("text-wrap-mode", "wrap");
  assert_accepts("text-wrap-mode", "nowrap");
  assert_accepts("white-space-collapse", "preserve-breaks");
  assert_rejects("white-space", "balance");
}

#[test]
fn css_wide_keywords_keep_their_standard_meaning() {
  for property in ["display", "width", "color", "background", "font-size"] {
    for value in ["inherit", "initial", "unset", "revert", "revert-layer"] {
      assert_accepts(property, value);
    }
  }
}

#[test]
fn direction_accepts_the_w3c_keywords_and_lynx_rtl() {
  for value in ["ltr", "rtl", "lynx-rtl", "LYNX-RTL"] {
    assert_accepts("direction", value);
  }
  assert_rejects("direction", "normal");
  assert_rejects("direction", "lynx-ltr");
}

#[test]
fn direction_lynx_rtl_computes_to_rtl() {
  let parsed = |value| {
    let mut declarations = parse_value("direction", value).expect("a value of the grammar");
    let mut drain = declarations.drain();
    drain.declarations.next().expect("one longhand")
  };
  let lynx = parsed("lynx-rtl");
  assert!(matches!(
    lynx,
    PropertyDeclaration::Direction(DirectionProperty::Rtl)
  ));
  assert_eq!(lynx, parsed("rtl"));
}

#[test]
fn background_clip_accepts_the_lynx_value_surface() {
  // Lynx's background-clip surface: the three standard boxes, the
  // backgrounds-4 `text` value (Core in Lynx — also the lowering target
  // for Lynx's gradient-valued `color` sugar), and the Lynx-only
  // `border-area` (v3.6).
  for value in [
    "border-box",
    "padding-box",
    "content-box",
    "text",
    "border-area",
  ] {
    assert_accepts("background-clip", value);
  }
  // mask-clip keeps rejecting the background-only values.
  assert_rejects("mask-clip", "text");
  assert_rejects("mask-clip", "border-area");
}

#[test]
fn outline_accepts_the_w3c_grammar_without_offset() {
  // The lynx grammar seeds `outline`/`outline-color`/`outline-style`/
  // `outline-width` (Lynx Core rows); `outline-offset` stays out — Lynx
  // outlines are flush rings (lynx/core/style/outline_data.h has no
  // offset field).
  assert_accepts("outline", "1px solid red");
  assert_accepts("outline", "medium auto");
  assert_accepts("outline-style", "auto");
  assert_accepts("outline-style", "dashed");
  assert_accepts("outline-width", "thick");
  assert_accepts("outline-color", "rebeccapurple");
  // The lynx color grammar has no `currentcolor` keyword (Lynx's own
  // color parser: keyword/hex/rgb/rgba/hsl/hsla) — outline-color follows
  // the shared trim; its *initial* value is still the currentcolor
  // computed value internally.
  assert_rejects("outline-color", "currentcolor");
  assert_rejects("outline-offset", "2px");
}

#[test]
fn webkit_text_security_accepts_the_four_keywords() {
  for value in ["none", "circle", "disc", "square"] {
    assert_accepts("-webkit-text-security", value);
  }
  assert_rejects("-webkit-text-security", "bullet");
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// The rpx unit this suite exercises is gated behind the `lynx` cargo feature;
// without it there is nothing to test.

use cssparser::Parser as CssParser;
use euclid::{Scale, Size2D};
use stylo::context::QuirksMode;
use stylo::device::servo::FontMetricsProvider;
use stylo::font_metrics::FontMetrics;
use stylo::media_queries::MediaType;
use stylo::parser::{Parse, ParserContext};
use stylo::properties::{style_structs, ComputedValues};
use stylo::queries::values::PrefersColorScheme;
use stylo::servo::media_features::PointerCapabilities;
use stylo::stylesheets::{Origin, UrlExtraData};
use stylo::substitution::AttrTaint;
use stylo::values::computed::font::GenericFontFamily;
use stylo::values::computed::{CSSPixelLength, Context, ToComputedValue};
use stylo::values::specified::font::QueryFontMetricsFlags;
use stylo::values::specified::length::{Length, LengthUnit, NoCalcLength};
use stylo_traits::{CSSPixel, DevicePixel, ParsingMode, ToCss};

#[derive(Debug)]
struct TestFontMetricsProvider;

impl FontMetricsProvider for TestFontMetricsProvider {
  fn query_font_metrics(
    &self,
    _vertical: bool,
    _font: &style_structs::Font,
    _base_size: CSSPixelLength,
    _flags: QueryFontMetricsFlags,
  ) -> FontMetrics {
    FontMetrics::default()
  }

  fn base_size_for_generic(&self, _generic: GenericFontFamily) -> stylo::values::computed::Length {
    stylo::values::computed::Length::new(16.0)
  }
}

fn parse_length(css: &str) -> Result<Length, ()> {
  let url_data = UrlExtraData::from(::url::Url::parse("https://example.com/").unwrap());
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
    .parse_entirely(|input| Length::parse(&context, input))
    .map_err(|_| ())
}

/// A device whose viewport is `width`×667 CSS px at DPR 2 — `rpx` resolves
/// against that viewport width, exactly like `vw`.
fn test_device(width: f32) -> stylo::device::Device {
  let default_values =
    ComputedValues::initial_values_with_font_override(style_structs::Font::initial_values());
  stylo::device::Device::new(
    default_values,
    Box::new(TestFontMetricsProvider),
    "Submit".into(),
    (0, 0),
    stylo::device::servo::MediaData {
      media_type: MediaType::screen(),
      viewport_size: Size2D::<f32, CSSPixel>::new(width, 667.0),
      device_size: Size2D::<f32, DevicePixel>::new(width * 2.0, 1334.0),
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

#[test]
fn parses_and_serializes_rpx() {
  let no_calc =
    NoCalcLength::parse_dimension_with_flags(ParsingMode::DEFAULT, false, 100.0, "rpx").unwrap();
  assert_eq!(no_calc.length_unit(), LengthUnit::Rpx);
  assert_eq!(no_calc.unitless_value(), 100.0);

  let parsed = parse_length("100rpx").unwrap();
  assert_eq!(parsed.to_css_string(), "100rpx");
}

#[test]
fn parses_rpx_inside_calc() {
  let parsed = parse_length("calc(2rpx + 10px)").unwrap();

  assert!(parsed.is_calc());
  assert_eq!(parsed.to_css_string(), "calc(10px + 2rpx)");
}

#[test]
fn rejects_invalid_or_removed_units() {
  assert!(parse_length("1rp").is_err());
  assert!(parse_length("1rpxx").is_err());
  assert!(parse_length("calc(1rpx + bad)").is_err());
  // ppx and sp are deliberately not supported.
  assert!(parse_length("2ppx").is_err());
  assert!(parse_length("3sp").is_err());
}

#[test]
fn rpx_resolves_against_the_viewport_width() {
  // viewport width 750 → 1rpx = 1px.
  let device = test_device(750.0);
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| {
    let rpx = NoCalcLength::new(LengthUnit::Rpx, 100.0).to_computed_value(context);
    assert_eq!(rpx.px(), 100.0);
  });

  // viewport width 375 → 1rpx = 0.5px.
  let device = test_device(375.0);
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| {
    let rpx = NoCalcLength::new(LengthUnit::Rpx, 100.0).to_computed_value(context);
    assert_eq!(rpx.px(), 50.0);
  });
}

#[test]
fn rpx_resolves_like_viewport_units() {
  // A non-integral base: viewport width 393 CSS px → 100rpx = 52.4px on the
  // Au grid (393 px = 23580 Au; 23580 * 100 / 750 = 3144 Au = 52.4 px), and
  // 1rpx truncates to whole Au exactly like vw: trunc(31.44) = 31 Au.
  let device = test_device(393.0);
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| {
    let hundred_rpx = NoCalcLength::new(LengthUnit::Rpx, 100.0).to_computed_value(context);
    assert_eq!(hundred_rpx.px(), 52.4);

    let one_rpx = NoCalcLength::new(LengthUnit::Rpx, 1.0).to_computed_value(context);
    #[allow(clippy::cast_possible_truncation)]
    let expected = (31.0f64 / 60.0) as f32;
    assert_eq!(one_rpx.px(), expected);
  });
}

#[test]
fn parses_and_serializes_container_units() {
  for (unit, expected) in [("cqw", LengthUnit::Cqw), ("cqh", LengthUnit::Cqh)] {
    let no_calc =
      NoCalcLength::parse_dimension_with_flags(ParsingMode::DEFAULT, false, 10.0, unit).unwrap();
    assert_eq!(no_calc.length_unit(), expected);
    assert_eq!(no_calc.unitless_value(), 10.0);

    let parsed = parse_length(&format!("10{unit}")).unwrap();
    assert_eq!(parsed.to_css_string(), format!("10{unit}"));
  }
}

#[test]
fn rejects_logical_container_units() {
  // Only the two physical container units are admitted under `lynx`; the
  // logical family stays out.
  for css in ["1cqi", "1cqb", "1cqmin", "1cqmax"] {
    assert!(parse_length(css).is_err(), "`{css}` must not parse");
  }
}

#[test]
fn parses_container_units_inside_calc() {
  let parsed = parse_length("calc(1cqw + 1cqh)").unwrap();
  assert!(parsed.is_calc());
  // `SortKey` is alphabetical: cqh, then cqw, then px.
  assert_eq!(parsed.to_css_string(), "calc(1cqh + 1cqw)");

  let joined = parse_length("calc(2px + 3cqw)").unwrap();
  assert!(joined.is_calc());
  assert_eq!(joined.to_css_string(), "calc(3cqw + 2px)");
}

#[test]
fn container_units_fall_back_to_the_viewport() {
  // `container-type` IS content-enabled under `lynx`, so an element can be a
  // size query container; this context simply has no element (media-query
  // evaluation), so `ContainerSizeQuery::none()` is the only possible query
  // and css-contain-3's no-container fallback applies: `cqw`/`cqh` resolve
  // against the small viewport, which on the servo device is just the
  // viewport (`au_viewport_size_for_viewport_unit_resolution` ignores the
  // `ViewportVariant`).
  let device = test_device(375.0);
  Context::for_media_query_evaluation(&device, QuirksMode::NoQuirks, |context| {
    let cqw = NoCalcLength::new(LengthUnit::Cqw, 10.0).to_computed_value(context);
    assert_eq!(cqw.px(), 37.5);

    let cqh = NoCalcLength::new(LengthUnit::Cqh, 10.0).to_computed_value(context);
    assert_eq!(cqh.px(), 66.7);

    // 100cq* is the whole viewport box.
    assert_eq!(
      NoCalcLength::new(LengthUnit::Cqw, 100.0)
        .to_computed_value(context)
        .px(),
      375.0
    );
    assert_eq!(
      NoCalcLength::new(LengthUnit::Cqh, 100.0)
        .to_computed_value(context)
        .px(),
      667.0
    );
  });
}

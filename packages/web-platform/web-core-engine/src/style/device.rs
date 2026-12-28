// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The document's rendering environment: the embedder-facing [`Device`]
//! profile and its stylo construction.

use euclid::{Scale, Size2D};
use stylo::context::QuirksMode;
use stylo::device::servo::{FontMetricsProvider, MediaData};
use stylo::font_metrics::FontMetrics;
use stylo::media_queries::MediaType;
use stylo::properties::ComputedValues;
use stylo::properties::style_structs::Font;
use stylo::queries::values::{
  PrefersColorScheme, PrefersContrast, PrefersReducedMotion, PrefersReducedTransparency,
};
use stylo::servo::media_features::PointerCapabilities;
use stylo::values::computed::font::GenericFontFamily;
use stylo::values::computed::{CSSPixelLength, Length};
use stylo::values::specified::font::{FONT_MEDIUM_PX, QueryFontMetricsFlags};
use stylo_traits::{CSSPixel, DevicePixel};

#[derive(Debug)]
pub struct Device {
  stylo: stylo::device::Device,
  device_size: Size2D<f32, CSSPixel>,
}

impl Device {
  #[must_use]
  pub(crate) fn new(
    width: f32,
    height: f32,
    device_pixel_ratio: f32,
    device_size: euclid::default::Size2D<f32>,
  ) -> Self {
    standards_device(
      MediaType::screen(),
      Size2D::<f32, CSSPixel>::new(width, height),
      device_size.cast_unit::<CSSPixel>(),
      Scale::<f32, CSSPixel, DevicePixel>::new(device_pixel_ratio),
      Box::new(FallbackFontMetrics),
      ComputedValues::initial_values_with_font_override(Font::initial_values()),
      PrefersColorScheme::Light,
      PointerCapabilities::COARSE,
      PointerCapabilities::COARSE,
    )
  }

  pub(crate) fn into_parts(self) -> (stylo::device::Device, Size2D<f32, CSSPixel>) {
    (self.stylo, self.device_size)
  }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Viewport {
  pub width: f32,
  pub height: f32,
  pub(crate) device_pixel_ratio: f32,
}

impl Viewport {
  #[must_use]
  pub const fn new(width: f32, height: f32) -> Self {
    Self {
      width,
      height,
      device_pixel_ratio: 1.0,
    }
  }

  #[must_use]
  pub const fn with_device_pixel_ratio(mut self, device_pixel_ratio: f32) -> Self {
    self.device_pixel_ratio = device_pixel_ratio;
    self
  }

  #[must_use]
  pub fn device(self, device_size: euclid::default::Size2D<f32>) -> Device {
    Device::new(
      self.width,
      self.height,
      self.device_pixel_ratio,
      device_size,
    )
  }
}

#[must_use]
#[cfg_attr(
  not(feature = "layout-test-utils"),
  expect(unreachable_pub, reason = "the link names it under the feature only")
)]
pub fn standards_device(
  media_type: MediaType,
  viewport_size: Size2D<f32, CSSPixel>,
  device_size: Size2D<f32, CSSPixel>,
  device_pixel_ratio: Scale<f32, CSSPixel, DevicePixel>,
  font_metrics_provider: Box<dyn FontMetricsProvider>,
  default_values: stylo::servo_arc::Arc<ComputedValues>,
  prefers_color_scheme: PrefersColorScheme,
  primary_pointer_capabilities: PointerCapabilities,
  all_pointer_capabilities: PointerCapabilities,
) -> Device {
  Device {
    stylo: stylo::device::Device::new(
      default_values,
      font_metrics_provider,
      "Submit".into(),
      (0, 0),
      MediaData {
        media_type,
        viewport_size,
        device_size: device_size * device_pixel_ratio,
        device_pixel_ratio,
        quirks_mode: QuirksMode::NoQuirks,
        prefers_color_scheme,
        prefers_contrast: PrefersContrast::NoPreference,
        prefers_reduced_motion: PrefersReducedMotion::NoPreference,
        prefers_reduced_transparency: PrefersReducedTransparency::NoPreference,
        primary_pointer_capabilities,
        all_pointer_capabilities,
      },
    ),
    device_size,
  }
}

#[derive(Debug)]
struct FallbackFontMetrics;

const X_HEIGHT_RATIO: f32 = 0.5;
const ZERO_ADVANCE_RATIO: f32 = 0.5;
const CAP_HEIGHT_RATIO: f32 = 0.7;
const ASCENT_RATIO: f32 = 0.8;

impl FontMetricsProvider for FallbackFontMetrics {
  fn query_font_metrics(
    &self,
    _vertical: bool,
    _font: &Font,
    base_size: CSSPixelLength,
    _flags: QueryFontMetricsFlags,
  ) -> FontMetrics {
    let em = base_size.px();
    FontMetrics {
      x_height: Some(Length::new(em * X_HEIGHT_RATIO)),
      zero_advance_measure: Some(Length::new(em * ZERO_ADVANCE_RATIO)),
      cap_height: Some(Length::new(em * CAP_HEIGHT_RATIO)),
      ic_width: Some(Length::new(em)),
      ascent: Length::new(em * ASCENT_RATIO),
      script_percent_scale_down: None,
      script_script_percent_scale_down: None,
    }
  }

  fn base_size_for_generic(&self, _generic: GenericFontFamily) -> Length {
    Length::new(FONT_MEDIUM_PX)
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Shared document fixture for the box-layout benchmarks.

#![allow(
  dead_code,
  reason = "each benchmark target compiles this shared fixture with a different method subset"
)]

use euclid::{Scale, Size2D};
use stylo::device::servo::FontMetricsProvider;
use stylo::font_metrics::FontMetrics;
use stylo::media_queries::MediaType;
use stylo::properties::ComputedValues;
use stylo::properties::style_structs::Font;
use stylo::queries::values::PrefersColorScheme;
use stylo::servo::media_features::PointerCapabilities;
use stylo::values::computed::font::GenericFontFamily;
use stylo::values::computed::{CSSPixelLength, Display, Length};
use stylo::values::specified::font::{FONT_MEDIUM_PX, QueryFontMetricsFlags};
use stylo_traits::{CSSPixel, DevicePixel};
use web_core_engine::layout_engine::geometry::Size;
use web_core_engine::link::layout::{Layout, NaturalSize};
use web_core_engine::link::{Document, Node, NodeId};

const TEXT_SAMPLES: &[&str] = &[
  "Settings",
  "The quick brown fox jumps over the lazy dog.",
  "Text layout shapes once and reflows under the inline constraint.",
  "Responsive interfaces mix short labels with longer paragraphs.",
];

pub(super) const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LeafContent {
  Synthetic,
  Text,
  LooseText,
}

impl LeafContent {
  pub(super) const fn is_text(self) -> bool {
    matches!(self, Self::Text | Self::LooseText)
  }
}

#[derive(Debug)]
struct BenchFontMetrics;

impl FontMetricsProvider for BenchFontMetrics {
  fn query_font_metrics(
    &self,
    _vertical: bool,
    _font: &Font,
    base_size: CSSPixelLength,
    _flags: QueryFontMetricsFlags,
  ) -> FontMetrics {
    FontMetrics {
      ascent: Length::new(base_size.px()),
      ..FontMetrics::default()
    }
  }

  fn base_size_for_generic(&self, _generic: GenericFontFamily) -> Length {
    Length::new(FONT_MEDIUM_PX)
  }
}

fn device(viewport: Size<f32>) -> web_core_engine::link::Device {
  web_core_engine::link::standards_device(
    MediaType::screen(),
    Size2D::<f32, CSSPixel>::new(viewport.width, viewport.height),
    Size2D::<f32, CSSPixel>::new(viewport.width, viewport.height),
    Scale::<f32, CSSPixel, DevicePixel>::new(1.0),
    Box::new(BenchFontMetrics),
    ComputedValues::initial_values_with_font_override(Font::initial_values()),
    PrefersColorScheme::Light,
    PointerCapabilities::empty(),
    PointerCapabilities::empty(),
  )
}

#[derive(Debug)]
pub(super) struct LayoutFixture {
  document: Document,
  root: NodeId,
  node_count: usize,
  expected_display: Display,
  text_fonts_registered: bool,
  paragraphs: Vec<NodeId>,
  loose_text_holders: Vec<NodeId>,
}

const TEXT_TAG: &str = "text";

struct TextKind;

impl web_core_engine::link::CustomElement for TextKind {
  fn is_lynx_text(&self) -> bool {
    true
  }
}

impl LayoutFixture {
  pub(super) fn new(viewport: Size<f32>, root_style: &str) -> Self {
    let expected_display = root_style
      .split(';')
      .find_map(|declaration| match declaration.trim() {
        "display:flex" => Some(Display::Flex),
        "display:grid" => Some(Display::Grid),
        "display:grid-lanes" => Some(Display::GridLanes),
        "display:linear" => Some(Display::Linear),
        "display:relative" => Some(Display::LynxRelative),
        _ => None,
      })
      .expect("every box benchmark root declares its production display mode");
    let mut document = Document::new(device(viewport), "page");
    document.define(TEXT_TAG, Box::new(TextKind));
    let root = document.document_element().id();
    document.set_inline_style(root, root_style);
    Self {
      document,
      root,
      node_count: 1,
      expected_display,
      text_fonts_registered: false,
      paragraphs: Vec::new(),
      loose_text_holders: Vec::new(),
    }
  }

  pub(super) fn root(&self) -> NodeId {
    self.root
  }

  pub(super) fn container(&mut self, parent: NodeId, style: &str) -> NodeId {
    self.push(parent, style, None)
  }

  pub(super) fn leaf(
    &mut self,
    parent: NodeId,
    style: &str,
    intrinsic: Size<f32>,
    first_baseline: Option<f32>,
  ) -> NodeId {
    self.push(parent, style, Some((intrinsic, first_baseline)))
  }

  pub(super) fn replaced(&mut self, parent: NodeId, style: &str, natural: Size<f32>) -> NodeId {
    let node = self.push(parent, style, None);
    self
      .document
      .set_natural_size(node, NaturalSize::from_size(natural));
    node
  }

  pub(super) fn leaf_with_content(
    &mut self,
    parent: NodeId,
    style: &str,
    intrinsic: Size<f32>,
    first_baseline: Option<f32>,
    content: LeafContent,
    sample_index: usize,
  ) -> NodeId {
    match content {
      LeafContent::Synthetic => self.leaf(parent, style, intrinsic, first_baseline),
      LeafContent::Text => {
        let font_size = 12 + sample_index % 4 * 2;
        let style = format!("font-family:Ahem; font-size:{font_size}px; {style}");
        let node = self.push_tagged(parent, TEXT_TAG, &style, None);
        self.text(node, TEXT_SAMPLES[sample_index % TEXT_SAMPLES.len()]);
        self.paragraphs.push(node);
        node
      }
      LeafContent::LooseText => {
        let font_size = 12 + sample_index % 4 * 2;
        let style = format!("display:flex; font-family:Ahem; font-size:{font_size}px; {style}");
        let node = self.container(parent, &style);
        self.text(node, TEXT_SAMPLES[sample_index % TEXT_SAMPLES.len()]);
        self.loose_text_holders.push(node);
        node
      }
    }
  }

  pub(super) fn paragraph(&mut self, parent: NodeId, style: &str) -> NodeId {
    let node = self.push_tagged(parent, TEXT_TAG, style, None);
    self.paragraphs.push(node);
    node
  }

  pub(super) fn text_scope(&mut self, parent: NodeId, style: &str) -> NodeId {
    self.push_tagged(parent, TEXT_TAG, style, None)
  }

  pub(super) fn set_style(&mut self, node: NodeId, style: &str) {
    self.document.set_inline_style(node, style);
  }

  pub(super) fn text(&mut self, parent: NodeId, text: &str) -> NodeId {
    if !self.text_fonts_registered {
      assert_eq!(
        self
          .document
          .register_fonts(web_core_engine::link::FontBlob::from_static(AHEM)),
        1
      );
      self.text_fonts_registered = true;
    }
    let node = self.document.create_text_node(text);
    self.document.append_child(parent, node);
    self.node_count += 1;
    node
  }

  fn push(
    &mut self,
    parent: NodeId,
    style: &str,
    leaf_metrics: Option<(Size<f32>, Option<f32>)>,
  ) -> NodeId {
    self.push_tagged(parent, "view", style, leaf_metrics)
  }

  fn push_tagged(
    &mut self,
    parent: NodeId,
    tag: &str,
    style: &str,
    leaf_metrics: Option<(Size<f32>, Option<f32>)>,
  ) -> NodeId {
    let node = self.document.create_element(tag);
    self.document.set_inline_style(node, style);
    self.document.append_child(parent, node);
    if let Some((size, first_baseline)) = leaf_metrics {
      self
        .document
        .set_leaf_metrics_for_testing(node, size, first_baseline);
    }
    self.node_count += 1;
    node
  }

  pub(super) fn prepare(mut self) -> Self {
    self.document.layout();
    let display = *self
      .document
      .get(self.root)
      .and_then(Node::computed_style)
      .expect("the attached benchmark root is styled")
      .get_display();
    assert_eq!(
      display, self.expected_display,
      "the benchmark root's display declaration must reach dom"
    );
    for &paragraph in &self.paragraphs {
      let hidden = self
        .document
        .get(paragraph)
        .and_then(Node::computed_style)
        .is_some_and(|style| style.get_display().is_none());
      assert!(
        hidden
          || self
            .document
            .text_block_size(paragraph)
            .is_some_and(|size| size.width > 0.0),
        "a text leaf that renders must lay its text out as a paragraph"
      );
    }
    for &holder in &self.loose_text_holders {
      let hidden = self
        .document
        .get(holder)
        .and_then(Node::computed_style)
        .is_some_and(|style| style.get_display().is_none());
      assert!(
        hidden || self.document.anonymous_box_count_for_testing(holder) == 1,
        "a loose-text leaf that renders must box its text"
      );
    }

    let mut nodes = Vec::with_capacity(self.node_count);
    nodes.push(self.root);
    let mut index = 0;
    while let Some(&node) = nodes.get(index) {
      let children = self
        .document
        .get(node)
        .expect("benchmark nodes remain live")
        .children()
        .map(Node::id)
        .collect::<Vec<_>>();
      nodes.extend(children);
      index += 1;
    }
    assert_eq!(nodes.len(), self.node_count);
    for node in nodes.into_iter().rev() {
      self.document.invalidate_layout_for_testing(node);
    }
    self
  }

  pub(super) fn node_count(&self) -> usize {
    self.node_count
  }

  pub(super) fn run(&mut self) -> Layout {
    self.document.layout();
    self.node_layout(self.root)
  }

  pub(super) fn node_layout(&self, node: NodeId) -> Layout {
    let layout = self
      .document
      .rounded_layout(node)
      .expect("benchmark node remains live");
    let mut snapshot = Layout::with_order(layout.order);
    snapshot.location = layout.location;
    snapshot.size = layout.size;
    snapshot.content_size = layout.content_size;
    snapshot.border = layout.border;
    snapshot.padding = layout.padding;
    snapshot.margin = layout.margin;
    snapshot
  }

  pub(super) fn invalidate(&mut self, node: NodeId) {
    self.document.invalidate_layout_for_testing(node);
  }

  pub(super) fn invalidate_root(&mut self) {
    self.document.invalidate_layout_for_testing(self.root);
  }
}

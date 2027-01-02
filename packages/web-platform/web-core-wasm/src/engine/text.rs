// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The laid-out text of every Lynx text host on the wire.
//!
//! The engine breaks lines and places runs (`Document::laid_out_text`) by the
//! widths the browser measured for it (`fonts.rs`). Most texts go as
//! characters the browser sets in the host (`loose.rs`), the rest as
//! `SetText`: one positioned element a run (`docs/ui-ops.md`, "Text"). A run is
//! drawn in the card's own computed font, the one its width was measured in.
//! Which face of the family list has a character, and whether a bold or a
//! slant is synthesized, the browser decides, in the canvas and in the page by
//! the same rules.
//!
//! An inline element of the text (`inline-text`, a nested `text`,
//! `inline-truncation`) has no box, but scripts address it and events start
//! at it, so it has an element (`Kind::Inline`) exactly while it has a run on
//! the screen.
//!
//! Lines are grouped by the baseline each run sits on, so a run that
//! `vertical-align` moves becomes a wire line of its own, with the height of
//! the laid-out line it came from.
//!
//! What the text host cannot give its runs is written on each run. A gradient
//! `color` is web-core's lowering, a background clipped to transparent text; a
//! host cannot clip to positioned lines, so every run carries the gradient
//! offset by its place in the gradient's box.
//! A `text-decoration` reaches a run from every element above it, most of
//! which have no element around the run; one element holds one decoration, so
//! the run has all the lines in the innermost one's style. As in web-core's
//! lowering, `currentcolor` is transparent under a gradient `color`; a
//! decoration of a colour that shows is drawn before one of none. A run states
//! `pointer-events: none` of its inline element, whose styles are not sent.

mod loose;

use std::borrow::Cow;
use std::fmt::Write;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::rc::Rc;
use std::sync::LazyLock;

use rustc_hash::{FxHashMap, FxHashSet};
use smallvec::SmallVec;
use web_core_engine::link::layout::{LaidOutItem, LaidOutRun, LaidOutText};
use web_core_engine::link::stylo::color::AbsoluteColor;
use web_core_engine::link::stylo::properties::ComputedValues;
use web_core_engine::link::stylo::values::computed::ColorPropertyValue;
use web_core_engine::link::{
  ComputedTextReader, Document, LonghandEquals, NodeId, ReadStyle, Rect, ResolvedLonghands, ToCss,
};
use web_core_engine::lynx::{LYNX_TEXT_TAGS, LynxDocument};

use self::loose::{LooseLines, LooseText, loose_lines};
use super::attributes;
use super::ids::WireIds;
use crate::ops::{Kind, OpWriter};

const IDX_FONT_FAMILY: usize = 0;
const IDX_FONT_WEIGHT: usize = 1;
const IDX_FONT_STRETCH: usize = 2;
const IDX_FONT_STYLE: usize = 3;
const IDX_COLOR: usize = 4;
const IDX_OPTIONAL_START: usize = 5;
const IDX_DECORATION_LINE: usize = 14;
const IDX_DECORATION_STYLE: usize = 15;
const IDX_DECORATION_THICKNESS: usize = 16;

fn never_equals(_: &ComputedValues, _: &ComputedValues) -> bool {
  false
}

static RESOLVED_TEXT: LazyLock<ResolvedLonghands> = LazyLock::new(|| {
  ResolvedLonghands::new([
    (
      "font-family",
      ComputedValues::font_family_equals as LonghandEquals,
    ),
    ("font-weight", ComputedValues::font_weight_equals),
    ("font-stretch", ComputedValues::font_width_equals),
    ("font-style", ComputedValues::font_style_equals),
    ("color", ComputedValues::color_equals),
    ("pointer-events", ComputedValues::pointer_events_equals),
    ("letter-spacing", ComputedValues::letter_spacing_equals),
    ("word-spacing", never_equals),
    (
      "font-feature-settings",
      ComputedValues::font_feature_settings_equals,
    ),
    (
      "font-variation-settings",
      ComputedValues::font_variation_settings_equals,
    ),
    (
      "font-variant-ligatures",
      ComputedValues::font_variant_ligatures_equals,
    ),
    ("font-kerning", ComputedValues::font_kerning_equals),
    ("text-shadow", ComputedValues::text_shadow_equals),
    (
      "font-optical-sizing",
      ComputedValues::font_optical_sizing_equals,
    ),
    (
      "text-decoration-line",
      ComputedValues::text_decoration_line_equals,
    ),
    (
      "text-decoration-style",
      ComputedValues::text_decoration_style_equals,
    ),
    (
      "text-decoration-thickness",
      ComputedValues::text_decoration_thickness_equals,
    ),
  ])
});

pub(super) fn warmup() {
  let _ = &*RESOLVED_TEXT;
}

const OPTIONAL: [(&str, &[&str]); 9] = [
  ("pointer-events", &["auto"]),
  ("letter-spacing", &["normal", "0px"]),
  ("word-spacing", &["0px", "normal"]),
  ("font-feature-settings", &["normal"]),
  ("font-variation-settings", &["normal"]),
  ("font-variant-ligatures", &["normal"]),
  ("font-kerning", &["auto"]),
  ("text-shadow", &["none"]),
  ("font-optical-sizing", &["auto"]),
];

const DECORATION: [(usize, &str); 2] = [
  (IDX_DECORATION_STYLE, "text-decoration-style"),
  (IDX_DECORATION_THICKNESS, "text-decoration-thickness"),
];

type LaidOutLines<'t> = Vec<(f32, f32, Vec<LaidOutRun<'t>>)>;

type WireRun = (f32, f32, String, String, f32, Option<u32>);

type RunStyle = Vec<(&'static str, Cow<'static, str>)>;

type StyleKey = (NodeId, NodeId, u32);

const LOOSE_BASE: [(&str, &str); 4] = [
  ("font-weight", "400"),
  ("font-stretch", "100%"),
  ("font-style", "normal"),
  ("text-align", "left"),
];

#[derive(Clone, Copy, Debug)]
pub(crate) struct RunOffset {
  pub(crate) run: usize,
  pub(crate) offset: u32,
}

#[derive(Debug, Default)]
struct Host {
  sources: Vec<NodeId>,
  sent: Option<u64>,
  loose: Option<Box<SentLoose>>,
}

#[derive(Debug, Default)]
struct SentLoose {
  text: u64,
  stated: Vec<(&'static str, u64)>,
}

#[derive(Clone, Copy, Debug)]
struct Inline {
  host: NodeId,
  parent: NodeId,
}

#[derive(Debug, Default)]
pub(crate) struct TextState {
  hosts: FxHashMap<NodeId, Host>,
  sources: FxHashMap<NodeId, Vec<NodeId>>,
  inlines: FxHashMap<NodeId, Inline>,
  inlines_of: FxHashMap<NodeId, Vec<NodeId>>,
  decorating: FxHashSet<NodeId>,
}

fn lines_by_baseline<'t>(text: &'t LaidOutText<'t>) -> LaidOutLines<'t> {
  let mut lines: LaidOutLines<'t> = Vec::new();
  for line in text.lines() {
    let first = lines.len();
    for item in line.items() {
      let LaidOutItem::Run(run) = item else {
        continue;
      };
      let known = lines[first..]
        .iter()
        .position(|(baseline, ..)| baseline.to_bits() == run.baseline.to_bits());
      if let Some(at) = known {
        lines[first + at].2.push(run);
      } else {
        lines.push((run.baseline, line.bottom() - line.top(), vec![run]));
      }
    }
  }
  lines
}

fn inline_chain(document: &Document, node: NodeId, host: NodeId) -> Vec<NodeId> {
  let mut chain = Vec::new();
  let mut current = Some(node);
  while let Some(id) = current.filter(|id| *id != host) {
    let Some(node) = document.get(id) else { break };
    if node
      .tag_name()
      .is_some_and(|tag| LYNX_TEXT_TAGS.contains(&tag))
    {
      chain.push(id);
    }
    current = node.flat_parent_id();
  }
  chain.reverse();
  chain
}

fn write_lines(writer: &mut OpWriter, wire: u32, lines: &[(f32, f32, Vec<WireRun>)]) {
  let mut text = writer.set_text(wire);
  for (baseline, height, runs) in lines {
    text.line(*baseline, *height);
    for (x, advance, characters, style, content, inline) in runs {
      text
        .run(*x, *advance, characters, style)
        .within(*content, *inline);
    }
  }
}

fn fingerprint(size: (f32, f32), lines: &[(f32, f32, Vec<WireRun>)]) -> u64 {
  let mut hasher = DefaultHasher::new();
  let numbers = |values: &[f32], hasher: &mut DefaultHasher| {
    for value in values {
      value.to_bits().hash(hasher);
    }
  };
  numbers(&[size.0, size.1], &mut hasher);
  for (baseline, height, runs) in lines {
    numbers(&[*baseline, *height], &mut hasher);
    runs.len().hash(&mut hasher);
    for (x, advance, characters, style, content, inline) in runs {
      numbers(&[*x, *advance, *content], &mut hasher);
      (characters, style, inline).hash(&mut hasher);
    }
  }
  hasher.finish()
}

fn hash_of(value: impl Hash) -> u64 {
  let mut hasher = DefaultHasher::new();
  value.hash(&mut hasher);
  hasher.finish()
}

fn style_key(run: &LaidOutRun<'_>) -> StyleKey {
  (run.node, run.color_node, run.font_size.to_bits())
}

fn style_text(style: &RunStyle) -> String {
  let mut text = String::new();
  for (property, value) in style {
    if !text.is_empty() {
      text.push_str("; ");
    }
    text.push_str(property);
    text.push_str(": ");
    text.push_str(value);
  }
  text
}

fn destroy(node: NodeId, writer: &mut OpWriter, ids: &WireIds) {
  if let Some(wire) = ids.get(node) {
    writer.destroy(wire);
  }
}

fn write_gradient(
  style: &mut String,
  document: &Document,
  run: &LaidOutRun<'_>,
  tile: Rect<f32>,
  line_height: f32,
) {
  let Some(gradient) = document.computed_style_text(run.color_node, "color", true) else {
    return;
  };
  let half_leading = ((line_height - run.ascent - run.descent) / 2.0).floor();
  let top = run.baseline - run.ascent - half_leading;
  let _ = write!(
    style,
    "; background: {gradient} {}px {}px / {}px {}px no-repeat; \
         -webkit-background-clip: text; background-clip: text",
    tile.origin.x - run.x,
    tile.origin.y - top,
    tile.size.width,
    tile.size.height,
  );
}

fn decoration_color(document: &Document, node: NodeId) -> Option<AbsoluteColor> {
  let style = document.get(node)?.computed_style()?;
  let current = match style.get_inherited_text().color {
    ColorPropertyValue::Color(color) => color,
    ColorPropertyValue::Gradient(..) => AbsoluteColor::TRANSPARENT_BLACK,
  };
  let color = &style.get_text().text_decoration_color;
  Some(color.resolve_to_absolute(&current))
}

type CachedStyleKey = (ReadStyle, ReadStyle, u32);
type CachedRunStyle = Rc<[(&'static str, Cow<'static, str>)]>;

pub(crate) struct TextReading<'a> {
  reader: ComputedTextReader<'a>,
  plain_cache: FxHashMap<CachedStyleKey, CachedRunStyle>,
}

fn read_text(reader: &mut ComputedTextReader<'_>, style: Option<ReadStyle>, idx: usize) -> String {
  style
    .and_then(|s| reader.text(s, idx))
    .map(str::to_owned)
    .unwrap_or_default()
}

fn push_decorations(
  document: &Document,
  reader: &mut ComputedTextReader<'_>,
  decorating_nodes: &[NodeId],
  style: &mut RunStyle,
) {
  let mut decorating: Vec<(NodeId, AbsoluteColor)> = decorating_nodes
    .iter()
    .copied()
    .filter_map(|node| Some((node, decoration_color(document, node)?)))
    .collect();
  if decorating.iter().any(|(_, color)| color.alpha > 0.0) {
    decorating.retain(|(_, color)| color.alpha > 0.0);
  }
  if let Some(&(innermost, color)) = decorating.first() {
    let mut lines = String::new();
    for &(node, _) in &decorating {
      let node_style = reader.read(node);
      let line_val = read_text(reader, node_style, IDX_DECORATION_LINE);
      for line in line_val.split(' ') {
        if !lines.split(' ').any(|known| known == line) {
          if !lines.is_empty() {
            lines.push(' ');
          }
          lines.push_str(line);
        }
      }
    }
    style.push(("text-decoration-line", lines.into()));
    style.push(("text-decoration-color", color.to_css_string().into()));
    let innermost_style = reader.read(innermost);
    for (idx, property) in DECORATION {
      style.push((property, read_text(reader, innermost_style, idx).into()));
    }
  }
}

fn style_of(
  document: &Document,
  reading: &mut TextReading<'_>,
  run: &LaidOutRun<'_>,
  within: Option<NodeId>,
  gradient: bool,
) -> (RunStyle, SmallVec<[NodeId; 2]>) {
  let decorating_nodes: SmallVec<[NodeId; 2]> = document.decorating_elements(run.node).collect();
  let run_style = reading.reader.read(run.node);
  let color_style = reading.reader.read(run.color_node);
  let cache_key = if within.is_none() && !gradient && decorating_nodes.is_empty() {
    if let (Some(rs), Some(cs)) = (run_style, color_style) {
      let key = (rs, cs, run.font_size.to_bits());
      if let Some(cached) = reading.plain_cache.get(&key) {
        return (cached.to_vec(), decorating_nodes);
      }
      Some(key)
    } else {
      None
    }
  } else {
    None
  };

  let reader = &mut reading.reader;
  let color = if gradient {
    Cow::Borrowed("transparent")
  } else {
    read_text(reader, color_style, IDX_COLOR).into()
  };
  let weight = if run_style.is_some_and(|s| reader.is_initial(s, IDX_FONT_WEIGHT)) {
    Cow::Borrowed("400")
  } else {
    read_text(reader, run_style, IDX_FONT_WEIGHT).into()
  };
  let stretch = if run_style.is_some_and(|s| reader.is_initial(s, IDX_FONT_STRETCH)) {
    Cow::Borrowed("100%")
  } else {
    read_text(reader, run_style, IDX_FONT_STRETCH).into()
  };
  let slant = if run_style.is_some_and(|s| reader.is_initial(s, IDX_FONT_STYLE)) {
    Cow::Borrowed("normal")
  } else {
    read_text(reader, run_style, IDX_FONT_STYLE).into()
  };
  let mut style: RunStyle = Vec::with_capacity(8);
  style.push((
    "font-family",
    read_text(reader, run_style, IDX_FONT_FAMILY).into(),
  ));
  style.push(("font-size", format!("{}px", run.font_size).into()));
  style.push(("font-weight", weight));
  style.push(("font-stretch", stretch));
  style.push(("font-style", slant));
  style.push(("color", color));
  for (offset, (property, defaults)) in OPTIONAL.iter().enumerate() {
    let idx = IDX_OPTIONAL_START + offset;
    let target_style = if *property == "pointer-events" {
      let Some(inline) = within else { continue };
      reader.read(inline)
    } else {
      run_style
    };
    let Some(s) = target_style else { continue };
    if reader.is_initial(s, idx) {
      continue;
    }
    let Some(text) = reader.text(s, idx) else {
      continue;
    };
    if text.is_empty() || defaults.contains(&text) {
      continue;
    }
    style.push((property, text.to_owned().into()));
  }
  if !decorating_nodes.is_empty() {
    push_decorations(document, reader, &decorating_nodes, &mut style);
  }
  if let Some(key) = cache_key {
    reading.plain_cache.insert(key, Rc::from(style.as_slice()));
  }
  (style, decorating_nodes)
}

fn loose_style(
  document: &LynxDocument,
  reading: &mut TextReading<'_>,
  lines: &LooseLines<'_>,
  decorating_out: &mut FxHashSet<NodeId>,
) -> Option<RunStyle> {
  let mut runs = lines.runs();
  let first = runs.next()?;
  let (mut style, first_decorating) = style_of(document, reading, first, None, false);
  decorating_out.extend(first_decorating);
  let mut same = style_key(first);
  for run in runs {
    let key = style_key(run);
    if key != same {
      let (other, other_decorating) = style_of(document, reading, run, None, false);
      decorating_out.extend(other_decorating);
      if other != style {
        return None;
      }
      same = key;
    }
  }
  style.push(("line-height", format!("{}px", lines.height).into()));
  style.push(("text-align", lines.align.into()));
  style.retain(|(property, value)| !LOOSE_BASE.contains(&(property, value)));
  Some(style)
}

impl TextState {
  #[cfg(test)]
  pub(crate) fn forget_sent(&mut self) -> Vec<NodeId> {
    for host in self.hosts.values_mut() {
      host.sent = None;
      host.loose = None;
    }
    self.hosts.keys().copied().collect()
  }

  pub(crate) fn is_loose(&self, host: NodeId) -> bool {
    self
      .hosts
      .get(&host)
      .is_some_and(|known| known.loose.is_some())
  }

  pub(super) fn source_unit(
    &self,
    document: &LynxDocument,
    host: NodeId,
    at: RunOffset,
  ) -> Option<usize> {
    let text = document.laid_out_text(host)?;
    let unit = if self.is_loose(host) {
      loose_lines(document, host, &text)?.source_unit(&text, at.offset)
    } else {
      let lines = lines_by_baseline(&text);
      let run = lines.iter().flat_map(|(.., runs)| runs).nth(at.run)?;
      text.source_unit(run, at.offset)
    };
    usize::try_from(unit).ok()
  }

  pub(crate) fn hosts_of(&self, source: NodeId) -> &[NodeId] {
    self.sources.get(&source).map_or(&[], Vec::as_slice)
  }

  pub(crate) fn redecorated(
    &mut self,
    document: &Document,
    changed: impl Iterator<Item = NodeId>,
  ) -> Vec<NodeId> {
    let mut roots: FxHashSet<NodeId> = FxHashSet::default();
    for node in changed {
      if self.decorating.remove(&node) || document.is_decorating(node) {
        roots.insert(node);
      }
    }
    if roots.is_empty() {
      return Vec::new();
    }
    self
      .hosts
      .keys()
      .copied()
      .filter(|host| {
        std::iter::successors(Some(*host), |id| document.get(*id)?.flat_parent_id())
          .any(|id| roots.contains(&id))
      })
      .collect()
  }

  pub(crate) fn forget_decorating(&mut self, node: NodeId) {
    self.decorating.remove(&node);
  }

  pub(crate) fn has_inline(&self, node: NodeId) -> bool {
    self.inlines.contains_key(&node)
  }

  pub(crate) fn drop_stale_inlines(
    &mut self,
    document: &Document,
    changed: &[NodeId],
    writer: &mut OpWriter,
    ids: &WireIds,
  ) {
    if self.inlines.is_empty() {
      return;
    }
    for &node in changed {
      if (document.get(node).is_none() || document.has_layout_box(node))
        && self.inlines.remove(&node).is_some()
      {
        destroy(node, writer, ids);
      }
    }
  }

  fn sync_inlines(
    &mut self,
    document: &LynxDocument,
    host: NodeId,
    inlines: Vec<(NodeId, NodeId)>,
    writer: &mut OpWriter,
    ids: &mut WireIds,
  ) -> bool {
    let mut changed = false;
    for previous in self.inlines_of.remove(&host).unwrap_or_default() {
      if !inlines.iter().any(|(node, _)| *node == previous) {
        self.drop_inline(previous, host, writer, ids);
        changed = true;
      }
    }
    for &(node, parent) in &inlines {
      let wire = ids.assign(node);
      let known = self.inlines.insert(node, Inline { host, parent });
      if known.is_none()
        && let Some(element) = document.get(node)
      {
        writer.create(wire, Kind::Inline);
        attributes::write_all(document, element, wire, Kind::Inline, writer);
      }
      if known.is_none_or(|known| known.parent != parent) {
        writer.set_inline(wire, ids.assign(parent));
        changed = true;
      }
    }
    if !inlines.is_empty() {
      self
        .inlines_of
        .insert(host, inlines.into_iter().map(|(node, _)| node).collect());
    }
    changed
  }

  fn drop_inline(&mut self, node: NodeId, host: NodeId, writer: &mut OpWriter, ids: &WireIds) {
    if self
      .inlines
      .get(&node)
      .is_some_and(|inline| inline.host == host)
    {
      self.inlines.remove(&node);
      destroy(node, writer, ids);
    }
  }

  pub(crate) fn forget(
    &mut self,
    document: &mut Document,
    host: NodeId,
    writer: &mut OpWriter,
    ids: &WireIds,
  ) {
    for node in self.inlines_of.remove(&host).unwrap_or_default() {
      self.drop_inline(node, host, writer, ids);
    }
    if let Some(known) = self.hosts.remove(&host) {
      for source in known.sources {
        if let Some(hosts) = self.sources.get_mut(&source) {
          hosts.retain(|known| *known != host);
          if hosts.is_empty() {
            self.sources.remove(&source);
          }
        }
      }
      if document.get(host).is_some() {
        document.set_text_layout_reporting(host, false);
      }
    }
  }

  pub(crate) fn new_reader(document: &LynxDocument) -> TextReading<'_> {
    TextReading {
      reader: document.computed_text_reader_of(&RESOLVED_TEXT),
      plain_cache: FxHashMap::default(),
    }
  }

  pub(crate) fn ensure_reporting(&self, document: &mut LynxDocument, host: NodeId) {
    if !self.hosts.contains_key(&host) {
      document.set_text_layout_reporting(host, true);
    }
  }

  #[cfg(test)]
  pub(crate) fn write(
    &mut self,
    document: &mut LynxDocument,
    host: NodeId,
    is_parent: bool,
    writer: &mut OpWriter,
    ids: &mut WireIds,
  ) -> bool {
    self.ensure_reporting(document, host);
    let mut reader = Self::new_reader(document);
    self.write_with_reader(document, &mut reader, host, is_parent, writer, ids)
  }

  pub(crate) fn write_with_reader(
    &mut self,
    document: &LynxDocument,
    reading: &mut TextReading<'_>,
    host: NodeId,
    is_parent: bool,
    writer: &mut OpWriter,
    ids: &mut WireIds,
  ) -> bool {
    let Some(wire) = ids.get(host) else {
      return false;
    };
    let (border, size) = document
      .rounded_layout(host)
      .map_or(((0.0, 0.0), (0.0, 0.0)), |layout| {
        (
          (layout.border.left, layout.border.top),
          (layout.size.width, layout.size.height),
        )
      });
    let mut sources: FxHashSet<NodeId> = FxHashSet::default();
    let mut strict: FxHashMap<StyleKey, String> = FxHashMap::default();
    let mut inlines: Vec<(NodeId, NodeId)> = Vec::new();
    let mut lines: Vec<(f32, f32, Vec<WireRun>)> = Vec::new();
    if let Some(text) = document.laid_out_text(host) {
      if !is_parent
        && let Some(lines) = loose_lines(document, host, &text)
        && let Some(style) = loose_style(document, reading, &lines, &mut self.decorating)
      {
        for run in lines.runs() {
          sources.extend([run.node, run.color_node]);
        }
        let characters = lines.text(&text);
        self.sync_inlines(document, host, Vec::new(), writer, ids);
        let sent = hash_of((size.0.to_bits(), size.1.to_bits(), &style, &characters));
        let previous = self.hosts.get(&host).and_then(|known| known.sent);
        let loose = self.write_loose(host, wire, &style, &characters, writer);
        self.remember(host, sources, sent, Some(Box::new(loose)));
        return previous != Some(sent);
      }
      for (baseline, height, laid_out) in lines_by_baseline(&text) {
        let mut runs = Vec::with_capacity(laid_out.len());
        for run in laid_out {
          sources.insert(run.node);
          let mut innermost = host;
          for node in inline_chain(document, run.node, host) {
            if !inlines.iter().any(|(known, _)| *known == node) {
              inlines.push((node, innermost));
            }
            innermost = node;
          }
          let within = (innermost != host).then_some(innermost);
          let inline = within.map(|inline| ids.assign(inline));
          sources.insert(run.color_node);
          sources.extend(within);
          let gradient = text.gradient_box(&run);
          let decorating = &mut self.decorating;
          let mut style = strict
            .entry(style_key(&run))
            .or_insert_with(|| {
              let (computed, dec) = style_of(document, reading, &run, within, gradient.is_some());
              decorating.extend(dec);
              style_text(&computed)
            })
            .clone();
          if let Some(tile) = gradient {
            write_gradient(&mut style, document, &run, tile, height);
          }
          runs.push((
            run.x - border.0,
            run.advance,
            run.text.to_owned(),
            style,
            run.ascent + run.descent,
            inline,
          ));
        }
        lines.push((baseline - border.1, height, runs));
      }
    }
    let inlines_changed = self.sync_inlines(document, host, inlines, writer, ids);
    let sent = fingerprint(size, &lines);
    let previous = self.hosts.get(&host).and_then(|known| known.sent);
    let loose = self
      .hosts
      .get_mut(&host)
      .and_then(|known| known.loose.take());
    self.remember(host, sources, sent, None);
    if !inlines_changed && loose.is_none() && previous == Some(sent) {
      return false;
    }
    for (property, _) in loose.into_iter().flat_map(|loose| loose.stated) {
      writer.remove_style(wire, property);
    }
    write_lines(writer, wire, &lines);
    true
  }

  fn write_loose(
    &mut self,
    host: NodeId,
    wire: u32,
    style: &RunStyle,
    text: &LooseText,
    writer: &mut OpWriter,
  ) -> SentLoose {
    let before = self
      .hosts
      .get_mut(&host)
      .and_then(|known| known.loose.take());
    let is_new = before.is_none();
    let mut before = before.map(|before| *before).unwrap_or_default();
    for (property, _) in &before.stated {
      if !style.iter().any(|(stated, _)| stated == property) {
        writer.remove_style(wire, property);
      }
    }
    let stated: Vec<_> = style
      .iter()
      .map(|(property, value)| (*property, hash_of(value)))
      .collect();
    for (known, (property, value)) in stated.iter().zip(style) {
      if !before.stated.contains(known) {
        writer.set_style(wire, property, value);
      }
    }
    before.stated = stated;
    let sent = hash_of(text);
    if is_new || before.text != sent {
      before.text = sent;
      writer.set_loose_text(wire, &text.characters, &text.ends);
    }
    before
  }

  fn remember(
    &mut self,
    host: NodeId,
    sources: FxHashSet<NodeId>,
    sent: u64,
    loose: Option<Box<SentLoose>>,
  ) {
    let previous = self.hosts.remove(&host).unwrap_or_default();
    for source in previous.sources {
      if !sources.contains(&source)
        && let Some(hosts) = self.sources.get_mut(&source)
      {
        hosts.retain(|known| *known != host);
        if hosts.is_empty() {
          self.sources.remove(&source);
        }
      }
    }
    let mut list: Vec<NodeId> = sources.into_iter().collect();
    list.sort_unstable_by_key(|id| id.to_bits());
    for &source in &list {
      let hosts = self.sources.entry(source).or_default();
      if !hosts.contains(&host) {
        hosts.push(host);
      }
    }
    let known = Host {
      sources: list,
      sent: Some(sent),
      loose,
    };
    self.hosts.insert(host, known);
  }
}

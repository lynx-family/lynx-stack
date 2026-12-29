// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The laid-out text of every Lynx text host on the wire, and the faces the
//! engine and the browser share.
//!
//! The engine breaks lines and places runs (`Document::laid_out_text`). Most
//! texts go as characters the browser sets in the host (`loose.rs`), the rest
//! as `SetText`: one positioned element a run. A run's style therefore has to
//! make the browser draw exactly the glyphs parley measured, without choosing
//! a face or synthesizing (`docs/ui-ops.md`, "Text").
//! Which runs are slanted is parley's decision, and which are emboldened the
//! browser's rule, since synthesized bold moves no glyph: weight 600 or more
//! over a face that is neither bold nor variable. parley also emboldens a
//! thinner face at a lower weight, so that run asks for 600. How the glyphs
//! look is the browser's, and `font-synthesis` allows it for that run alone.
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
//! Fonts. The engine sees no system fonts, so every face is registered from
//! bytes under an alias, and the main thread registers a `FontFace` under
//! the same alias from the same bytes. The bytes are held once for all engines
//! of the page, so a file that is several faces has one id, and what is known of
//! it is known of the file. One alias per file: the browser cannot tell two
//! files of one family apart. The first font serves the generic families and
//! ends every family list, so text that names no registered family has glyphs
//! and real line metrics; a character it lacks is taken from the later fonts,
//! in the order they came. One that no font has is a box of `missing-font.ttf`
//! (`scripts/missing-font.ts`), on both sides under `MISSING_ALIAS`, so that a
//! missing font shows. The faces outlive a document, because the bundle's
//! configuration may replace the empty one. Layout asks for a card's own
//! `@font-face` when text first names it; the main thread loads the file, since
//! the browser needs the same bytes. A `local()` source is skipped: the
//! browser would draw glyphs nobody measured. The page may answer for the
//! characters no face covers, by script, when it said it would.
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
use std::sync::LazyLock;

use rustc_hash::{FxHashMap, FxHashSet};
use web_core_engine::link::layout::{LaidOutItem, LaidOutRun, LaidOutText};
use web_core_engine::link::stylo::color::AbsoluteColor;
use web_core_engine::link::stylo::properties::ComputedValues;
use web_core_engine::link::stylo::values::computed::ColorPropertyValue;
use web_core_engine::link::stylo::values::computed::font::SingleFontFamily;
use web_core_engine::link::{
  Document, FallbackFontRequest, FontBlob, FontFaceId, FontFaceSource, NodeId, Rect, ToCss,
};
use web_core_engine::lynx::{LYNX_TEXT_TAGS, LynxDocument};

use self::loose::{LooseLines, LooseText, loose_lines};
use super::attributes;
use super::ids::WireIds;
use crate::ops::{Kind, OpWriter};

pub(crate) const MISSING_ALIAS: &str = "lynx-missing-font";

pub(crate) static MISSING_FONT: LazyLock<FontBlob> =
  LazyLock::new(|| FontBlob::from_static(include_bytes!("missing-font.ttf")));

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

const DECORATION: [&str; 2] = ["text-decoration-style", "text-decoration-thickness"];

const BROWSER_BOLD: f32 = 600.0;

type LaidOutLines<'t> = Vec<(f32, f32, Vec<LaidOutRun<'t>>)>;

type WireRun = (f32, f32, String, String, f32, Option<u32>);

type RunStyle = Vec<(&'static str, Cow<'static, str>)>;

type StyleKey = (NodeId, NodeId, u64, u32);

const LOOSE_BASE: [(&str, &str); 5] = [
  ("font-weight", "400"),
  ("font-stretch", "100%"),
  ("font-style", "normal"),
  ("font-synthesis", "none"),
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

#[derive(Debug)]
pub(crate) enum FontError {
  AliasInUse,
  NoFace,
}

impl core::fmt::Display for FontError {
  fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    f.write_str(match self {
      Self::AliasInUse => "a font is already registered under this alias",
      Self::NoFace => "the bytes hold no font face",
    })
  }
}

impl std::error::Error for FontError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FontLoad {
  pub(crate) key: u32,
  pub(crate) urls: Vec<String>,
}

#[derive(Debug)]
struct AnsweredFace {
  blob: u64,
  alias: Box<str>,
  family: Option<Box<str>>,
}

#[derive(Debug)]
struct FallbackAsk {
  key: u32,
  request: FallbackFontRequest,
  fonts: Vec<(FontBlob, Box<str>)>,
}

#[derive(Debug, Default)]
pub(crate) struct TextState {
  faces: Vec<(FontBlob, Box<str>)>,
  regular: FxHashSet<u64>,
  answered: Vec<AnsweredFace>,
  fallbacks: Vec<FallbackAsk>,
  next_fallback: u32,
  asked: Vec<(FontFaceId, Box<str>)>,
  loads: Vec<FontLoad>,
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

fn quoted(family: &str) -> String {
  let mut out = String::with_capacity(family.len() + 2);
  out.push('"');
  for ch in family.chars() {
    if matches!(ch, '"' | '\\') {
      out.push('\\');
    }
    out.push(ch);
  }
  out.push('"');
  out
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
  (
    run.node,
    run.color_node,
    run.font.blob_id(),
    run.font.size().to_bits(),
  )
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

fn add_face(document: &mut Document, blob: &FontBlob, alias: &str, default: bool) -> usize {
  let faces = document.register_fonts_as(blob.clone(), alias);
  if faces != 0 {
    document.register_covering_fallback_fonts(blob.clone());
  }
  if default && faces != 0 {
    document.set_default_font_family(alias);
    document.set_last_font_family(alias);
  }
  faces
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
  let ascent = run.font.ascent().round();
  let content = ascent + run.font.descent().round();
  let top = run.baseline - ascent - (line_height - content) / 2.0;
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

impl TextState {
  pub(crate) fn register(
    &mut self,
    document: &mut Document,
    alias: &str,
    file: &FontBlob,
  ) -> Result<usize, FontError> {
    if alias == MISSING_ALIAS || self.faces.iter().any(|(_, known)| **known == *alias) {
      return Err(FontError::AliasInUse);
    }
    let faces = add_face(document, file, alias, self.faces.is_empty());
    if faces == 0 {
      return Err(FontError::NoFace);
    }
    self.note_weight(file);
    self.faces.push((file.clone(), Box::from(alias)));
    Ok(faces)
  }

  pub(crate) fn register_all(&self, document: &mut Document) {
    for (at, (blob, alias)) in self.faces.iter().enumerate() {
      add_face(document, blob, alias, at == 0);
    }
  }

  pub(crate) fn take_fallback_requests(
    &mut self,
    document: &mut Document,
  ) -> Vec<(u32, FallbackFontRequest)> {
    let requests = document.take_fallback_font_requests();
    requests
      .into_iter()
      .map(|request| {
        let key = self.next_fallback;
        self.next_fallback += 1;
        self.fallbacks.push(FallbackAsk {
          key,
          request: request.clone(),
          fonts: Vec::new(),
        });
        (key, request)
      })
      .collect()
  }

  pub(crate) fn add_fallback_font(&mut self, key: u32, alias: &str, file: &FontBlob) {
    if let Some(ask) = self.fallbacks.iter_mut().find(|ask| ask.key == key) {
      ask.fonts.push((file.clone(), Box::from(alias)));
    }
  }

  pub(crate) fn answer_fallback(&mut self, document: &mut Document, key: u32) -> Vec<String> {
    let Some(at) = self.fallbacks.iter().position(|ask| ask.key == key) else {
      return Vec::new();
    };
    let ask = self.fallbacks.swap_remove(at);
    let mut fonts = Vec::with_capacity(ask.fonts.len());
    for (blob, alias) in ask.fonts {
      self.note_weight(&blob);
      self.answered.push(AnsweredFace {
        blob: blob.id(),
        alias,
        family: None,
      });
      fonts.push(blob);
    }
    let missing = document.missing_fallback_scripts(&ask.request);
    if document.answer_fallback_fonts(&ask.request, fonts) == 0 {
      missing
    } else {
      Vec::new()
    }
  }

  fn note_weight(&mut self, blob: &FontBlob) {
    if blob.static_weight().is_some_and(|own| own < BROWSER_BOLD) {
      self.regular.insert(blob.id());
    }
  }

  fn alias_of(&self, blob: u64) -> Option<&str> {
    self
      .faces
      .iter()
      .find(|(known, _)| known.id() == blob)
      .map(|(_, alias)| &**alias)
      .or_else(|| {
        self
          .answered
          .iter()
          .find(|face| face.blob == blob)
          .map(|face| &*face.alias)
      })
      .or_else(|| (blob == MISSING_FONT.id()).then_some(MISSING_ALIAS))
  }

  pub(crate) fn collect_loads(&mut self, document: &mut Document) -> bool {
    let mut failed = false;
    for request in document.take_font_face_requests() {
      let urls: Vec<String> = request
        .sources
        .into_iter()
        .filter_map(|source| match source {
          FontFaceSource::Url(url) => Some(url),
          FontFaceSource::Local(_) => None,
        })
        .collect();
      if urls.is_empty() {
        document.font_face_failed(request.id);
        failed = true;
        continue;
      }
      let key = u32::try_from(self.asked.len()).expect("fewer than u32::MAX faces");
      self
        .asked
        .push((request.id, request.family.into_boxed_str()));
      self.loads.push(FontLoad { key, urls });
    }
    failed
  }

  pub(crate) fn take_loads(&mut self) -> Vec<FontLoad> {
    std::mem::take(&mut self.loads)
  }

  pub(crate) fn answer_load(
    &mut self,
    document: &mut Document,
    key: u32,
    face: Option<(&str, &FontBlob)>,
  ) -> bool {
    let Some((id, family)) = self.asked.get(key as usize) else {
      return false;
    };
    let Some((alias, file)) = face else {
      document.font_face_failed(*id);
      return true;
    };
    if document.register_font_face(*id, file.clone()) == 0 {
      return false;
    }
    self.answered.push(AnsweredFace {
      blob: file.id(),
      alias: Box::from(alias),
      family: Some(family.clone()),
    });
    self.note_weight(file);
    true
  }

  pub(crate) fn families_of(&self, style: &ComputedValues) -> String {
    let aliases = || self.faces.iter().map(|(_, alias)| quoted(alias));
    let mut names: Vec<String> = Vec::new();
    for family in style.get_font().font_family.families.iter() {
      match family {
        SingleFontFamily::Generic(_) => names.extend(aliases().next()),
        SingleFontFamily::FamilyName(name) => names.extend(
          self
            .answered
            .iter()
            .filter(|face| {
              face
                .family
                .as_ref()
                .is_some_and(|family| family.eq_ignore_ascii_case(&name.name))
            })
            .map(|face| quoted(&face.alias)),
        ),
      }
      names.push(family.to_css_string());
    }
    let fallbacks = self
      .answered
      .iter()
      .filter(|face| face.family.is_none())
      .map(|face| quoted(&face.alias));
    for alias in aliases().chain(fallbacks) {
      if !names.contains(&alias) {
        names.push(alias);
      }
    }
    names.join(", ")
  }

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

  pub(crate) fn write(
    &mut self,
    document: &mut LynxDocument,
    host: NodeId,
    is_parent: bool,
    writer: &mut OpWriter,
    ids: &mut WireIds,
  ) -> bool {
    if !self.hosts.contains_key(&host) {
      document.set_text_layout_reporting(host, true);
    }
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
        && let Some(style) = self.loose_style(document, &lines)
      {
        for run in lines.runs() {
          sources.extend([run.node, run.color_node]);
          self
            .decorating
            .extend(document.decorating_elements(run.node));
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
          self
            .decorating
            .extend(document.decorating_elements(run.node));
          let gradient = text.gradient_box(&run);
          let mut style = strict
            .entry(style_key(&run))
            .or_insert_with(|| {
              let gradient = gradient.is_some();
              style_text(&self.style_of(document, &run, within, gradient))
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
            run.font.ascent() + run.font.descent(),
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

  fn loose_style(&self, document: &LynxDocument, lines: &LooseLines<'_>) -> Option<RunStyle> {
    let mut runs = lines.runs();
    let first = runs.next()?;
    let mut style = self.style_of(document, first, None, false);
    let mut same = style_key(first);
    for run in runs {
      let key = style_key(run);
      if key != same {
        if self.style_of(document, run, None, false) != style {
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

  fn style_of(
    &self,
    document: &Document,
    run: &LaidOutRun<'_>,
    within: Option<NodeId>,
    gradient: bool,
  ) -> RunStyle {
    let value = |node: NodeId, property: &str| {
      document
        .computed_style_text(node, property, true)
        .unwrap_or_default()
    };
    let size = run.font.size();
    let alias = self.alias_of(run.font.blob_id()).unwrap_or("sans-serif");
    let color = if gradient {
      Cow::Borrowed("transparent")
    } else {
      value(run.color_node, "color").into()
    };
    let synthesis = run.font.synthesis();
    let mut weight = value(run.node, "font-weight");
    let thin = weight
      .parse::<f32>()
      .is_ok_and(|weight| weight < BROWSER_BOLD);
    let embolden = if thin {
      synthesis.embolden
    } else {
      self.regular.contains(&run.font.blob_id())
    };
    if thin && embolden {
      weight = BROWSER_BOLD.to_string();
    }
    let slant = synthesis.skew.map_or(Cow::Borrowed("normal"), |angle| {
      format!("oblique {angle}deg").into()
    });
    let synthesized = match (embolden, synthesis.skew.is_some()) {
      (false, false) => "none",
      (true, false) => "weight",
      (false, true) => "style",
      (true, true) => "weight style",
    };
    let mut style: RunStyle = vec![
      ("font-family", quoted(alias).into()),
      ("font-size", format!("{size}px").into()),
      ("font-weight", weight.into()),
      ("font-stretch", value(run.node, "font-stretch").into()),
      ("font-style", slant),
      ("font-synthesis", synthesized.into()),
      ("color", color),
    ];
    for (property, defaults) in OPTIONAL {
      let node = if property == "pointer-events" {
        let Some(inline) = within else { continue };
        inline
      } else {
        run.node
      };
      let text = value(node, property);
      if text.is_empty() || defaults.contains(&text.as_str()) {
        continue;
      }
      style.push((property, text.into()));
    }
    let mut decorating: Vec<(NodeId, AbsoluteColor)> = document
      .decorating_elements(run.node)
      .filter_map(|node| Some((node, decoration_color(document, node)?)))
      .collect();
    if decorating.iter().any(|(_, color)| color.alpha > 0.0) {
      decorating.retain(|(_, color)| color.alpha > 0.0);
    }
    if let Some(&(innermost, color)) = decorating.first() {
      let mut lines = String::new();
      for &(node, _) in &decorating {
        for line in value(node, "text-decoration-line").split(' ') {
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
      for property in DECORATION {
        style.push((property, value(innermost, property).into()));
      }
    }
    style
  }
}

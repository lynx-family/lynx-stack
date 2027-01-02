// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The engine of a view: one `web_core_engine` document and the UI ops by which
//! the applier draws it in plain elements.
//!
//! The document has the DOM, the stylo cascade, and box and text layout, and
//! draws nothing. The components, their shadow trees and their UA sheet are
//! `web_core_engine::lynx`'s. Their events wait in `Components` until the
//! binding dispatches them.
//!
//! `BUILT_CELL_UA_RULES` adds to that UA sheet. A lazy list's built cell stands
//! at its estimate until its first layout. At 0 tall, as the sheet has it, the
//! cells after it would come into reach and the list would build to its end.
//!
//! Every change the engine forwards is read from a report the document
//! keeps once it is turned on, before the first layout: the operations log
//! (`observe`), the box and style changes, and per text host the text layout
//! reports. `flush` lays the document out and turns them into one UI-op
//! flush, or returns `None` with nothing to send. The first flush with the
//! page root's box has the first-screen bit.
//!
//! The page runs every scroll (`scroll.rs`); a flush follows each report of it.
//! What moved is reported to the components, which queue `scroll` and
//! `scrollend`, before the layout and after it: a layout can move a container
//! too, or leave it where it has to settle, and then the document is laid out
//! and reported once more. A motion that goes on asks for no frame here.
//!
//! The browser has the fonts, and the engine measures text through it
//! (`fonts.rs`).
//!
//! What the browser owns, it reports. `adopt_selection` stores what the user
//! selected in a text, in offsets of the text's source, and queues the texts'
//! `selectionchange`.
//!
//! A viewport with `auto_height` belongs to a `LynxViewElement` whose height is
//! `auto`: the page is laid out with an indefinite height, which the host
//! takes from the page root's `SetLayout`, and the viewport's `height`, the
//! browser viewport's, is only what `vh` resolves against. A percentage height
//! behaves as `auto` there, which an extra UA rule could not have reached.
//!
//! A `frame` is a nested `LynxViewElement` with an engine of its own, so its
//! content is not in this document; the nested page's height reaches the
//! cascade as the frame's intrinsic height (`set_frame_height`).
//!
//! The names the components listen for are the view's to listen for on the
//! main thread, whether or not a card listens: they go out as `EnableEvent`
//! of the view itself (`ops::NONE`). `:active` and `:hover`: `pointer_state.rs`.
//! Pictures, web views, sounds: `picture.rs`, `player.rs`; animations: `animation.rs`;
//! what an inspector asks: `inspect.rs`.
//!
//! A bundle is decoded by `crate::bundle`: its configuration selects the UA
//! sheet, its style sheet is mounted, and its scripts, custom sections and named
//! style sheets are handed back untouched. The sheet is mounted without rules for
//! a bundle that has none, and its handle is kept, so that `replace_entry_sheet`
//! puts other rules at its place while the card is shown.

mod animation;
mod attributes;
mod bundle;
mod fonts;
mod ids;
mod inspect;
mod kind;
mod picture;
mod platform;
mod player;
mod pointer_state;
mod scroll;
mod style;
mod text;
mod text_field;

#[cfg(test)]
mod tests;

use core::ops::Range;
use std::rc::Rc;
use std::sync::LazyLock;

use rustc_hash::{FxHashMap, FxHashSet};
use url::Url;
use web_core_engine::link::editing::Command;
use web_core_engine::link::event::ListenerKinds;
use web_core_engine::link::observe::{Operation, Operations};
use web_core_engine::link::{
  CONTENT_VISIBILITY_AUTO_STATE_CHANGE, ImageEvent, MountedSheet, NodeId, StyleChange,
  UserAgentStylesheet,
};
use web_core_engine::lynx::page::element::{PLACEHOLDER_ATTRIBUTE, is_placeholder};
use web_core_engine::lynx::page::style::{
  add_preparsed_style_sheet, replace_preparsed_style_sheet,
};
use web_core_engine::lynx::page::value::HostArgument;
use web_core_engine::lynx::page::{PageConfig, PreparsedStyleSheet};
use web_core_engine::lynx::{
  Components, LAYOUT_CHANGE_EVENT, LayoutChangeObserver, LynxDocument, SheetConfig,
  TEXT_LAYOUT_EVENT, control_of_field, set_hosted_frame_height,
};

use self::animation::ExportedAnimations;
pub(crate) use self::animation::ProgressTimelines;
use self::attributes::INERT;
pub(crate) use self::bundle::{BundleError, LoadedBundle};
pub(crate) use self::fonts::FontHost;
use self::fonts::Fonts;
pub(crate) use self::fonts::source_text;
#[cfg(target_arch = "wasm32")]
pub(crate) use self::fonts::{font_shorthand, stretch_keyword};
use self::ids::WireIds;
use self::inspect::InspectorSheets;
pub(crate) use self::inspect::node_type;
use self::kind::kind_of;
use self::picture::Pictures;
use self::platform::{Changes, Output, PlatformTree, Reconciled, has_node, is_left_out};
use self::player::Players;
use self::pointer_state::PointerStates;
use self::scroll::SentScrolls;
use self::style::{SentStyles, StyleReading};
pub(crate) use self::text::RunOffset;
use self::text::TextState;
pub(crate) use self::text_field::FieldEdit;
use self::text_field::{TextFields, is_control};
use crate::bundle::web::{self, BundleSections};
use crate::ops::{FINISH_FIRST_SCREEN, FieldBasis, Kind, NONE, OpWriter};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Viewport {
  pub(crate) width: f32,
  pub(crate) height: f32,
  pub(crate) snap_ratio: f32,
  pub(crate) auto_height: bool,
}

const BUILT_CELL_UA_RULES: &str = r#"
list[l-lazy-cells] > list-item:not([l-list-placeholder]),
list[l-lazy-cells] > wrapper > list-item:not([l-list-placeholder]) {
  contain-intrinsic-size: none auto attr(estimated-main-axis-size-px px, 0px);
}
list[l-lazy-cells][scroll-orientation="horizontal"] > list-item:not([l-list-placeholder]),
list[l-lazy-cells][scroll-orientation="horizontal"] > wrapper > list-item:not([l-list-placeholder]) {
  contain-intrinsic-size: auto attr(estimated-main-axis-size-px px, 0px) none;
}
"#;

static BUILT_CELL_SHEET: LazyLock<UserAgentStylesheet> =
  LazyLock::new(|| UserAgentStylesheet::parse(BUILT_CELL_UA_RULES));

const BLINK_LAYOUT_UNITS_PER_PX: f32 = 64.0;

const LIST_TARGET_PASSES: usize = 4;

fn new_document(
  components: &Components,
  viewport: Viewport,
  config: PageConfig,
  fonts: &Fonts,
) -> LynxDocument {
  let mut extra: smallvec::SmallVec<[&UserAgentStylesheet; 3]> =
    smallvec::smallvec![&*BUILT_CELL_SHEET, &*player::SHEET];
  if let Some(host_sheet) = fonts.host_family_sheet() {
    extra.push(host_sheet);
  }
  let mut document = components.new_document_with_sheets(
    web_core_engine::link::Viewport::new(viewport.width, viewport.height)
      .with_device_pixel_ratio(viewport.snap_ratio),
    config,
    &extra,
  );
  document.set_indefinite_viewport_height(viewport.auto_height);
  document.set_layout_grid(Some(BLINK_LAYOUT_UNITS_PER_PX));
  document.set_circular_items_drawn_once();
  document.set_text_measurer(fonts.host.measurer());
  document.observe(attributes::UNREAD);
  document.start_layout_box_reporting();
  document.start_style_change_reporting();
  document.start_animation_event_reporting();
  document.start_animation_change_reporting();
  document
}

pub(crate) struct Engine {
  document: LynxDocument,
  components: Components,
  layout_change: LayoutChangeObserver,
  observed: FxHashSet<&'static str>,
  pointer_states: PointerStates,
  viewport: Viewport,
  config: PageConfig,
  entry_sheet: Option<MountedSheet>,
  inspector_sheets: InspectorSheets,
  base_url: Option<Url>,
  writer: OpWriter,
  ids: WireIds,
  tree: PlatformTree,
  listened: FxHashMap<NodeId, Vec<Box<str>>>,
  styles: SentStyles,
  fonts: Fonts,
  text: TextState,
  fields: TextFields,
  scrolls: SentScrolls,
  animations: ExportedAnimations,
  pictures: Pictures,
  players: Players,
  inert: Vec<NodeId>,
  first_screen: bool,
  relevance_owed: bool,
}

impl core::fmt::Debug for Engine {
  fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
    f.debug_struct("Engine")
      .field("viewport", &self.viewport)
      .field("platform_nodes", &self.tree.len())
      .finish_non_exhaustive()
  }
}

#[derive(Debug)]
struct WarmupFontHost;

impl FontHost for WarmupFontHost {
  fn measurer(&self) -> Box<dyn web_core_engine::link::TextMeasurer> {
    #[derive(Debug)]
    struct FixedMeasurer;
    impl web_core_engine::link::TextMeasurer for FixedMeasurer {
      fn advances(
        &self,
        _: &web_core_engine::link::FontDescription,
        strings: &[&str],
        out: &mut [f32],
      ) {
        for (string, advance) in strings.iter().zip(out) {
          #[expect(clippy::cast_precision_loss, reason = "short warmup probe text")]
          {
            *advance = string.len() as f32 * 8.0;
          }
        }
      }
      fn metrics(
        &self,
        _: &web_core_engine::link::FontDescription,
      ) -> web_core_engine::link::FontMetrics {
        web_core_engine::link::FontMetrics {
          ascent: 12.0,
          descent: 4.0,
          x_height: 6.0,
        }
      }
    }
    Box::new(FixedMeasurer)
  }

  fn declare(&self, _: &web_core_engine::link::DeclaredFontFace) {}

  fn remove(&self, _: web_core_engine::link::FontFaceId) {}
}

static WARMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

impl Engine {
  pub(crate) fn warmup() {
    use std::sync::atomic::Ordering;
    if WARMED.swap(true, Ordering::Relaxed) {
      return;
    }
    web_core_engine::lynx::warmup_ua_sheets();
    let _ = &*BUILT_CELL_SHEET;
    let _ = &*player::SHEET;
    style::warmup();
    text::warmup();
    let mut engine = Self::with_host_font(
      Viewport {
        width: 393.0,
        height: 727.0,
        snap_ratio: 2.0,
        auto_height: false,
      },
      PageConfig::default(),
      Rc::new(WarmupFontHost),
      None,
    );
    let root = engine.document().document_element().id();
    let view = engine.document_mut().create_element("view");
    let txt = engine.document_mut().create_element("text");
    let raw = engine.document_mut().create_element("raw-text");
    engine.document_mut().set_attribute(raw, "text", "x");
    engine.document_mut().append_child(txt, raw);
    engine.document_mut().append_child(view, txt);
    engine.document_mut().append_child(root, view);
    let _ = engine.flush();
  }

  #[cfg(test)]
  #[must_use]
  pub(crate) fn new(viewport: Viewport, config: PageConfig, fonts: Rc<dyn FontHost>) -> Self {
    Self::with_host_font(viewport, config, fonts, None)
  }

  #[must_use]
  pub(crate) fn with_host_font(
    viewport: Viewport,
    config: PageConfig,
    fonts: Rc<dyn FontHost>,
    host_font_family: Option<&str>,
  ) -> Self {
    WARMED.store(true, std::sync::atomic::Ordering::Relaxed);
    let components = Components::default();
    let fonts = Fonts::with_host_family(fonts, host_font_family);
    Self {
      document: new_document(&components, viewport, config, &fonts),
      components,
      layout_change: LayoutChangeObserver::default(),
      observed: FxHashSet::default(),
      pointer_states: PointerStates::default(),
      viewport,
      config,
      writer: OpWriter::new(),
      ids: WireIds::default(),
      tree: PlatformTree::default(),
      listened: FxHashMap::default(),
      styles: SentStyles::default(),
      entry_sheet: None,
      inspector_sheets: InspectorSheets::default(),
      base_url: None,
      fonts,
      text: TextState::default(),
      fields: TextFields::default(),
      scrolls: SentScrolls::default(),
      animations: ExportedAnimations::default(),
      pictures: Pictures::default(),
      players: Players::default(),
      inert: Vec::new(),
      first_screen: false,
      relevance_owed: false,
    }
  }

  #[must_use]
  pub(crate) fn document(&self) -> &LynxDocument {
    &self.document
  }

  pub(crate) fn document_mut(&mut self) -> &mut LynxDocument {
    &mut self.document
  }

  #[must_use]
  pub(crate) fn components(&self) -> &Components {
    &self.components
  }

  pub(crate) fn components_and_document(&mut self) -> (&mut Components, &mut LynxDocument) {
    (&mut self.components, &mut self.document)
  }

  pub(crate) fn open_listener(&mut self, node: NodeId, name: &str, kinds: ListenerKinds) {
    self.follow_listener(node, name, |document| {
      document.add_listener(node, name, kinds);
    });
  }

  pub(crate) fn close_listener(&mut self, node: NodeId, name: &str) {
    self.follow_listener(node, name, |document| {
      document.remove_listener(node, name);
    });
  }

  fn follow_listener(&mut self, node: NodeId, name: &str, change: impl FnOnce(&mut LynxDocument)) {
    let before = name == LAYOUT_CHANGE_EVENT && self.document.has_listener(node, name);
    change(&mut self.document);
    if name == LAYOUT_CHANGE_EVENT {
      self
        .layout_change
        .registration_follows(&mut self.document, node, before);
    }
  }

  pub(crate) fn take_resized(&mut self) -> Vec<(NodeId, NodeId)> {
    self.document.notify_resize_observers();
    self.layout_change.take_resized(&self.document)
  }

  pub(crate) fn changed_box(
    &mut self,
    target: NodeId,
    host: NodeId,
  ) -> Option<[(&'static str, HostArgument<'static>); 4]> {
    self
      .layout_change
      .changed_box(&mut self.document, target, host)
  }

  pub(crate) fn set_viewport(&mut self, viewport: Viewport) {
    if viewport == self.viewport {
      return;
    }
    self.viewport = viewport;
    self.document.set_viewport(viewport.width, viewport.height);
    self
      .document
      .set_device_size(viewport.width, viewport.height);
    self.document.set_device_pixel_ratio(viewport.snap_ratio);
    self
      .document
      .set_indefinite_viewport_height(viewport.auto_height);
  }

  pub(crate) fn set_base_url(&mut self, base: Url) {
    self.document.set_base_url(base.clone());
    self.base_url = Some(base);
  }

  pub(crate) fn load_bundle(
    &mut self,
    sections: &BundleSections,
  ) -> Result<LoadedBundle, BundleError> {
    if self.writer.sequence() != 0 || !self.document.document_element().child_ids().is_empty() {
      return Err(BundleError::DocumentInUse);
    }
    let decoded = web::decode_styles(
      sections.style_info.as_deref(),
      sections.custom_sections_style_info.as_deref(),
    )
    .map_err(BundleError::Decode)?;
    let config = sections.config;
    if SheetConfig::of(config) != SheetConfig::of(self.config) {
      self.components = Components::default();
      self.layout_change = LayoutChangeObserver::default();
      self.document = new_document(&self.components, self.viewport, config, &self.fonts);
      if let Some(base) = &self.base_url {
        self.document.set_base_url(base.clone());
      }
    }
    self.config = config;
    let sheet = decoded.style_sheet.as_ref();
    self.entry_sheet = Some(add_preparsed_style_sheet(
      &mut self.document,
      sheet.unwrap_or(&PreparsedStyleSheet::default()),
    ));
    Ok(LoadedBundle {
      named_style_sheets: decoded.named_style_sheets,
    })
  }

  pub(crate) fn replace_entry_sheet(&mut self, style_info: &[u8]) -> Result<(), BundleError> {
    let sheet = web::read_style_info(style_info).map_err(BundleError::Decode)?;
    let mounted = self.entry_sheet.take().ok_or(BundleError::NotLoaded)?;
    self.entry_sheet = Some(replace_preparsed_style_sheet(
      &mut self.document,
      mounted,
      &sheet,
    ));
    Ok(())
  }

  pub(crate) fn mount_style_sheet(&mut self, sheet: &PreparsedStyleSheet) {
    add_preparsed_style_sheet(&mut self.document, sheet);
  }

  #[must_use]
  pub(crate) fn wire_id(&self, node: NodeId) -> Option<u32> {
    self.ids.get(node)
  }

  pub(crate) fn number(&mut self, node: NodeId) -> u32 {
    self.ids.assign(node)
  }

  #[must_use]
  pub(crate) fn node_of(&self, wire: u32) -> Option<NodeId> {
    self.ids.node(wire)
  }

  #[must_use]
  pub(crate) fn element_kind(&self, node: NodeId) -> Kind {
    kind_of(&self.document, node)
  }

  #[cfg(test)]
  #[must_use]
  pub(crate) fn platform_node_count(&self) -> usize {
    self.tree.len()
  }

  pub(crate) fn edit_field(&mut self, wire: u32, edit: &FieldEdit) {
    if let Some(control) = self.ids.node(wire) {
      self.fields.edit(&mut self.document, control, edit);
    }
  }

  pub(crate) fn select_in_field(&mut self, wire: u32, basis: FieldBasis, selection: Range<u32>) {
    if let Some(control) = self.ids.node(wire) {
      self
        .fields
        .select(&mut self.document, control, basis, selection);
    }
  }

  pub(crate) fn focus_field(&mut self, wire: u32, focused: bool) {
    if let Some(control) = self.ids.node(wire) {
      self.fields.focus(&mut self.document, control, focused);
    }
  }

  pub(crate) fn flush(&mut self) -> Option<Vec<u8>> {
    self.document.dispatch_focus_events();
    self.report_scrolls();
    self.lay_out();
    for _ in 0..LIST_TARGET_PASSES {
      if !self.components.follow_list_targets(&mut self.document) {
        break;
      }
      self.lay_out();
    }
    if self.report_scrolls() || self.document.owes_scroll_settle() {
      self.lay_out();
      self.report_scrolls();
    }
    self.document.update_resize_observations();
    self.generate()
  }

  fn lay_out(&mut self) {
    if self.fonts.follow_faces(&mut self.document) {
      self.fields.fonts_changed();
    }
    self.relevance_owed = self.document.layout_with_relevance();
  }

  pub(crate) fn fonts_changed(&mut self, families: &[&str]) {
    self.document.fonts_changed(families);
    self.fields.fonts_changed();
  }

  pub(crate) fn set_host_font_family(&mut self, css: &str) {
    self.fonts.set_host_family(&mut self.document, css);
  }

  pub(crate) fn adopt_selection(&mut self, selected: Option<(u32, [RunOffset; 2])>) {
    let range = selected.and_then(|(wire, [anchor, focus])| {
      let host = self.ids.node(wire)?;
      let anchor = self.text.source_unit(&self.document, host, anchor)?;
      let focus = self.text.source_unit(&self.document, host, focus)?;
      self.document.begin_selection(host).then_some(anchor..focus)
    });
    match range {
      Some(range) => {
        self
          .document
          .apply_editing(&Command::SetSelection { range });
      }
      None => {
        self.document.clear_selection();
      }
    }
    if self.document.take_selectionchange() {
      self.components.report_selection_changes(&self.document);
    }
  }

  pub(crate) fn set_frame_height(&mut self, wire: u32, height: f32) {
    if let Some(frame) = self.ids.node(wire) {
      set_hosted_frame_height(&mut self.document, frame, height);
    }
  }

  pub(crate) fn apply_picture_event(&mut self, event: ImageEvent) {
    self
      .pictures
      .apply(&mut self.document, &self.components, event);
  }

  pub(crate) fn tick(&mut self, now_ms: f64) -> Option<Vec<u8>> {
    web_core_engine::link::clock::sync_clock(now_ms);
    let _ = self.document.advance_animations(now_ms / 1000.0);
    self.flush()
  }

  pub(crate) fn sync_clock(&mut self, now_ms: f64) {
    web_core_engine::link::clock::sync_clock(now_ms);
    self.document.sync_animation_clock(now_ms / 1000.0);
  }

  #[must_use]
  pub(crate) fn wants_frame(&self) -> bool {
    self.relevance_owed
      || self.document.owes_scroll_settle()
      || self.document.animation_wake().every_frame
  }

  #[must_use]
  pub(crate) fn next_tick(&self) -> Option<f64> {
    Some(self.document.animation_wake().at? * 1000.0)
  }

  #[cfg(test)]
  #[must_use]
  pub(crate) fn kept_style_bytes(&self) -> usize {
    self.styles.kept_bytes()
  }

  #[cfg(test)]
  pub(crate) fn write_texts_again(&mut self) -> Vec<u8> {
    for host in self.text.forget_sent() {
      if self.tree.shows(host) {
        self.write_text(host);
      }
    }
    self.writer.finish(0)
  }

  fn generate(&mut self) -> Option<Vec<u8>> {
    let operations = self.document.take_operations();
    let boxes = self.document.take_layout_box_changes();
    let mut styles = self.document.take_style_changes();
    let reflowed = self.document.take_text_layout_reports();
    self
      .pictures
      .write_requests(&mut self.document, &self.components, &mut self.writer);
    let collected = collect(
      &self.document,
      &self.tree,
      operations.as_ref(),
      &boxes,
      &styles,
    );
    drop(boxes);
    self.text.drop_stale_inlines(
      &self.document,
      &collected.changes.check,
      &mut self.writer,
      &self.ids,
    );

    let mut output = Output {
      writer: &mut self.writer,
      ids: &mut self.ids,
    };
    let reconciled = self
      .tree
      .reconcile(&self.document, collected.changes, &mut output);
    let mut created: FxHashSet<NodeId> = reconciled.created.iter().copied().collect();
    if let Some(operations) = &operations {
      self
        .players
        .sync(&self.document, operations, &mut created, &mut output);
      self.forward_attributes(operations, &created);
    }
    let restyled = styles.iter().map(|(node, _)| *node);
    let released = self.release_sticky(&reconciled, restyled);
    let mut output = Output {
      writer: &mut self.writer,
      ids: &mut self.ids,
    };
    for node in &reconciled.destroyed {
      self.pictures.forget(*node);
    }
    self.pictures.write_shown(
      &self.document,
      &self.tree,
      &created,
      operations.as_ref(),
      &mut output,
    );
    drop(created);
    let scrollers = self.tree.scrollers_above(
      &self.document,
      reconciled
        .created
        .iter()
        .chain(&reconciled.reread)
        .chain(&collected.moved)
        .copied(),
    );
    let controls: Vec<NodeId> = collected
      .moved
      .iter()
      .filter_map(|node| control_of_field(&self.document, *node))
      .collect();
    let placed = self.tree.update_layouts(
      &self.document,
      reconciled
        .created
        .iter()
        .chain(&reconciled.revealed)
        .copied()
        .chain(controls)
        .chain(collected.moved)
        .chain(scrollers.iter().copied())
        .chain(released),
      styles.iter().map(|(node, _)| *node),
      &mut output,
    );
    self.update_animations(&reconciled);
    self.sync_styles(&reconciled, &styles);
    styles.retain(|(_, change)| *change != StyleChange::Declarations);
    self.sync_text(&reconciled, &styles, &reflowed);
    self.sync_fields(&reconciled, &styles, operations.as_ref());
    self.forward_listeners(collected.listeners, &collected.freed);
    self.forward_observed_names();
    self.forward_pointer_states();
    self.forward_inert(&reconciled.created);
    self.sync_scrolls(&scrollers, &placed);
    self.write_animations();
    self.release_numbers(reconciled.destroyed.iter().chain(&collected.freed));
    self
      .pictures
      .write_forgotten(&self.document, &mut self.writer);
    self.finish_flush()
  }

  fn finish_flush(&mut self) -> Option<Vec<u8>> {
    if self.writer.is_empty() {
      return None;
    }
    let mut flags = 0;
    if !self.first_screen && self.tree.root().is_some() {
      self.first_screen = true;
      flags |= FINISH_FIRST_SCREEN;
    }
    Some(self.writer.finish(flags))
  }

  fn release_numbers<'a>(&mut self, gone: impl Iterator<Item = &'a NodeId>) {
    for node in gone {
      if self.document.get(*node).is_none() && !self.tree.contains(*node) {
        self.ids.release(*node);
        self.text.forget_decorating(*node);
      }
    }
  }

  fn sync_styles(&mut self, reconciled: &Reconciled, styles: &[(NodeId, StyleChange)]) {
    for node in &reconciled.destroyed {
      self.styles.forget(*node);
    }
    let mut changed: Vec<(u32, NodeId)> = reconciled
      .created
      .iter()
      .chain(&reconciled.revealed)
      .copied()
      .chain(styles.iter().map(|(node, _)| *node))
      .chain(self.animations.changed().iter().copied())
      .filter_map(|node| Some((self.ids.get(node)?, node)))
      .filter(|(_, node)| self.tree.shows(*node))
      .collect();
    changed.sort_unstable_by_key(|(wire, _)| *wire);
    changed.dedup();
    if changed.is_empty() {
      return;
    }
    let mut reading = StyleReading::new(&self.document);
    for (wire, node) in changed {
      let held = self.animations.held_styles(node);
      self
        .styles
        .sync(&mut reading, node, wire, held, &mut self.writer);
    }
  }

  fn sync_text(
    &mut self,
    reconciled: &Reconciled,
    styles: &[(NodeId, StyleChange)],
    reflowed: &[NodeId],
  ) {
    for node in &reconciled.destroyed {
      self
        .text
        .forget(&mut self.document, *node, &mut self.writer, &self.ids);
    }
    let document = &self.document;
    let redecorated = self
      .text
      .redecorated(document, styles.iter().map(|(node, _)| *node));
    let shown = reconciled.created.iter().chain(&reconciled.revealed);
    let shown_hosts = shown
      .copied()
      .filter(|node| kind_of(document, *node) == Kind::Text);
    let restyled = styles
      .iter()
      .flat_map(|(node, _)| self.text.hosts_of(*node).iter().copied());
    let mut hosts: Vec<(u32, NodeId)> = shown_hosts
      .chain(reflowed.iter().copied())
      .chain(restyled)
      .chain(redecorated)
      .filter(|node| self.tree.shows(*node))
      .filter_map(|node| Some((self.ids.get(node)?, node)))
      .collect();
    hosts.sort_unstable_by_key(|(wire, _)| *wire);
    hosts.dedup();
    if hosts.is_empty() {
      return;
    }
    for &(_, host) in &hosts {
      self.text.ensure_reporting(&mut self.document, host);
    }
    let mut reader = TextState::new_reader(&self.document);
    for (_, host) in hosts {
      let is_parent = !self.tree.children_of(host).is_empty();
      let written = self.text.write_with_reader(
        &self.document,
        &mut reader,
        host,
        is_parent,
        &mut self.writer,
        &mut self.ids,
      );
      if (written || !reconciled.revealed.contains(&host))
        && self.document.has_listener(host, TEXT_LAYOUT_EVENT)
        && (reflowed.contains(&host) || reconciled.created.contains(&host))
      {
        self.components.queue_text_layout(&self.document, host);
      }
    }
  }

  #[cfg(test)]
  fn write_text(&mut self, host: NodeId) -> bool {
    self.text.write(
      &mut self.document,
      host,
      !self.tree.children_of(host).is_empty(),
      &mut self.writer,
      &mut self.ids,
    )
  }

  fn sync_fields(
    &mut self,
    reconciled: &Reconciled,
    styles: &[(NodeId, StyleChange)],
    operations: Option<&Operations>,
  ) {
    for node in &reconciled.destroyed {
      self.fields.forget(*node);
    }
    let document = &self.document;
    let shown = reconciled.created.iter().chain(&reconciled.revealed);
    let shown = shown.copied().filter(|node| is_control(document, *node));
    let refaced = self.fields.take_refaced();
    let restyled = styles
      .iter()
      .filter_map(|(node, _)| self.fields.control_drawing(*node));
    let numbered = |controls: Vec<NodeId>| {
      let mut numbered: Vec<(u32, NodeId)> = controls
        .into_iter()
        .filter(|node| self.tree.shows(*node))
        .filter_map(|node| Some((self.ids.get(node)?, node)))
        .collect();
      numbered.sort_unstable_by_key(|(wire, _)| *wire);
      numbered.dedup();
      numbered
    };
    let shown: Vec<NodeId> = shown.collect();
    let redrawn = shown.iter().copied().chain(restyled).chain(refaced);
    let redrawn = numbered(redrawn.collect());
    let mut stated = self.fields.touched(document, operations);
    stated.extend(shown);
    for (wire, control) in redrawn {
      self
        .fields
        .write_style(document, control, wire, &mut self.writer);
    }
    for (wire, control) in numbered(stated) {
      self
        .fields
        .write_state(document, control, wire, &mut self.writer);
    }
    self.fields.write_focus(
      document,
      |control| self.ids.get(control),
      &self.tree,
      &mut self.writer,
    );
  }

  fn forward_attributes(&mut self, operations: &Operations, created: &FxHashSet<NodeId>) {
    for operation in operations.iter() {
      let (node, name, value) = match operation {
        Operation::SetAttribute { node, name, value } => (node, name, Some(value)),
        Operation::RemoveAttribute { node, name } => (node, name, None),
        _ => continue,
      };
      let sent =
        self.tree.contains(node) || self.text.has_inline(node) || self.players.contains(node);
      if created.contains(&node) || !sent || self.document.get(node).is_none() {
        continue;
      }
      let wire = self.ids.get(node).expect("a sent node has a number");
      let kind = kind_of(&self.document, node);
      let node = (node, wire);
      attributes::write(&self.document, node, kind, name, value, &mut self.writer);
    }
  }

  fn forward_observed_names(&mut self) {
    for (name, observed) in self.document.take_observed_name_changes() {
      if observed {
        if self.observed.insert(name) {
          self.writer.enable_event(NONE, name);
        }
      } else if self.observed.remove(name) {
        self.writer.disable_event(NONE, name);
      }
    }
  }

  fn forward_inert(&mut self, created: &[NodeId]) {
    let entries: Vec<(NodeId, bool)> = self
      .document
      .top_layer()
      .filter(|entry| self.tree.contains(entry.element()))
      .map(|entry| (entry.element(), entry.blocks_document()))
      .collect();
    let blocking = entries.iter().rposition(|(_, blocks)| *blocks);
    let inert: Vec<NodeId> = blocking.map_or_else(Vec::new, |at| {
      self
        .tree
        .root()
        .into_iter()
        .chain(entries[..at].iter().map(|(id, _)| *id))
        .collect()
    });
    if inert == self.inert && created.is_empty() {
      return;
    }
    for node in &self.inert {
      if !inert.contains(node)
        && self.tree.contains(*node)
        && let Some(wire) = self.ids.get(*node)
      {
        self.writer.remove_attribute(wire, INERT);
      }
    }
    for node in &inert {
      if (!self.inert.contains(node) || created.contains(node))
        && let Some(wire) = self.ids.get(*node)
      {
        self.writer.set_attribute(wire, INERT, "");
      }
    }
    self.inert = inert;
  }

  fn forward_listeners(&mut self, listeners: Vec<(NodeId, Box<str>, bool)>, freed: &[NodeId]) {
    for (node, name, listening) in listeners {
      if *name == *CONTENT_VISIBILITY_AUTO_STATE_CHANGE {
        continue;
      }
      let names = self.listened.entry(node).or_default();
      let known = names.iter().position(|known| *known == name);
      match (listening, known) {
        (true, None) => {
          let wire = self.ids.assign(node);
          self.writer.enable_event(wire, &name);
          names.push(name);
        }
        (false, Some(at)) => {
          names.swap_remove(at);
          if let Some(wire) = self.ids.get(node) {
            self.writer.disable_event(wire, &name);
          }
        }
        _ => {}
      }
    }
    for &node in freed {
      if let Some(names) = self.listened.remove(&node)
        && let Some(wire) = self.ids.get(node)
      {
        for name in names {
          self.writer.disable_event(wire, &name);
        }
      }
    }
    self.listened.retain(|_, names| !names.is_empty());
  }
}

struct Collected {
  changes: Changes,
  moved: Vec<NodeId>,
  freed: Vec<NodeId>,
  listeners: Vec<(NodeId, Box<str>, bool)>,
}

fn collect(
  document: &LynxDocument,
  tree: &PlatformTree,
  operations: Option<&Operations>,
  boxes: &[NodeId],
  styles: &[(NodeId, StyleChange)],
) -> Collected {
  let mut changes = Changes::default();
  let mut freed = Vec::new();
  let mut listeners = Vec::new();
  let unbuilt = |node: NodeId| document.get(node).filter(|node| is_left_out(node));
  for operation in operations.into_iter().flat_map(Operations::iter) {
    match operation {
      Operation::Insert { child, .. } if !tree.contains(child) && unbuilt(child).is_some() => {}
      Operation::Insert { parent, child, .. } | Operation::Remove { parent, child } => {
        tree.holders_of(document, parent, &mut changes.parents);
        changes.check.push(child);
      }
      Operation::Destroy { node } => {
        changes.check.push(node);
        freed.push(node);
      }
      Operation::Listener {
        node,
        name,
        listening,
      } => listeners.push((node, Box::from(name), listening)),
      Operation::SetAttribute { node, name, .. } | Operation::RemoveAttribute { node, name }
        if name == PLACEHOLDER_ATTRIBUTE && tree.contains(node) == unbuilt(node).is_some() =>
      {
        changes.check.push(node);
      }
      _ => {}
    }
  }
  let restyled = styles
    .iter()
    .filter(|(_, change)| *change == StyleChange::Layout)
    .map(|(id, _)| *id);
  let mut rows_of = Vec::new();
  let mut last = None;
  for id in boxes.iter().copied().chain(restyled) {
    let Some(row) = unbuilt(id).filter(|_| !tree.contains(id)) else {
      changes.check.push(id);
      continue;
    };
    let above = row.flat_parent_id();
    if above != last {
      last = above;
      rows_of.extend(tree.nearest_above(document, above));
    }
  }
  changes.check.extend(
    styles
      .iter()
      .filter(|(_, change)| !matches!(change, StyleChange::Layout | StyleChange::Initial))
      .map(|(id, _)| *id)
      .filter(|id| document.get(*id).is_some_and(is_placeholder))
      .filter(|id| tree.contains(*id) != has_node(document, *id)),
  );
  let mut moved = changes.check.clone();
  moved.extend(rows_of);
  Collected {
    changes,
    moved,
    freed,
    listeners,
  }
}

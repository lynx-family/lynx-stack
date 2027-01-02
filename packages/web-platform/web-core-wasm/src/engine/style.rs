// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The computed values a platform node's browser element needs to
//! paint, stack and contain what the engine laid out, forwarded as inline
//! style.
//!
//! The rule: the engine's computed value of every `FORWARDED` property is
//! what the element has, stated by the engine and by nothing else. The sheet
//! `ts/engine-layout.ts` gives every element of a view one base value of each
//! property that inherits, under `*`, and the rest have their initial value in
//! a browser already, since the elements are plain. A node carries inline the
//! values that differ from the base: the property's initial value
//! (`Document::initial_style_text`) and a solid border style, which shows only
//! with a width. `user-select` is the exception: its `auto` is sent as nothing
//! too, and the sheet's base for it is `none`, but `text` on a text host and a
//! control. The common node costs no op.
//! `web-core-e2e/tests/web-core-wasm/applier.spec.ts` compares the base with the
//! browser for every kind of element.
//!
//! `FORWARDED` holds what a box paints and what the browser needs to place,
//! hit-test, stack and contain it as the engine does. Geometry is
//! `SetLayout`'s and text is `SetText`'s, so no layout or font property is
//! here. An entry names stylo's comparison function of the longhand
//! (`opacity_equals`), and `longhand!` derives the CSS name from that
//! identifier. A value is the resolved text `Document::computed_style_text`
//! gives, except `contain` (the effective containment, without the size
//! containment of contents that are skipped now, which the browser adds itself
//! and whose boxes have their sizes stated), `will-change` (with `transform`
//! while a transform animation runs), and `contain-bounce` and
//! `circular`, values of this engine alone, sent as `contain`. With those,
//! every cause of a fixed containing block reaches the element. A value that
//! cannot show is not sent: a border colour or style on a side of no width, an
//! outline value without an outline style. A border or outline colour that
//! shows always is, since its initial value depends on a colour the engine
//! does not forward.
//!
//! A flush reads through one `StyleReading`. Which properties are to be
//! stated is decided once per distinct computed style, as a 128-bit mask: a
//! value is compared with the initial one as stylo's typed value, by the
//! function its entry names, and only one that differs is serialized. A node
//! costs two lookups, its `will-change`, and the ops it writes. A
//! value under an animation the browser runs is held (`animation.rs`). What
//! was sent is kept per node, so a change sends only the properties whose
//! text differs and a plain node keeps nothing.

use std::rc::Rc;
use std::sync::LazyLock;

use rustc_hash::{FxHashMap, FxHashSet};
use web_core_engine::link::stylo::properties::ComputedValues;
use web_core_engine::link::{
  ComputedTextReader, Document, LonghandEquals, Node, NodeId, ReadStyle, ResolvedLonghands,
};

use crate::ops::OpWriter;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Read {
  Computed,
  Overscroll,
  Containment,
  WillChange,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Forwarded {
  pub(crate) name: &'static str,
  pub(crate) sent: &'static str,
  equals: LonghandEquals,
  read: Read,
}

type Longhand = (&'static str, LonghandEquals);

const EQUALS: &str = "_equals";

const fn css_name<const LEN: usize>(function: &str) -> [u8; LEN] {
  let (stem, suffix) = function.split_at(LEN);
  assert!(same(suffix, EQUALS));
  let mut name = [0; LEN];
  let mut at = 0;
  while at < LEN {
    name[at] = match stem.as_bytes()[at] {
      b'_' => b'-',
      byte => byte,
    };
    at += 1;
  }
  name
}

macro_rules! longhand {
  ($equals:ident) => {{
    const FUNCTION: &str = stringify!($equals);
    const BYTES: &[u8] = &css_name::<{ FUNCTION.len() - EQUALS.len() }>(FUNCTION);
    const NAME: &str = match str::from_utf8(BYTES) {
      Ok(name) => name,
      Err(_) => panic!("not a longhand's name"),
    };
    (NAME, ComputedValues::$equals)
  }};
}

const fn read((name, equals): Longhand, read: Read) -> Forwarded {
  Forwarded {
    name,
    sent: name,
    equals,
    read,
  }
}

const fn computed(longhand: Longhand) -> Forwarded {
  read(longhand, Read::Computed)
}

const fn sent_as((name, equals): Longhand, sent: &'static str) -> Forwarded {
  Forwarded {
    name,
    sent,
    equals,
    read: Read::Computed,
  }
}

pub(crate) static FORWARDED: [Forwarded; 77] = [
  computed(longhand!(background_color_equals)),
  computed(longhand!(background_image_equals)),
  computed(longhand!(background_position_x_equals)),
  computed(longhand!(background_position_y_equals)),
  computed(longhand!(background_size_equals)),
  computed(longhand!(background_repeat_equals)),
  computed(longhand!(background_clip_equals)),
  computed(longhand!(background_origin_equals)),
  computed(longhand!(background_attachment_equals)),
  computed(longhand!(border_top_color_equals)),
  computed(longhand!(border_right_color_equals)),
  computed(longhand!(border_bottom_color_equals)),
  computed(longhand!(border_left_color_equals)),
  computed(longhand!(border_top_style_equals)),
  computed(longhand!(border_right_style_equals)),
  computed(longhand!(border_bottom_style_equals)),
  computed(longhand!(border_left_style_equals)),
  computed(longhand!(border_top_left_radius_equals)),
  computed(longhand!(border_top_right_radius_equals)),
  computed(longhand!(border_bottom_right_radius_equals)),
  computed(longhand!(border_bottom_left_radius_equals)),
  computed(longhand!(border_image_source_equals)),
  computed(longhand!(border_image_slice_equals)),
  computed(longhand!(border_image_width_equals)),
  computed(longhand!(border_image_outset_equals)),
  computed(longhand!(border_image_repeat_equals)),
  computed(longhand!(outline_color_equals)),
  computed(longhand!(outline_style_equals)),
  computed(longhand!(outline_width_equals)),
  computed(longhand!(box_shadow_equals)),
  computed(longhand!(opacity_equals)),
  computed(longhand!(filter_equals)),
  computed(longhand!(backdrop_filter_equals)),
  computed(longhand!(transform_equals)),
  computed(longhand!(transform_origin_equals)),
  computed(longhand!(transform_box_equals)),
  computed(longhand!(perspective_equals)),
  computed(longhand!(perspective_origin_equals)),
  computed(longhand!(transform_style_equals)),
  computed(longhand!(backface_visibility_equals)),
  computed(longhand!(offset_path_equals)),
  computed(longhand!(offset_distance_equals)),
  computed(longhand!(offset_rotate_equals)),
  read(longhand!(will_change_equals), Read::WillChange),
  read(longhand!(contain_equals), Read::Containment),
  computed(longhand!(content_visibility_equals)),
  computed(longhand!(clip_path_equals)),
  computed(longhand!(mask_image_equals)),
  sent_as(longhand!(mask_position_x_equals), "-webkit-mask-position-x"),
  sent_as(longhand!(mask_position_y_equals), "-webkit-mask-position-y"),
  computed(longhand!(mask_size_equals)),
  computed(longhand!(mask_repeat_equals)),
  computed(longhand!(mask_clip_equals)),
  computed(longhand!(mask_origin_equals)),
  computed(longhand!(mask_composite_equals)),
  computed(longhand!(mask_mode_equals)),
  computed(longhand!(overflow_x_equals)),
  computed(longhand!(overflow_y_equals)),
  computed(longhand!(z_index_equals)),
  read(longhand!(overscroll_behavior_x_equals), Read::Overscroll),
  read(longhand!(overscroll_behavior_y_equals), Read::Overscroll),
  computed(longhand!(scroll_margin_top_equals)),
  computed(longhand!(scroll_margin_right_equals)),
  computed(longhand!(scroll_margin_bottom_equals)),
  computed(longhand!(scroll_margin_left_equals)),
  computed(longhand!(scroll_padding_top_equals)),
  computed(longhand!(scroll_padding_right_equals)),
  computed(longhand!(scroll_padding_bottom_equals)),
  computed(longhand!(scroll_padding_left_equals)),
  computed(longhand!(object_fit_equals)),
  computed(longhand!(object_position_equals)),
  computed(longhand!(image_rendering_equals)),
  computed(longhand!(paint_order_equals)),
  computed(longhand!(visibility_equals)),
  computed(longhand!(pointer_events_equals)),
  computed(longhand!(user_select_equals)),
  computed(longhand!(cursor_equals)),
];

const BORDER_WIDTHS: [Longhand; 4] = [
  longhand!(border_top_width_equals),
  longhand!(border_right_width_equals),
  longhand!(border_bottom_width_equals),
  longhand!(border_left_width_equals),
];

const BORDER_STYLE: &str = "solid";

const fn takes_current_color(at: usize) -> bool {
  matches!(at, BORDER_TOP_COLOR..=BORDER_LEFT_COLOR | OUTLINE_COLOR)
}

#[cfg(test)]
pub(crate) fn forwarded_base(document: &Document, property: &str) -> Option<String> {
  base_text(document, at(property))
}

fn base_text(document: &Document, at: usize) -> Option<String> {
  if takes_current_color(at) {
    None
  } else if is_border_style(at) {
    Some(BORDER_STYLE.to_owned())
  } else {
    document.initial_style_text(FORWARDED[at].name)
  }
}

const fn is_border_style(at: usize) -> bool {
  matches!(at, BORDER_TOP_STYLE..=BORDER_LEFT_STYLE)
}

fn browser_value(read: Read, value: &str) -> &str {
  match value {
    "contain-bounce" | "circular" if read == Read::Overscroll => "contain",
    _ => value,
  }
}

fn with_transform(value: &str) -> Option<String> {
  if value.split(',').any(|item| item.trim() == "transform") {
    return None;
  }
  Some(if value == "auto" {
    "transform".to_owned()
  } else {
    format!("{value}, transform")
  })
}

const fn same(left: &str, right: &str) -> bool {
  let (left, right) = (left.as_bytes(), right.as_bytes());
  if left.len() != right.len() {
    return false;
  }
  let mut at = 0;
  while at < left.len() {
    if left[at] != right[at] {
      return false;
    }
    at += 1;
  }
  true
}

const fn at(name: &str) -> usize {
  let mut at = 0;
  while at < FORWARDED.len() {
    if same(FORWARDED[at].name, name) {
      return at;
    }
    at += 1;
  }
  panic!("not a forwarded property")
}

const _: () = assert!(FORWARDED.len() <= u128::BITS as usize);

const OUTLINE_COLOR: usize = at("outline-color");
const OUTLINE_STYLE: usize = at("outline-style");
const OUTLINE_WIDTH: usize = at("outline-width");
const BORDER_TOP_COLOR: usize = at("border-top-color");
const BORDER_LEFT_COLOR: usize = at("border-left-color");
const BORDER_TOP_STYLE: usize = at("border-top-style");
const BORDER_LEFT_STYLE: usize = at("border-left-style");
const BORDER_IMAGE: usize = at("border-image-source");

fn bits(mut mask: u128) -> impl Iterator<Item = usize> {
  std::iter::from_fn(move || {
    if mask == 0 {
      return None;
    }
    let at = mask.trailing_zeros() as usize;
    mask &= mask - 1;
    Some(at)
  })
}

const WILL_CHANGE: usize = at("will-change");
const CONTAIN: usize = at("contain");

#[derive(Clone, Debug)]
struct Decided {
  wanted: u128,
  containment: Rc<str>,
}

pub(crate) struct StyleReading<'a> {
  document: &'a Document,
  reader: ComputedTextReader<'a>,
  decided: FxHashMap<ReadStyle, Decided>,
}

static RESOLVED_FORWARDED: LazyLock<ResolvedLonghands> = LazyLock::new(|| {
  ResolvedLonghands::new(
    FORWARDED
      .iter()
      .map(|entry| (entry.name, entry.equals))
      .chain(BORDER_WIDTHS),
  )
});

pub(super) fn warmup() {
  let _ = &*RESOLVED_FORWARDED;
}

impl<'a> StyleReading<'a> {
  pub(crate) fn new(document: &'a Document) -> Self {
    Self {
      document,
      reader: document.computed_text_reader_of(&RESOLVED_FORWARDED),
      decided: FxHashMap::default(),
    }
  }

  fn text(&mut self, own: ReadStyle, at: usize) -> Option<&str> {
    let text = self.reader.text(own, at)?;
    Some(browser_value(FORWARDED[at].read, text))
  }

  fn has_border(&mut self, own: ReadStyle, side: usize) -> bool {
    !self.reader.is_initial(own, BORDER_TOP_STYLE + side)
      && self.reader.text(own, FORWARDED.len() + side) != Some("0px")
  }

  fn shows(&mut self, own: ReadStyle, at: usize) -> bool {
    match at {
      BORDER_TOP_COLOR..=BORDER_LEFT_COLOR => self.has_border(own, at - BORDER_TOP_COLOR),
      BORDER_TOP_STYLE..=BORDER_LEFT_STYLE => {
        !self.reader.is_initial(own, BORDER_IMAGE) || self.has_border(own, at - BORDER_TOP_STYLE)
      }
      OUTLINE_COLOR | OUTLINE_WIDTH => !self.reader.is_initial(own, OUTLINE_STYLE),
      _ => true,
    }
  }

  fn is_base(&mut self, own: ReadStyle, at: usize, base: Option<&str>) -> bool {
    let by_value = !takes_current_color(at) && !is_border_style(at);
    if by_value && self.reader.is_initial(own, at) {
      debug_assert_eq!(self.text(own, at), base, "{}", FORWARDED[at].name);
      return true;
    }
    !self.shows(own, at) || self.text(own, at) == base
  }

  fn decide(&mut self, node: NodeId, own: ReadStyle, base: &[Option<Box<str>>]) -> Decided {
    if let Some(decided) = self.decided.get(&own) {
      return decided.clone();
    }
    let containment: Rc<str> = self
      .document
      .effective_containment_text(node)
      .unwrap_or_default()
      .into();
    let mut wanted = 0;
    for (at, entry) in FORWARDED.iter().enumerate() {
      let base = base[at].as_deref();
      let is_base = match entry.read {
        Read::Computed | Read::Overscroll => self.is_base(own, at, base),
        Read::Containment => Some(&*containment) == base,
        Read::WillChange => self.reader.is_initial(own, at),
      };
      if !is_base {
        wanted |= 1 << at;
      }
    }
    let decided = Decided {
      wanted,
      containment,
    };
    self.decided.insert(own, decided.clone());
    decided
  }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct HeldStyles {
  kept: u128,
  stated: u128,
}

pub(crate) const fn held(opacity: bool, transform: bool, sent_now: bool) -> HeldStyles {
  let transform = if transform { 1 << at("transform") } else { 0 };
  let opacity = if opacity { 1 << at("opacity") } else { 0 };
  if sent_now {
    HeldStyles {
      kept: 0,
      stated: transform,
    }
  } else {
    HeldStyles {
      kept: opacity | transform,
      stated: 0,
    }
  }
}

type KeptDeclarations = Box<[(u8, Rc<str>)]>;

#[derive(Debug, Default)]
pub(crate) struct SentStyles {
  base: Vec<Option<Box<str>>>,
  values: FxHashSet<Rc<str>>,
  inline: FxHashMap<NodeId, KeptDeclarations>,
}

impl SentStyles {
  pub(crate) fn forget(&mut self, node: NodeId) {
    self.inline.remove(&node);
  }

  fn intern(&mut self, value: &str) -> Rc<str> {
    if let Some(existing) = self.values.get(value) {
      return Rc::clone(existing);
    }
    if self.values.len() >= 512 {
      self.values.clear();
    }
    let shared: Rc<str> = Rc::from(value);
    self.values.insert(Rc::clone(&shared));
    shared
  }

  #[cfg(test)]
  pub(crate) fn kept_bytes(&self) -> usize {
    self
      .inline
      .values()
      .map(|declarations| {
        declarations.len() * size_of::<(u8, Rc<str>)>()
          + declarations
            .iter()
            .map(|(_, value)| value.len())
            .sum::<usize>()
      })
      .sum()
  }

  fn read_base(&mut self, document: &Document) {
    if self.base.is_empty() {
      self.base = (0..FORWARDED.len())
        .map(|at| base_text(document, at).map(String::into_boxed_str))
        .collect();
    }
  }

  pub(crate) fn sync(
    &mut self,
    reading: &mut StyleReading<'_>,
    node: NodeId,
    wire: u32,
    held: HeldStyles,
    writer: &mut OpWriter,
  ) {
    let Some(own) = reading.reader.read(node) else {
      return;
    };
    let document = reading.document;
    self.read_base(document);
    let Decided {
      mut wanted,
      containment,
    } = reading.decide(node, own, &self.base);
    wanted |= held.stated;
    let will_change = document
      .get(node)
      .is_some_and(Node::animates_transform)
      .then(|| with_transform(reading.text(own, WILL_CHANGE)?))
      .flatten();
    if will_change.is_some() {
      wanted |= 1 << WILL_CHANGE;
    }
    let mut kept: Vec<(u8, Rc<str>)> = self.inline.remove(&node).map_or_else(Vec::new, Vec::from);
    kept.retain(|(at, _)| {
      let stays = (wanted | held.kept) & (1 << usize::from(*at)) != 0;
      if !stays {
        writer.remove_style(wire, FORWARDED[usize::from(*at)].sent);
      }
      stays
    });
    for at in bits(wanted & !held.kept) {
      let value = match at {
        WILL_CHANGE if will_change.is_some() => will_change.as_deref(),
        CONTAIN => Some(&*containment),
        _ => reading.text(own, at),
      };
      let Some(value) = value else {
        continue;
      };
      let slot = u8::try_from(at).expect("FORWARDED fits in u8");
      if let Some(pos) = kept.iter().position(|(held, _)| *held == slot) {
        if *kept[pos].1 == *value {
          continue;
        }
        kept[pos].1 = self.intern(value);
      } else {
        let shared = self.intern(value);
        kept.push((slot, shared));
      }
      writer.set_style(wire, FORWARDED[at].sent, value);
    }
    if !kept.is_empty() {
      self.inline.insert(node, kept.into_boxed_slice());
    }
  }
}

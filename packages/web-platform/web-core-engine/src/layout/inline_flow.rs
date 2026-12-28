// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! A block container: one element, its inline-level content laid out as a
//! CSS inline formatting context.
//!
//! An `inline` child of a relative container is not blockified (only flex,
//! grid, grid-lanes and linear containers are item containers), so it is no
//! inline box and lays its own content out here. The `lynx` grammar parses
//! `block` and `inline` only in the engine's own sheets; the producers are
//! the anonymous block box CSS wraps around loose text (CSS 2.2 §9.2.1.1) and
//! the HTML content the engine builds.
//!
//! CSS 2.2 §9.2.1.1 splits an inline box around a block-level box inside it;
//! that is not implemented, and such a box is an atomic inline here.
//!
//! The runs reach the paragraph through the same pieces the Lynx block uses
//! (`crate::layout::paragraph`). Where a Lynx paragraph follows native Lynx,
//! an atom here follows CSS: an auto width shrinks to fit the line width
//! (CSS 2.2 §10.3.9) instead of being measured once at max-content, it reads
//! its own `vertical-align` instead of sitting on the baseline, and
//! `position: relative` moves it (CSS 2.2 §9.4.3) instead of being ignored.
//!
//! An inline box generates no layout box; its geometry is the paragraph's
//! fragments. It clips nothing, since `overflow` and paint containment do not
//! apply to a non-atomic inline box (css-overflow-3, css-contain-2 §3.3).

use std::borrow::Cow;
use std::hash::Hasher;

use crate::layout_engine::compute::LeafMeasureInput;
use crate::layout_engine::geometry::{Edges, Point, Rect, Size};
use crate::layout_engine::style::{CoreStyle, PositionProperty};
use crate::layout_engine::text::block::PlacedBox;
use crate::layout_engine::text::inline::{
  InlineAtom, InlineBoxOpen, InlineEdges, InlineFlow, InlineFlowItem, InlineFlowStyle, InlineRun,
};
use crate::layout_engine::text::paragraph::{
  BreakStyle, Direction, OverflowWrap, RunStyle, VerticalAlign,
};
use crate::layout_engine::tree::{AvailableSpace, LayoutTree};
use stylo::properties::ComputedValues;

use crate::layout::paragraph::{
  AtomOffset, BlockBox, Collected, OutOfFlowBox, OwnedItem, Placement, TextStore,
  collect_generated, context_and_store, hash_flow, place_and_hide, run_text_security,
  run_white_space,
};
use crate::layout::style::{DisplayMode, StyleView, TextRunView, box_parent};
use crate::layout::text_block::{ATOM_SPACE, Atom, margin_box, out_of_flow};
use crate::tree::document::{DocumentLayoutState, NodeId, NodeSlot, TreeArenas};
use crate::tree::node::Node;

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct InlineBoxInsets {
  pub(crate) item: u32,
  pub(crate) border: Edges<f32>,
  pub(crate) padding: Edges<f32>,
}

pub(crate) struct InlineFlowStore {
  pub(crate) flow: InlineFlow,
  pub(crate) source_ids: Vec<NodeId>,
  pub(crate) insets: Vec<InlineBoxInsets>,
  pub(crate) atoms: Vec<(NodeSlot, u32)>,
  pub(crate) out_of_flow: Vec<(NodeSlot, u32)>,
  fingerprint: u64,
  font_generation: u64,
  verified_basis: Option<u32>,
  basis_sensitive_insets: bool,
  pub(crate) dirty: bool,
  pub(crate) rebuilds: u32,
}

impl InlineFlowStore {
  pub(crate) fn committed(&self) -> Option<&InlineFlow> {
    self.flow.has_committed().then_some(&self.flow)
  }
}

pub(crate) fn is_inline_content(node: &Node) -> bool {
  if is_inline_box(node) {
    return true;
  }
  node.is_lynx_text()
    && StyleView::try_of(node).is_some_and(|view| {
      !out_of_flow(CoreStyle::position(&view))
        && !matches!(
          view.display_mode(),
          DisplayMode::None | DisplayMode::Contents
        )
    })
    && box_parent(node).is_some_and(Node::is_lynx_text)
}

pub(crate) fn is_inline_box(node: &Node) -> bool {
  use crate::layout_engine::style::Display;
  if !node.is_element() || node.is_replaced() || node.is_lynx_text() {
    return false;
  }
  let Some(style) = node.layout_computed_style() else {
    return false;
  };
  node.used_display(*style.get_display()) == Display::Inline
    && box_parent(node).is_some_and(|parent| {
      !parent.is_replaced()
        && StyleView::try_of(parent)
          .is_some_and(|view| view.display_mode() == DisplayMode::BlockFlow)
    })
}

enum Role {
  Hidden,
  Contents,
  InlineBox,
  Atom,
  OutOfFlow,
}

fn role_of(node: &Node, view: &StyleView<'_>) -> Role {
  let display = view.display_mode();
  if out_of_flow(view.position()) {
    return match display {
      DisplayMode::None => Role::Hidden,
      _ => Role::OutOfFlow,
    };
  }
  match display {
    DisplayMode::None => Role::Hidden,
    DisplayMode::Contents => Role::Contents,
    DisplayMode::BlockFlow
      if node.used_display(*view.values().get_display())
        == crate::layout_engine::style::Display::Inline
        && !node.is_replaced() =>
    {
      Role::InlineBox
    }
    _ => Role::Atom,
  }
}

enum Visit {
  Node(NodeSlot),
  Close(NodeSlot),
}

pub(crate) fn source_text(tree: &TreeArenas, element: NodeSlot) -> String {
  super::paragraph::source_text_of(&collect_flow(tree, element, None).0)
}

fn flat_children(tree: &TreeArenas, node: NodeSlot) -> impl Iterator<Item = NodeSlot> + '_ {
  tree.at(node).flat_children().iter().copied()
}

fn collect_flow(
  tree: &TreeArenas,
  element: NodeSlot,
  basis: Option<f32>,
) -> (Vec<Collected<'_>>, Vec<(NodeSlot, u32)>) {
  let mut collected = Vec::new();
  let mut out_of_flow = Vec::new();
  if collect_generated(tree, element, &mut collected) {
    return (collected, out_of_flow);
  }
  let mut stack: Vec<Visit> = flat_children(tree, element).map(Visit::Node).collect();
  stack.reverse();
  while let Some(visit) = stack.pop() {
    let slot = match visit {
      Visit::Node(slot) => slot,
      Visit::Close(slot) => {
        collected.push(Collected {
          item: OwnedItem::Close,
          source: slot,
        });
        continue;
      }
    };
    let node = tree.at(slot);
    if node.is_text_node() {
      let Some(text) = node.text() else { continue };
      if text.is_empty() {
        continue;
      }
      collected.push(Collected {
        item: OwnedItem::Run {
          text: Cow::Borrowed(text),
          style: RunStyle::from_run_style(&TextRunView::of(node)),
          white_space: run_white_space(node),
          text_security: run_text_security(node),
        },
        source: node
          .flat_parent()
          .map_or(slot, |parent| tree.slot(parent.id()).unwrap_or(slot)),
      });
      continue;
    }
    if !node.is_element() {
      continue;
    }
    let view = StyleView::of(node);
    match role_of(node, &view) {
      Role::Hidden => {}
      Role::Contents => {
        if !collect_generated(tree, slot, &mut collected) {
          let first = stack.len();
          stack.extend(flat_children(tree, slot).map(Visit::Node));
          stack[first..].reverse();
        }
      }
      Role::InlineBox => {
        collected.push(Collected {
          item: open_of(&view, basis),
          source: slot,
        });
        if collect_generated(tree, slot, &mut collected) {
          collected.push(Collected {
            item: OwnedItem::Close,
            source: slot,
          });
        } else {
          stack.push(Visit::Close(slot));
          let first = stack.len();
          stack.extend(flat_children(tree, slot).map(Visit::Node));
          stack[first..].reverse();
        }
      }
      Role::Atom => collected.push(Collected {
        item: OwnedItem::Atom {
          vertical_align: vertical_align(view.values()),
        },
        source: slot,
      }),
      Role::OutOfFlow => out_of_flow.push((
        slot,
        u32::try_from(collected.len()).expect("item count fits u32"),
      )),
    }
  }
  (collected, out_of_flow)
}

fn open_of(view: &StyleView<'_>, basis: Option<f32>) -> OwnedItem<'static> {
  let (margin, border, padding) = used_insets(view, basis);
  let direction: Direction = view.direction().into();
  let (start, end) = match direction {
    Direction::Ltr => (
      (margin.left, border.left + padding.left),
      (border.right + padding.right, margin.right),
    ),
    Direction::Rtl => (
      (margin.right, border.right + padding.right),
      (border.left + padding.left, margin.left),
    ),
  };
  OwnedItem::Open {
    style: RunStyle::from_run_style(&TextRunView::from_values(view.values())),
    breaking: breaking_of(view.values()),
    direction,
    edges: InlineEdges {
      start_margin: start.0,
      start_inset: start.1,
      end_inset: end.0,
      end_margin: end.1,
      top_inset: border.top + padding.top,
      bottom_inset: border.bottom + padding.bottom,
    },
  }
}

fn used_insets(view: &StyleView<'_>, basis: Option<f32>) -> (Edges<f32>, Edges<f32>, Edges<f32>) {
  (
    crate::layout_engine::compute::used_margins(view, basis),
    crate::layout_engine::compute::used_border(view),
    crate::layout_engine::compute::used_padding(view, basis),
  )
}

fn vertical_align(style: &ComputedValues) -> VerticalAlign {
  use stylo::values::computed::{AlignmentBaseline, BaselineShift};
  use stylo::values::generics::box_::BaselineShiftKeyword;

  let values = style.get_box();
  match &values.baseline_shift {
    BaselineShift::Keyword(BaselineShiftKeyword::Sub) => VerticalAlign::Sub,
    BaselineShift::Keyword(BaselineShiftKeyword::Super) => VerticalAlign::Super,
    BaselineShift::Keyword(BaselineShiftKeyword::Top) => VerticalAlign::Top,
    BaselineShift::Keyword(BaselineShiftKeyword::Center) => VerticalAlign::Center,
    BaselineShift::Keyword(BaselineShiftKeyword::Bottom) => VerticalAlign::Bottom,
    BaselineShift::Length(shift) => match values.alignment_baseline {
      AlignmentBaseline::TextTop => VerticalAlign::TextTop,
      AlignmentBaseline::TextBottom => VerticalAlign::TextBottom,
      AlignmentBaseline::Middle => VerticalAlign::Middle,
      AlignmentBaseline::Baseline => match (shift.to_length(), shift.to_percentage()) {
        (Some(length), _) => VerticalAlign::Length(length.px()),
        (None, Some(percent)) => VerticalAlign::Percent(percent.0),
        (None, None) => VerticalAlign::Length(
          shift
            .resolve(stylo::values::computed::Length::new(0.0))
            .px(),
        ),
      },
    },
  }
}

fn atom_baseline(node: &Node, output: &crate::layout_engine::tree::LayoutOutput) -> Option<f32> {
  use stylo::values::computed::BaselineSource;
  let view = StyleView::of(node);
  let line_boxes = matches!(
    view.display_mode(),
    DisplayMode::BlockFlow | DisplayMode::Text
  ) && !node.is_replaced();
  match view.values().get_box().baseline_source {
    BaselineSource::Last => output.last_baseline,
    BaselineSource::Auto if line_boxes => (!crate::scroll::is_scroll_container(view.values()))
      .then_some(output.last_baseline)
      .flatten(),
    BaselineSource::First | BaselineSource::Auto => output.first_baseline,
  }
}

fn breaking_of(style: &ComputedValues) -> BreakStyle {
  let text = style.get_inherited_text();
  BreakStyle {
    word_break: (*text.get_word_break()).into(),
    text_wrap: (*text.get_text_wrap_mode()).into(),
    overflow_wrap: OverflowWrap::Normal,
  }
}

fn flow_style(tree: &TreeArenas, element: NodeSlot) -> InlineFlowStyle {
  let node = tree.at(element);
  let view = StyleView::of(node);
  InlineFlowStyle {
    strut_line_when_empty: crate::editing::has_line_if_empty(node),
    ..InlineFlowStyle::from_container_style(&view, &TextRunView::from_values(view.values()))
  }
}

struct Refreshed {
  atoms: Vec<(NodeSlot, u32)>,
  out_of_flow: Vec<(NodeSlot, u32)>,
}

struct FlowSnapshot<'tree> {
  collected: Vec<Collected<'tree>>,
  atoms: Vec<(NodeSlot, u32)>,
  out_of_flow: Vec<(NodeSlot, u32)>,
  stamp: u64,
}

fn collect_snapshot<'tree>(
  tree: &'tree TreeArenas,
  state: &mut DocumentLayoutState,
  element: NodeSlot,
  basis: Option<f32>,
) -> FlowSnapshot<'tree> {
  let (mut collected, out_of_flow) = collect_flow(tree, element, basis);
  resolve_percent_alignments(tree, state, element, &mut collected);
  let stamp = {
    let mut hasher = rustc_hash::FxHasher::default();
    hash_flow(&collected, &mut hasher);
    hasher.finish()
  };
  let atoms = collected
    .iter()
    .enumerate()
    .filter(|(_, entry)| matches!(entry.item, OwnedItem::Atom { .. }))
    .map(|(index, entry)| {
      (
        entry.source,
        u32::try_from(index).expect("item count fits u32"),
      )
    })
    .collect();
  FlowSnapshot {
    collected,
    atoms,
    out_of_flow,
    stamp,
  }
}

#[inline(never)]
fn refresh(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  element: NodeSlot,
  basis: Option<f32>,
) -> Refreshed {
  let font_generation = state.text_context_generation();
  let basis_bits = basis.map(f32::to_bits);
  if let Some(store) = state.text_store(element).and_then(TextStore::as_flow)
    && !store.dirty
    && store.font_generation == font_generation
    && (!store.basis_sensitive_insets || store.verified_basis == basis_bits)
  {
    #[cfg(debug_assertions)]
    {
      let stored_fingerprint = store.fingerprint;
      let stored_atoms = store.atoms.clone();
      let stored_out_of_flow = store.out_of_flow.clone();
      let expected = collect_snapshot(tree, state, element, basis);
      debug_assert_eq!(stored_fingerprint, expected.stamp);
      debug_assert_eq!(stored_atoms, expected.atoms);
      debug_assert_eq!(stored_out_of_flow, expected.out_of_flow);
      return Refreshed {
        atoms: stored_atoms,
        out_of_flow: stored_out_of_flow,
      };
    }
    #[cfg(not(debug_assertions))]
    return Refreshed {
      atoms: store.atoms.clone(),
      out_of_flow: store.out_of_flow.clone(),
    };
  }

  let FlowSnapshot {
    collected,
    atoms,
    out_of_flow,
    stamp,
  } = collect_snapshot(tree, state, element, basis);
  let style = flow_style(tree, element);
  let items = items_of(tree, &collected);
  let basis_sensitive_insets = collected.iter().any(|entry| {
    matches!(entry.item, OwnedItem::Open { .. })
      && crate::layout_engine::style::style_edges_depend_on_inline_basis(&StyleView::of(
        tree.at(entry.source),
      ))
  });

  let needs_build = state
    .text_store(element)
    .and_then(TextStore::as_flow)
    .is_none_or(|store| store.fingerprint != stamp || !store.flow.shaped_with(&style, &items));

  if needs_build {
    let source_ids = collected
      .iter()
      .map(|entry| tree.at(entry.source).id())
      .collect();
    let insets = collected
      .iter()
      .enumerate()
      .filter(|(_, entry)| matches!(entry.item, OwnedItem::Open { .. }))
      .map(|(index, entry)| {
        let view = StyleView::of(tree.at(entry.source));
        let (_, border, padding) = used_insets(&view, basis);
        InlineBoxInsets {
          item: u32::try_from(index).expect("item count fits u32"),
          border,
          padding,
        }
      })
      .collect();
    let (context, slot) = state.text_store_parts(element);
    let font_generation = context.generation();
    let rebuilds = slot.as_deref().map_or(0, |store| store.rebuilds() + 1);
    let flow = InlineFlow::new(context, style, &items);
    *slot = Some(Box::new(TextStore::Flow(InlineFlowStore {
      flow,
      source_ids,
      insets,
      atoms: atoms.clone(),
      out_of_flow: out_of_flow.clone(),
      fingerprint: stamp,
      font_generation,
      verified_basis: basis_bits,
      basis_sensitive_insets,
      dirty: false,
      rebuilds,
    })));
  } else if let Some((context, store)) = context_and_store(state, element) {
    let font_generation = context.generation();
    if let Some(store) = store.as_flow_mut() {
      store.flow.set_style(style);
      store.atoms.clone_from(&atoms);
      store.out_of_flow.clone_from(&out_of_flow);
      store.font_generation = font_generation;
      store.verified_basis = basis_bits;
      store.basis_sensitive_insets = basis_sensitive_insets;
      store.dirty = false;
    }
  }
  Refreshed { atoms, out_of_flow }
}

fn resolve_percent_alignments(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  element: NodeSlot,
  collected: &mut [Collected<'_>],
) {
  for entry in collected {
    if let OwnedItem::Atom {
      vertical_align: VerticalAlign::Percent(fraction),
    } = entry.item
    {
      let style = RunStyle::from_run_style(&TextRunView::from_values(
        StyleView::of(tree.at(entry.source)).values(),
      ));
      let (context, _) = state.text_store_parts(element);
      let line_height = crate::layout_engine::text::paragraph::used_line_height(context, &style);
      entry.item = OwnedItem::Atom {
        vertical_align: VerticalAlign::Length(fraction * line_height),
      };
    }
  }
}

fn items_of<'a>(tree: &TreeArenas, collected: &'a [Collected<'_>]) -> Vec<InlineFlowItem<'a>> {
  collected
    .iter()
    .map(|entry| match &entry.item {
      OwnedItem::Run {
        text,
        style,
        white_space,
        text_security,
      } => InlineFlowItem::Run(InlineRun {
        text,
        style,
        white_space: *white_space,
        text_security: *text_security,
        breaking: tree
          .at(entry.source)
          .layout_computed_style()
          .map_or_else(BreakStyle::default, breaking_of),
      }),
      OwnedItem::Atom { vertical_align } => InlineFlowItem::Atom(InlineAtom {
        vertical_align: *vertical_align,
      }),
      OwnedItem::Open {
        style,
        breaking,
        direction,
        edges,
      } => InlineFlowItem::Open(InlineBoxOpen {
        style,
        breaking: *breaking,
        direction: *direction,
        edges: *edges,
      }),
      OwnedItem::Close => InlineFlowItem::Close,
    })
    .collect()
}

fn percentage_basis(
  view: &StyleView<'_>,
  input: &crate::layout_engine::tree::LayoutInput,
) -> Option<f32> {
  let width = input.known_dimensions.width.or(input.parent_size.width)?;
  let border = crate::layout_engine::compute::used_border(view);
  let padding = crate::layout_engine::compute::used_padding(view, input.parent_size.width);
  Some((width - border.horizontal_sum() - padding.horizontal_sum()).max(0.0))
}

fn line_width(measure_input: &LeafMeasureInput) -> Option<f32> {
  measure_input
    .known_dimensions
    .width
    .or(match measure_input.available_space.width {
      AvailableSpace::Definite(width) => Some(width),
      AvailableSpace::MinContent => Some(0.0),
      AvailableSpace::MaxContent => None,
    })
}

fn containing_block(measure_input: &LeafMeasureInput) -> Size<Option<f32>> {
  Size::new(
    measure_input
      .known_dimensions
      .width
      .or(match measure_input.available_space.width {
        AvailableSpace::Definite(width) => Some(width),
        AvailableSpace::MinContent | AvailableSpace::MaxContent => None,
      }),
    measure_input.known_dimensions.height,
  )
}

enum AtomWidth {
  ShrinkToFit,
  Fill,
  Own,
}

fn atom_width(node: &Node, view: &StyleView<'_>) -> AtomWidth {
  use stylo::values::computed::Size as StyleSize;
  if node.is_replaced() {
    return AtomWidth::Own;
  }
  match view.size().width {
    StyleSize::Auto | StyleSize::FitContent => AtomWidth::ShrinkToFit,
    StyleSize::Stretch | StyleSize::WebkitFillAvailable => AtomWidth::Fill,
    _ => AtomWidth::Own,
  }
}

fn shrink_to_fit(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  atom: NodeSlot,
  containing: Size<Option<f32>>,
  available: f32,
) -> f32 {
  let mut intrinsic = |space| {
    tree
      .compute_layout(
        state,
        atom,
        crate::layout_engine::tree::LayoutInput::measure(
          Size::new(None, None),
          containing,
          Size::new(space, AvailableSpace::MaxContent),
          crate::layout_engine::tree::RequestedAxis::Horizontal,
        ),
      )
      .size
      .width
  };
  let preferred = intrinsic(AvailableSpace::MaxContent);
  if preferred <= available {
    return preferred;
  }
  intrinsic(AvailableSpace::MinContent)
    .max(available)
    .min(preferred)
}

fn size_atoms(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  element: NodeSlot,
  atoms: &[(NodeSlot, u32)],
  measure_input: &LeafMeasureInput,
) -> Vec<Atom> {
  let line = line_width(measure_input);
  let containing = containing_block(measure_input);
  let mut placed = Vec::with_capacity(atoms.len());
  for &(atom, item) in atoms {
    let view = tree.style(atom);
    let margin = crate::layout_engine::compute::used_margins(&view, containing.width);
    let available = line.map(|line| (line - margin.horizontal_sum()).max(0.0));
    let width = match (atom_width(tree.at(atom), &view), available) {
      (AtomWidth::ShrinkToFit, Some(available)) => {
        Some(shrink_to_fit(tree, state, atom, containing, available))
      }
      (AtomWidth::Fill, Some(available)) => Some(available),
      _ => None,
    };
    let known = Size::new(width, None);
    let space = Size::new(
      width.map_or(ATOM_SPACE, AvailableSpace::Definite),
      ATOM_SPACE,
    );
    let output = if measure_input.goal.commits() {
      crate::layout_engine::compute::compute_inline_box_layout(
        tree, state, atom, known, containing, space,
      )
    } else {
      tree.compute_layout(
        state,
        atom,
        crate::layout_engine::tree::LayoutInput::measure(
          known,
          containing,
          space,
          crate::layout_engine::tree::RequestedAxis::Both,
        )
        .reading_first_baseline(true),
      )
    };
    if let Some((_, store)) = context_and_store(state, element)
      && let Some(store) = store.as_flow_mut()
    {
      let baseline =
        atom_baseline(tree.at(atom), &output).map(|baseline| (baseline + margin.top).max(0.0));
      store
        .flow
        .set_atom_size(item, margin_box(output.size, margin), baseline);
    }
    placed.push(Atom {
      slot: atom,
      id: u64::from(item),
      margin,
    });
  }
  placed
}

pub(crate) fn compute_inline_flow_layout(
  tree: &TreeArenas,
  state: &mut DocumentLayoutState,
  element: NodeSlot,
  input: crate::layout_engine::tree::LayoutInput,
) -> crate::layout_engine::tree::LayoutOutput {
  use crate::layout_engine::compute::compute_text_block_layout as compute_block_box;

  let view = StyleView::of(tree.at(element));
  let percentages = percentage_basis(&view, &input);
  let Refreshed { atoms, out_of_flow } = refresh(tree, state, element, percentages);

  let basis = input.known_dimensions.width.or(input.parent_size.width);
  let mut placed_atoms: Vec<Atom> = Vec::new();
  let mut atom_block = Size::new(None, None);
  let output = compute_block_box(input, &view, |measure_input| {
    if !atoms.is_empty() {
      placed_atoms = size_atoms(tree, state, element, &atoms, &measure_input);
      atom_block = containing_block(&measure_input);
    }
    crate::layout::paragraph::measure(tree, state, element, basis, measure_input)
  });
  if input.goal.commits() {
    let block = BlockBox::of(&view, output.size, input.parent_size.width);
    let committed = state
      .text_store(element)
      .and_then(TextStore::as_flow)
      .filter(|store| store.committed().is_some());
    let placements: Vec<PlacedBox> =
      committed.map_or_else(Vec::new, |store| store.flow.atoms().to_vec());
    let out_of_flow_boxes = committed.map_or_else(Vec::new, |store| {
      out_of_flow_boxes(tree, element, store, &out_of_flow, &block)
    });
    place_and_hide(
      tree,
      state,
      element,
      &Placement {
        atoms: &placed_atoms,
        placements: &placements,
        offset: AtomOffset::Relative(atom_block),
        out_of_flow: &out_of_flow_boxes,
      },
      &block,
    );
  } else {
    state.note_probed_text(element);
  }
  output
}

fn out_of_flow_boxes(
  tree: &TreeArenas,
  element: NodeSlot,
  store: &InlineFlowStore,
  found: &[(NodeSlot, u32)],
  block: &BlockBox,
) -> Vec<OutOfFlowBox> {
  let flow = &store.flow;
  let origin = block.content_origin();
  let rtl =
    |node: &Node| StyleView::of(node).direction() == crate::layout_engine::style::direction::T::Rtl;
  let block_rtl = rtl(tree.at(element));
  found
    .iter()
    .map(|&(slot, before)| {
      let at = flow.static_position(before);
      let static_position = Point::new(origin.x + at.x, origin.y + at.y);
      let node = tree.at(slot);
      let inline_parent = box_parent(node)
        .filter(|parent| parent.slot() != element && is_inline_box(parent))
        .filter(|_| StyleView::of(node).position() == PositionProperty::Absolute);
      let (containing, from_right) = match inline_parent {
        Some(parent) => (
          Some(
            inline_box_padding_box(store, parent.id(), rtl(parent)).map_or_else(
              || Rect::new(static_position, Size::ZERO),
              |rect| rect.translate(origin),
            ),
          ),
          rtl(parent),
        ),
        None => (None, block_rtl),
      };
      OutOfFlowBox {
        slot,
        static_position,
        from_right,
        containing,
      }
    })
    .collect()
}

fn inline_box_padding_box(store: &InlineFlowStore, id: NodeId, rtl: bool) -> Option<Rect<f32>> {
  let insets = store
    .insets
    .iter()
    .find(|insets| store.source_ids.get(insets.item as usize) == Some(&id))?;
  let fragments = store.flow.fragments();
  let of_box = || {
    fragments
      .iter()
      .filter(|fragment| fragment.item == insets.item)
  };
  let first = of_box().find(|fragment| fragment.first)?;
  let last = of_box().rev().find(|fragment| fragment.last)?;
  let padding_box = |fragment: &crate::layout_engine::text::inline::InlineFragment| {
    let border = insets.border;
    let (start, end) = (fragment.first, fragment.last);
    let (left, right) = if rtl { (end, start) } else { (start, end) };
    let left = if left { border.left } else { 0.0 };
    let right = if right { border.right } else { 0.0 };
    let rect = fragment.rect;
    (
      rect.origin.x + left,
      rect.origin.y + border.top,
      rect.origin.x + rect.size.width - right,
      rect.origin.y + rect.size.height - border.bottom,
    )
  };
  let (a, b) = (padding_box(first), padding_box(last));
  let (left, top) = (a.0.min(b.0), a.1.min(b.1));
  let (right, bottom) = (a.2.max(b.2), a.3.max(b.3));
  Some(Rect::new(
    Point::new(left, top),
    Size::new((right - left).max(0.0), (bottom - top).max(0.0)),
  ))
}

#[cfg(test)]
mod tests {
  #![allow(clippy::float_cmp)]

  use crate::layout_engine::geometry::Size;
  use crate::layout_engine::text::FontBlob;
  use crate::layout_engine::text::paragraph::LineGeometry;
  use euclid::default::Point2D;

  use crate::style::engine::StylesheetOrigin;
  use crate::test_common::shown_text;
  use crate::tree::document::{Document, NodeId};

  const AHEM: &[u8] = include_bytes!("../../tests/fixtures/Ahem.ttf");

  impl Document {
    pub(crate) fn make_anonymous_block(&mut self, id: NodeId) {
      let style = {
        let parent = self
          .get(id)
          .and_then(crate::tree::node::Node::flat_parent)
          .and_then(crate::tree::node::Node::layout_computed_style)
          .expect("an anonymous block's parent is styled");
        self.anonymous_block_style(parent)
      };
      self
        .arenas_mut()
        .get_mut(id)
        .expect("a live element")
        .replace_pseudo_style(style);
      self.note_loose_text_change(id);
      self.invalidate_layout(id);
    }
  }

  fn line_geometry(flow: &crate::layout_engine::text::inline::InlineFlow) -> Vec<LineGeometry> {
    flow
      .laid_out()
      .lines()
      .map(|line| line.geometry())
      .collect()
  }

  fn page(css: &str, text: &str) -> (Document, NodeId, NodeId) {
    let mut doc = Document::new(crate::tree::document::tests::device(), "page");
    doc.register_fonts(FontBlob::from_static(AHEM));
    doc.add_stylesheet(css, StylesheetOrigin::Author);
    let block = doc.create_element("anonymous");
    doc.append_child(doc.document_element().id(), block);
    let node = doc.create_text_node(text);
    doc.append_child(block, node);
    doc.layout();
    doc.make_anonymous_block(block);
    doc.layout();
    (doc, block, node)
  }

  fn size(doc: &Document, id: NodeId) -> Size<f32> {
    let layout = doc.rounded_layout(id).expect("laid out");
    Size::new(layout.size.width, layout.size.height)
  }

  const COLUMN: &str = "page { display: flex; flex-direction: column; align-items: flex-start;
                                 width: 60px; height: 200px;
                                 font-family: Ahem; font-size: 10px; }";

  #[test]
  fn an_anonymous_block_lays_its_text_out_as_one_inline_formatting_context() {
    let (doc, block, _) = page(COLUMN, "aaaa bbbb");
    let flow = doc.inline_flow(block).expect("a committed flow");
    assert_eq!(flow.line_count(), 2);
    assert_eq!(size(&doc, block), Size::new(60.0, 20.0));
  }

  #[test]
  fn the_strut_is_the_blocks_inherited_font() {
    let (mut doc, block, _) = page(
      "page { display: flex; align-items: flex-start; width: 200px; height: 200px;
                    font-family: Ahem; font-size: 20px; }
             small { display: contents; font-size: 10px; }",
      "",
    );
    let small = doc.create_element("small");
    doc.append_child(block, small);
    let run = doc.create_text_node("aa");
    doc.append_child(small, run);
    doc.layout();
    let flow = doc.inline_flow(block).expect("a committed flow");
    let [line] = line_geometry(flow)[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (20.0, 16.0));
    assert_eq!(size(&doc, block), Size::new(20.0, 20.0));
  }

  #[test]
  fn a_text_change_re_lays_the_block_out() {
    let (mut doc, block, text) = page(COLUMN, "aaaa bbbb");
    doc.set_text_node_data(text, "aaaa bbbb cccc");
    doc.layout();
    let flow = doc.inline_flow(block).expect("a committed flow");
    assert_eq!(flow.line_count(), 3);
    assert_eq!(size(&doc, block), Size::new(60.0, 30.0));
    assert_eq!(doc.text_block_rebuilds(block), Some(1));
  }

  #[test]
  fn whitespace_only_text_makes_no_line_box() {
    let (doc, block, _) = page(COLUMN, "  \n  ");
    assert_eq!(doc.inline_flow(block).expect("a flow").line_count(), 0);
    assert_eq!(size(&doc, block).height, 0.0);
  }

  #[test]
  fn contents_scopes_are_walked_and_box_generating_children_are_atoms() {
    let (mut doc, block, _) = page(
      &format!(
        "{COLUMN} span {{ display: contents; }} label {{ display: contents; content: 'cc'; }}
                 view {{ display: flex; width: 30px; height: 30px; }}"
      ),
      "aa",
    );
    let span = doc.create_element("span");
    doc.append_child(block, span);
    let inner = doc.create_text_node(" bb");
    doc.append_child(span, inner);
    let label = doc.create_element("label");
    doc.append_child(block, label);
    let replaced = doc.create_text_node("never shown");
    doc.append_child(label, replaced);
    let view = doc.create_element("view");
    doc.append_child(block, view);
    doc.layout();
    let flow = doc.inline_flow(block).expect("a flow");
    assert_eq!(flow.size().width, 60.0);
    assert_eq!(flow.line_count(), 3);
    assert_eq!(size(&doc, view), Size::new(30.0, 30.0));
    let layout = doc.rounded_layout(view).expect("placed");
    assert_eq!((layout.location.x, layout.location.y), (0.0, 20.0));
  }

  fn flow_page(width: f32, css: &str) -> (Document, NodeId) {
    let mut doc = Document::new(crate::tree::document::tests::device(), "page");
    doc.register_fonts(FontBlob::from_static(AHEM));
    doc.add_stylesheet(
      &format!(
        "page {{ display: flex; flex-direction: column; align-items: flex-start;
                         width: {width}px; height: 300px; font-family: Ahem; font-size: 10px; }}
                 p {{ display: block; }}
                 span, a {{ display: inline; }}
                 view {{ display: flex; width: 20px; height: 20px; }}"
      ),
      StylesheetOrigin::UserAgent,
    );
    doc.add_stylesheet(css, StylesheetOrigin::Author);
    let p = doc.create_element("p");
    doc.append_child(doc.document_element().id(), p);
    (doc, p)
  }

  fn text(doc: &mut Document, parent: NodeId, data: &str) -> NodeId {
    let node = doc.create_text_node(data);
    doc.append_child(parent, node);
    node
  }

  fn element(doc: &mut Document, parent: NodeId, tag: &str) -> NodeId {
    let node = doc.create_element(tag);
    doc.append_child(parent, node);
    node
  }

  fn fragment_rects(doc: &Document, p: NodeId, item: u32) -> Vec<(f32, f32, f32, f32)> {
    doc
      .inline_flow(p)
      .expect("a committed flow")
      .fragments()
      .iter()
      .filter(|fragment| fragment.item == item)
      .map(|fragment| {
        (
          fragment.rect.origin.x,
          fragment.rect.origin.y,
          fragment.rect.size.width,
          fragment.rect.size.height,
        )
      })
      .collect()
  }

  #[test]
  fn a_block_container_lays_out_inline_boxes_and_atoms() {
    let (mut doc, p) = flow_page(
      300.0,
      "span { padding: 3px 5px; border-left: 2px solid red; }",
    );
    text(&mut doc, p, "aa ");
    let span = element(&mut doc, p, "span");
    text(&mut doc, span, "bb");
    text(&mut doc, p, " cc");
    let view = element(&mut doc, p, "view");
    doc.layout();

    let flow = doc.inline_flow(p).expect("a committed flow");
    let [line] = line_geometry(flow)[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (22.0, 20.0));
    assert_eq!(fragment_rects(&doc, p, 1), [(30.0, 9.0, 32.0, 16.0)]);
    assert_eq!(size(&doc, p), Size::new(112.0, 22.0));
    let placed = doc.rounded_layout(view).expect("placed");
    assert_eq!((placed.location.x, placed.location.y), (92.0, 0.0));
    assert_eq!(size(&doc, view), Size::new(20.0, 20.0));
    assert_eq!(size(&doc, span), Size::new(0.0, 0.0));
  }

  #[test]
  fn a_wrapped_box_has_one_fragment_per_line_and_a_union_for_a_rect() {
    let (mut doc, p) = flow_page(70.0, "span { padding: 0 10px; }");
    text(&mut doc, p, "aa ");
    let span = element(&mut doc, p, "span");
    text(&mut doc, span, "bb cc");
    text(&mut doc, p, " dd");
    doc.layout();
    assert_eq!(
      fragment_rects(&doc, p, 1),
      [(30.0, 0.0, 30.0, 10.0), (0.0, 10.0, 30.0, 10.0)]
    );
    let flow = doc.inline_flow(p).expect("a flow");
    let fragments: Vec<_> = flow.fragments().iter().map(|f| (f.first, f.last)).collect();
    assert_eq!(fragments, [(true, false), (false, true)]);
    doc.layout_with_relevance();
    let rect = doc.bounding_client_rect(span).expect("a rect");
    assert_eq!(
      (
        rect.origin.x,
        rect.origin.y,
        rect.size.width,
        rect.size.height
      ),
      (0.0, 0.0, 60.0, 20.0)
    );
  }

  #[test]
  fn the_geometry_apis_answer_for_a_block_container() {
    let (mut doc, p) = flow_page(300.0, "span { padding: 0 5px; }");
    let plain = text(&mut doc, p, "aa");
    let span = element(&mut doc, p, "span");
    let inner = text(&mut doc, span, "bb");
    text(&mut doc, p, "cc");
    let view = element(&mut doc, p, "view");
    let in_view = element(&mut doc, view, "view");
    assert_eq!(doc.paragraph_of(span), None, "no pass has run");
    doc.layout();

    for node in [p, plain, span, inner, view] {
      assert_eq!(doc.paragraph_of(node), Some(p), "{node:?}");
    }
    assert_eq!(doc.paragraph_of(in_view), None, "inside an atom");
    assert_eq!(doc.inline_source_range(span), Some(2..4));
    assert_eq!(doc.inline_source_range(view), Some(6..7));
    assert_eq!(doc.inline_source_range(p), None, "the paragraph itself");
    let boxes = doc.text_range_boxes(p, 2, 4).expect("in range");
    assert_eq!(
      boxes,
      [euclid::default::Rect::new(
        Point2D::new(25.0, 0.0),
        euclid::default::Size2D::new(20.0, 22.0)
      )]
    );
    let boxes = doc.text_range_boxes(p, 6, 7).expect("in range");
    assert_eq!(boxes[0].origin.x, 70.0);
    assert_eq!(boxes[0].size.width, 20.0);
    assert_eq!(doc.text_range_boxes(p, 0, 8), None, "past the source");
    assert_eq!(doc.text_range_boxes(span, 0, 1), None);
  }

  #[test]
  fn percentage_edges_resolve_against_the_containing_block_and_re_shape_on_change() {
    let (mut doc, p) = flow_page(300.0, "p { width: 200px; } span { padding-left: 5%; }");
    text(&mut doc, p, "aa");
    let span = element(&mut doc, p, "span");
    text(&mut doc, span, "bb");
    doc.layout();
    assert_eq!(fragment_rects(&doc, p, 1), [(20.0, 0.0, 30.0, 10.0)]);
    doc.set_inline_style(p, "width: 100px;");
    doc.layout();
    assert_eq!(fragment_rects(&doc, p, 1), [(20.0, 0.0, 25.0, 10.0)]);
    let before = doc.text_block_rebuilds(p).expect("a flow");
    doc.set_inline_style(span, "padding-left: 1px;");
    doc.layout();
    assert_eq!(fragment_rects(&doc, p, 1), [(20.0, 0.0, 21.0, 10.0)]);
    assert_eq!(doc.text_block_rebuilds(p), Some(before + 1));
  }

  #[test]
  fn a_text_change_inside_an_inline_box_re_lays_its_paragraph_out() {
    let (mut doc, p) = flow_page(300.0, "");
    text(&mut doc, p, "aa ");
    let span = element(&mut doc, p, "span");
    let inner = text(&mut doc, span, "bb");
    doc.layout();
    assert_eq!(size(&doc, p).width, 50.0);
    doc.set_text_node_data(inner, "bbbb");
    doc.layout();
    assert_eq!(size(&doc, p).width, 70.0);
    assert!(super::is_inline_box(doc.get(span).expect("live")));
    assert!(!super::is_inline_box(doc.get(p).expect("live")));
  }

  #[test]
  fn a_lynx_text_atom_lays_out_and_follows_its_text() {
    let (mut doc, p) = flow_page(300.0, "");
    crate::test_common::define_lynx_text(&mut doc, "text");
    text(&mut doc, p, "aa");
    let label = element(&mut doc, p, "text");
    let run = text(&mut doc, label, "bb");
    text(&mut doc, p, "cc");
    doc.layout();
    let placed = doc.rounded_layout(label).expect("placed");
    assert_eq!(
      (placed.location.x, placed.location.y, placed.size.width),
      (20.0, 0.0, 20.0)
    );
    assert_eq!(size(&doc, p), Size::new(60.0, 10.0));
    assert_eq!(doc.paragraph_of(run), Some(label));
    assert_eq!(doc.paragraph_of(label), Some(label));
    assert_eq!(
      doc.text_range_boxes(label, 0, 2).map(|boxes| boxes.len()),
      Some(1)
    );

    let builds = doc.text_block_rebuilds(label).expect("a paragraph");
    doc.set_text_node_data(run, "bbbb");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(label), Some(builds + 1));
    assert_eq!(size(&doc, label).width, 40.0);
    assert_eq!(size(&doc, p), Size::new(80.0, 10.0));

    let (mut doc, p) = flow_page(300.0, "");
    crate::test_common::define_lynx_text(&mut doc, "text");
    let span = element(&mut doc, p, "span");
    let label = element(&mut doc, span, "text");
    let run = text(&mut doc, label, "bb");
    doc.layout();
    assert_eq!(size(&doc, p).width, 20.0);
    doc.set_text_node_data(run, "bbbbb");
    doc.layout();
    assert_eq!(size(&doc, p).width, 50.0);
    assert_eq!(fragment_rects(&doc, p, 0), [(0.0, 0.0, 50.0, 10.0)]);
  }

  #[test]
  fn an_inline_element_under_a_relative_container_lays_its_own_content_out() {
    let (mut doc, _) = flow_page(
      300.0,
      "rel { display: relative; width: 200px; height: 100px; } a { padding: 0 5px; }",
    );
    let root = doc.document_element().id();
    let rel = element(&mut doc, root, "rel");
    let span = element(&mut doc, rel, "span");
    text(&mut doc, span, "aa ");
    let link = element(&mut doc, span, "a");
    text(&mut doc, link, "bb");
    doc.layout();
    assert_eq!(
      *doc
        .get(span)
        .expect("live")
        .layout_computed_style()
        .expect("styled")
        .get_display(),
      crate::layout_engine::style::Display::Inline
    );
    assert!(!super::is_inline_box(doc.get(span).expect("live")));
    assert!(super::is_inline_box(doc.get(link).expect("live")));
    assert_eq!(doc.paragraph_of(link), Some(span));
    assert_eq!(fragment_rects(&doc, span, 1), [(30.0, 0.0, 30.0, 10.0)]);
    assert_eq!(doc.text_block_size(span), Some(Size::new(60.0, 10.0)));
    let placed = doc.rounded_layout(span).expect("laid out");
    assert_eq!(
      (placed.location.x, placed.location.y, placed.size.height),
      (0.0, 0.0, 10.0)
    );
  }

  #[test]
  fn an_inline_box_s_generated_content_is_its_content() {
    let (mut doc, p) = flow_page(
      300.0,
      r"br { content: '\A'; white-space-collapse: preserve-breaks; }",
    );
    doc.add_stylesheet("br { display: inline; }", StylesheetOrigin::UserAgent);
    text(&mut doc, p, "aa");
    element(&mut doc, p, "br");
    text(&mut doc, p, "bb");
    doc.layout();
    let flow = doc.inline_flow(p).expect("a flow");
    assert_eq!(flow.line_count(), 2);
    assert_eq!(size(&doc, p), Size::new(20.0, 20.0));
  }

  fn placed_box(doc: &Document, id: NodeId) -> (f32, f32, f32, f32) {
    let layout = doc.rounded_layout(id).expect("laid out");
    (
      layout.location.x,
      layout.location.y,
      layout.size.width,
      layout.size.height,
    )
  }

  fn absolute(doc: &mut Document, parent: NodeId, css: &str) -> NodeId {
    let node = element(doc, parent, "view");
    doc.set_inline_style(
      node,
      &format!("position: absolute; width: 5px; height: 5px; {css}"),
    );
    node
  }

  #[test]
  fn an_absolute_box_s_static_position_is_its_place_in_the_line() {
    let (mut doc, p) = flow_page(300.0, "p { position: relative; width: 50px; }");
    text(&mut doc, p, "aa");
    let before_space = absolute(&mut doc, p, "");
    text(&mut doc, p, " ");
    let after_wrap = absolute(&mut doc, p, "");
    text(&mut doc, p, "bbb");
    let at_end = absolute(&mut doc, p, "");
    doc.layout();
    assert_eq!(doc.inline_flow(p).expect("a flow").line_count(), 2);
    assert_eq!(placed_box(&doc, before_space), (20.0, 0.0, 5.0, 5.0));
    assert_eq!(placed_box(&doc, after_wrap), (0.0, 10.0, 5.0, 5.0));
    assert_eq!(placed_box(&doc, at_end), (30.0, 10.0, 5.0, 5.0));
    assert_eq!(size(&doc, p), Size::new(50.0, 20.0));

    let (mut doc, p) = flow_page(300.0, "p { position: relative; padding: 3px; }");
    text(&mut doc, p, "aa");
    let inset = absolute(&mut doc, p, "right: 0; bottom: 0;");
    doc.layout();
    assert_eq!(placed_box(&doc, inset), (21.0, 11.0, 5.0, 5.0));
  }

  #[test]
  fn an_out_of_flow_box_whose_block_is_further_up_is_placed_from_its_place_in_the_line() {
    let (mut doc, p) = flow_page(300.0, "");
    text(&mut doc, p, "aa");
    let escaping = absolute(&mut doc, p, "");
    text(&mut doc, p, "bb");
    let fixed = element(&mut doc, p, "view");
    doc.set_inline_style(fixed, "position: fixed; width: 5px; height: 5px;");
    doc.layout();
    assert_eq!(placed_box(&doc, escaping), (20.0, 0.0, 5.0, 5.0));
    assert_eq!(placed_box(&doc, fixed), (40.0, 0.0, 5.0, 5.0));
    assert_eq!(size(&doc, p), Size::new(40.0, 10.0));
  }

  #[test]
  fn an_absolute_box_in_an_inline_box_takes_the_box_s_padding_box() {
    let (mut doc, p) = flow_page(
      300.0,
      "span { position: relative; border-left: 2px solid; padding: 0 3px; }",
    );
    text(&mut doc, p, "aa");
    let span = element(&mut doc, p, "span");
    text(&mut doc, span, "bb");
    let pinned = absolute(&mut doc, span, "left: 0; top: 0;");
    let flowing = absolute(&mut doc, span, "");
    doc.layout();
    assert_eq!(fragment_rects(&doc, p, 1), [(20.0, 0.0, 28.0, 10.0)]);
    assert_eq!(placed_box(&doc, pinned), (22.0, 0.0, 5.0, 5.0));
    assert_eq!(placed_box(&doc, flowing), (45.0, 0.0, 5.0, 5.0));

    let (mut doc, p) = flow_page(300.0, "p { position: relative; }");
    text(&mut doc, p, "aa");
    let span = element(&mut doc, p, "span");
    text(&mut doc, span, "bb");
    let hoisted = absolute(&mut doc, span, "");
    let pinned = absolute(&mut doc, span, "right: 0; top: 1px;");
    doc.layout();
    assert_eq!(placed_box(&doc, hoisted), (40.0, 0.0, 5.0, 5.0));
    assert_eq!(placed_box(&doc, pinned), (35.0, 1.0, 5.0, 5.0));
  }

  #[test]
  fn a_box_hoisted_out_of_an_atom_is_laid_out_by_the_block() {
    let (mut doc, p) = flow_page(300.0, "p { position: relative; }");
    text(&mut doc, p, "aa");
    let atom = element(&mut doc, p, "view");
    let escaping = absolute(&mut doc, atom, "left: 1px; top: 2px;");
    doc.layout();
    assert_eq!(placed_box(&doc, atom).0, 20.0);
    assert_eq!(placed_box(&doc, escaping), (-19.0, 2.0, 5.0, 5.0));

    let (mut doc, p) = flow_page(300.0, "page { position: relative; padding: 4px; }");
    text(&mut doc, p, "aa");
    let atom = element(&mut doc, p, "view");
    let escaping = absolute(&mut doc, atom, "left: 1px; top: 2px;");
    doc.layout();
    assert_eq!(placed_box(&doc, p).0, 4.0);
    assert_eq!(placed_box(&doc, escaping), (-23.0, -2.0, 5.0, 5.0));
  }

  #[test]
  fn a_right_to_left_block_puts_the_static_position_on_the_right_edge() {
    let (mut doc, p) = flow_page(
      300.0,
      "p { position: relative; direction: rtl; width: 100px; }",
    );
    text(&mut doc, p, "aa");
    let between = absolute(&mut doc, p, "");
    text(&mut doc, p, "bb");
    doc.layout();
    assert_eq!(placed_box(&doc, between), (75.0, 0.0, 5.0, 5.0));
  }

  #[test]
  fn over_constrained_insets_follow_the_block_or_the_inline_box_that_contains_the_box() {
    for (block, inline, own, in_block, in_inline) in [
      ("ltr", "rtl", "rtl", 10.0, 75.0),
      ("rtl", "ltr", "ltr", 175.0, 10.0),
    ] {
      let (mut doc, p) = flow_page(
        300.0,
        &format!(
          "p {{ position: relative; direction: {block}; width: 200px; }}
           span {{ position: relative; direction: {inline}; }}
           view {{ direction: {own}; left: 10px; right: 20px; top: 0; }}"
        ),
      );
      let span = element(&mut doc, p, "span");
      text(&mut doc, span, "aaaaaaaaaa");
      let inner = absolute(&mut doc, span, "");
      let outer = absolute(&mut doc, p, "");
      doc.layout();
      let start = fragment_rects(&doc, p, 0)[0].0;
      assert_eq!(placed_box(&doc, outer).0, in_block);
      assert_eq!(placed_box(&doc, inner).0 - start, in_inline);
    }
  }

  #[test]
  fn an_atom_takes_its_vertical_align() {
    let (mut doc, p) = flow_page(300.0, "view { vertical-align: 5px; }");
    text(&mut doc, p, "aa");
    let view = element(&mut doc, p, "view");
    doc.layout();
    let flow = doc.inline_flow(p).expect("a flow");
    let [line] = line_geometry(flow)[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (27.0, 25.0));
    let placed = doc.rounded_layout(view).expect("placed");
    assert_eq!((placed.location.x, placed.location.y), (20.0, 0.0));
  }

  #[test]
  fn a_measured_line_reads_a_linear_atom_s_first_baseline() {
    let (mut doc, p) = flow_page(
      300.0,
      "view { display: linear; } b { display: block; width: 20px; height: 20px; }",
    );
    text(&mut doc, p, "aa");
    let view = element(&mut doc, p, "view");
    let block = element(&mut doc, view, "b");
    text(&mut doc, block, "a");
    doc.layout();
    let [line] = line_geometry(doc.inline_flow(p).expect("a flow"))[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (20.0, 8.0));
    assert_eq!(size(&doc, p), Size::new(40.0, 20.0));
    let placed = doc.rounded_layout(view).expect("placed");
    assert_eq!((placed.location.x, placed.location.y), (20.0, 0.0));
  }

  #[test]
  fn an_atom_s_vertical_align_percentage_is_of_its_own_line_height() {
    let (mut doc, p) = flow_page(
      300.0,
      "p { line-height: 40px; } view { vertical-align: 50%; line-height: 10px; }",
    );
    text(&mut doc, p, "aa");
    element(&mut doc, p, "view");
    doc.layout();
    let [line] = line_geometry(doc.inline_flow(p).expect("a flow"))[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (42.0, 25.0));

    let (mut doc, p) = flow_page(
      300.0,
      "p { line-height: 40px; }
             view { vertical-align: 50%; line-height: normal; font-size: 20px; }",
    );
    text(&mut doc, p, "aa");
    element(&mut doc, p, "view");
    doc.layout();
    let [line] = line_geometry(doc.inline_flow(p).expect("a flow"))[..] else {
      panic!("one line expected")
    };
    assert_eq!((line.height, line.baseline), (47.0, 30.0));
  }

  #[test]
  fn an_atom_inside_an_inline_box_is_placed() {
    let (mut doc, p) = flow_page(300.0, "span { overflow: clip; padding: 0 5px; }");
    text(&mut doc, p, "aa");
    let span = element(&mut doc, p, "span");
    let view = element(&mut doc, span, "view");
    doc.layout();
    let placed = doc.rounded_layout(view).expect("placed");
    assert_eq!((placed.location.x, placed.location.y), (25.0, 0.0));
    let carrier = doc.rounded_layout(span).expect("a carrier keeps a layout");
    assert_eq!((carrier.location.x, carrier.size.width), (0.0, 0.0));
    let rect = doc.bounding_client_rect(view).expect("a rect");
    assert_eq!((rect.origin.x, rect.origin.y), (25.0, 0.0));
  }

  const WIDE: &str = "page { display: flex; flex-direction: column; align-items: flex-start;
                               width: 400px; height: 200px;
                               font-family: Ahem; font-size: 10px; }";

  fn flow_size(doc: &Document, block: NodeId) -> Size<f32> {
    doc.inline_flow(block).expect("a flow").size()
  }

  #[test]
  fn a_run_takes_its_white_space_from_computed_style() {
    for (css, width) in [
      ("", 10.0),
      ("page { white-space-collapse: preserve; }", 50.0),
      ("page { white-space: pre; }", 50.0),
    ] {
      let (doc, block, _) = page(&format!("{WIDE} {css}"), "    x");
      assert_eq!(flow_size(&doc, block).width, width, "{css:?}");
    }
  }

  #[test]
  fn a_preserved_tab_lands_on_column_eight_and_each_break_restarts_the_columns() {
    let (doc, block, _) = page(
      &format!("{WIDE} page {{ white-space: pre; }}"),
      "abc\tx\n\ty",
    );
    assert_eq!(flow_size(&doc, block), Size::new(90.0, 20.0));
  }

  #[test]
  fn preserve_breaks_still_collapses_the_spaces_around_a_break() {
    let (doc, block, _) = page(
      &format!("{WIDE} page {{ white-space-collapse: preserve-breaks; }}"),
      "  a\n  b",
    );
    assert_eq!(flow_size(&doc, block), Size::new(10.0, 20.0));
  }

  #[test]
  fn a_contents_scope_s_white_space_reaches_its_runs_alone() {
    let (mut doc, block, _) = page(
      &format!(
        "{WIDE} span {{ display: contents; }}
                 .pre {{ white-space-collapse: preserve; }}"
      ),
      "a  ",
    );
    let span = doc.create_element("span");
    doc.add_class(span, "pre");
    doc.append_child(block, span);
    let inner = doc.create_text_node("  b");
    doc.append_child(span, inner);
    doc.layout();
    assert_eq!(flow_size(&doc, block).width, 50.0);

    doc.remove_class(span, "pre");
    doc.layout();
    assert_eq!(flow_size(&doc, block).width, 30.0);
  }

  #[test]
  fn a_run_takes_its_text_security_from_computed_style() {
    let (doc, block, _) = page(
      &format!("{WIDE} page {{ -webkit-text-security: disc; }}"),
      "a  b\n",
    );
    let flow = doc.inline_flow(block).expect("a flow");
    assert_eq!(shown_text(&flow.laid_out()), "\u{2022}".repeat(5));
    assert_eq!(flow.line_count(), 1);
    assert_eq!(flow_size(&doc, block), Size::new(50.0, 10.0));
  }

  #[test]
  fn a_contents_scope_s_text_security_reaches_its_runs_alone_and_toggles() {
    let (mut doc, block, _) = page(
      &format!(
        "{WIDE} span {{ display: contents; }}
                 .masked {{ -webkit-text-security: circle; }}"
      ),
      "a  ",
    );
    let span = doc.create_element("span");
    doc.add_class(span, "masked");
    doc.append_child(block, span);
    let inner = doc.create_text_node("  b");
    doc.append_child(span, inner);
    doc.layout();
    let flow = doc.inline_flow(block).expect("a flow");
    assert_eq!(
      shown_text(&flow.laid_out()),
      format!("a {}", "\u{25E6}".repeat(3))
    );

    doc.remove_class(span, "masked");
    doc.layout();
    let flow = doc.inline_flow(block).expect("a flow");
    assert_eq!(shown_text(&flow.laid_out()), "a b");
    assert_eq!(flow_size(&doc, block).width, 30.0);
  }

  #[test]
  fn break_spaces_keeps_its_spaces_and_the_unparsed_keywords_collapse() {
    let (doc, block, _) = page(
      &format!("{WIDE} page {{ white-space-collapse: break-spaces; }}"),
      "    x",
    );
    assert_eq!(flow_size(&doc, block).width, 50.0);
    for keyword in ["preserve-spaces", "discard"] {
      let (doc, block, _) = page(
        &format!("{WIDE} page {{ white-space-collapse: {keyword}; }}"),
        "    x",
      );
      assert_eq!(flow_size(&doc, block).width, 10.0, "{keyword}");
    }
  }

  const CARD: &str = "card { display: flex; }";

  fn card(doc: &mut Document, parent: NodeId, class: &str, content: &str) -> NodeId {
    let node = element(doc, parent, "card");
    if !class.is_empty() {
      doc.set_classes(node, class);
    }
    text(doc, node, content);
    node
  }

  #[test]
  fn a_wide_auto_width_atom_shrinks_to_the_line_and_wraps_its_own_content() {
    let (mut doc, p) = flow_page(300.0, "p { width: 100px; }");
    doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
    text(&mut doc, p, "x ");
    let wide = card(&mut doc, p, "", "aaaa bbbb cccc dddd");
    doc.layout();
    assert_eq!(size(&doc, wide), Size::new(100.0, 20.0));
    let placed = doc.rounded_layout(wide).expect("placed");
    assert_eq!((placed.location.x, placed.location.y), (0.0, 10.0));
    assert_eq!(size(&doc, p), Size::new(100.0, 30.0));
  }

  #[test]
  fn a_probe_at_another_width_hands_the_atoms_back_their_committed_sizes() {
    use crate::layout_engine::tree::{AvailableSpace, LayoutInput, LayoutTree, RequestedAxis};

    let (mut doc, p) = flow_page(100.0, "");
    doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
    text(&mut doc, p, "x ");
    let wide = card(&mut doc, p, "", "aaaa bbbb cccc dddd");
    doc.layout();
    let flow = doc.inline_flow(p).expect("a flow");
    let atoms = flow.atoms().to_vec();
    let lines = line_geometry(flow);
    let shaped_lines = flow.display().lines().count();
    assert_eq!(size(&doc, wide), Size::new(100.0, 20.0));

    let slot = doc.live_slot(p);
    let (tree, state) = doc.layout_parts();
    tree.compute_layout(
      state,
      slot,
      LayoutInput::measure(
        Size::NONE,
        Size::NONE,
        Size::new(AvailableSpace::Definite(45.0), AvailableSpace::MaxContent),
        RequestedAxis::Both,
      ),
    );
    assert!(doc.text_block_is_probe_dirty(p));

    doc.layout_state_mut().restore_probed_text();
    assert!(!doc.text_block_is_probe_dirty(p));
    let flow = doc.inline_flow(p).expect("a flow");
    assert_eq!(flow.atoms(), atoms.as_slice());
    assert_eq!(line_geometry(flow), lines);
    assert_eq!(flow.display().lines().count(), shaped_lines);
    doc.layout();
    let rect = doc.bounding_client_rect(wide).expect("a rect");
    assert_eq!(
      (rect.origin.y, rect.size.width),
      (10.0, 100.0),
      "the card is where the commit put it, at its committed width"
    );
  }

  #[test]
  fn a_narrow_auto_width_atom_stays_at_its_max_content_width() {
    let (mut doc, p) = flow_page(300.0, "p { width: 100px; }");
    doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
    text(&mut doc, p, "x");
    let narrow = card(&mut doc, p, "", "ab");
    text(&mut doc, p, "y");
    doc.layout();
    assert_eq!(size(&doc, narrow), Size::new(20.0, 10.0));
    let placed = doc.rounded_layout(narrow).expect("placed");
    assert_eq!(placed.location.x, 10.0);
    let (mut doc, p) = flow_page(300.0, "p { width: 30px; }");
    doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
    let wide = card(&mut doc, p, "", "aaaa bbbb");
    doc.layout();
    assert_eq!(size(&doc, wide), Size::new(40.0, 20.0));
  }

  #[test]
  fn an_atom_s_percentage_and_min_max_widths_resolve_against_the_block() {
    let (mut doc, p) = flow_page(
      400.0,
      "p { width: 200px; }
             card.half { width: 50%; }
             card.capped { max-width: 60px; }
             card.floored { min-width: 80px; }",
    );
    doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
    let half = card(&mut doc, p, "half", "ab");
    let capped = card(&mut doc, p, "capped", "aaaa bbbb cccc");
    let floored = card(&mut doc, p, "floored", "ab");
    doc.layout();
    assert_eq!(size(&doc, half).width, 100.0);
    assert_eq!(size(&doc, capped), Size::new(60.0, 30.0));
    assert_eq!(size(&doc, floored).width, 80.0);
  }

  #[test]
  fn a_relative_atom_keeps_its_place_on_the_line_and_moves_from_it() {
    let (mut doc, p) = flow_page(
      300.0,
      "p { width: 200px; }
             view.moved { position: relative; left: 5px; top: 3px; }
             view.percent { position: relative; left: 10%; right: 4px; }
             view.raised { position: relative; right: 4px; bottom: 2px; }",
    );
    text(&mut doc, p, "aa");
    let moved = element(&mut doc, p, "view");
    doc.set_classes(moved, "moved");
    text(&mut doc, p, "bb");
    let percent = element(&mut doc, p, "view");
    doc.set_classes(percent, "percent");
    text(&mut doc, p, "cc");
    let raised = element(&mut doc, p, "view");
    doc.set_classes(raised, "raised");
    doc.layout();
    let at = |id| {
      let layout = doc.rounded_layout(id).expect("placed");
      (layout.location.x, layout.location.y)
    };
    assert_eq!(at(moved), (25.0, 3.0));
    assert_eq!(at(percent), (80.0, 0.0));
    assert_eq!(at(raised), (96.0, -2.0));
    assert_eq!(size(&doc, p), Size::new(200.0, 22.0));

    doc.layout_with_relevance();
    let rect = doc.bounding_client_rect(moved).expect("a rect");
    assert_eq!((rect.origin.x, rect.origin.y), (25.0, 3.0));
  }

  #[test]
  fn a_block_s_intrinsic_widths_take_its_atoms_intrinsic_widths() {
    for (page, block, atom) in [
      (300.0, Size::new(100.0, 10.0), Size::new(90.0, 10.0)),
      (30.0, Size::new(40.0, 30.0), Size::new(40.0, 20.0)),
    ] {
      let (mut doc, p) = flow_page(page, "");
      doc.add_stylesheet(CARD, StylesheetOrigin::UserAgent);
      text(&mut doc, p, "x");
      let wide = card(&mut doc, p, "", "aaaa bbbb");
      doc.layout();
      assert_eq!(size(&doc, p), block, "page {page}");
      assert_eq!(size(&doc, wide), atom, "page {page}");
    }
  }

  #[test]
  fn pure_resize_skips_inline_flow_refresh_unless_inline_box_insets_depend_on_basis() {
    let (mut doc, p) = flow_page(400.0, "");
    doc.add_stylesheet(
      "wrap { display: flex; flex-direction: column; align-items: stretch; width: 200px; }
             p { display: block; }
             span.fixed { display: inline; padding-left: 10px; }
             span.pct { display: inline; padding-left: 10%; }",
      StylesheetOrigin::Author,
    );
    let root = doc.document_element().id();
    let wrap = element(&mut doc, root, "wrap");
    doc.insert_before(wrap, p, None);
    let fixed = element(&mut doc, p, "span");
    doc.set_classes(fixed, "fixed");
    text(&mut doc, fixed, "aaaa bbbb cccc");

    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(0));
    assert_eq!(doc.inline_flow(p).expect("a flow").line_count(), 1);
    let flow_store = doc
      .layout_state()
      .text_store(doc.slot(p).unwrap())
      .and_then(crate::layout::paragraph::TextStore::as_flow)
      .unwrap();
    assert!(!flow_store.basis_sensitive_insets);
    assert_eq!(flow_store.verified_basis, Some(200.0_f32.to_bits()));

    doc.set_inline_style(wrap, "width: 70px;");
    doc.flush_styles_with_damage_sink(&mut |_, _| {});
    assert!(
      !doc
        .layout_state()
        .text_store(doc.slot(p).unwrap())
        .and_then(crate::layout::paragraph::TextStore::as_flow)
        .unwrap()
        .dirty
    );
    doc.layout();
    assert_eq!(doc.inline_flow(p).expect("a flow").line_count(), 3);
    assert_eq!(doc.text_block_rebuilds(p), Some(0));
    let flow_store = doc
      .layout_state()
      .text_store(doc.slot(p).unwrap())
      .and_then(crate::layout::paragraph::TextStore::as_flow)
      .unwrap();
    assert_eq!(flow_store.verified_basis, Some(200.0_f32.to_bits()));

    doc.set_classes(fixed, "pct");
    doc.set_inline_style(wrap, "width: 100px;");
    doc.flush_styles_with_damage_sink(&mut |_, _| {});
    assert!(
      doc
        .layout_state()
        .text_store(doc.slot(p).unwrap())
        .and_then(crate::layout::paragraph::TextStore::as_flow)
        .unwrap()
        .dirty
    );
    doc.layout();
    let flow_store = doc
      .layout_state()
      .text_store(doc.slot(p).unwrap())
      .and_then(crate::layout::paragraph::TextStore::as_flow)
      .unwrap();
    assert!(!flow_store.dirty);
    assert!(flow_store.basis_sensitive_insets);
    assert_eq!(flow_store.verified_basis, Some(100.0_f32.to_bits()));
    assert_eq!(flow_store.insets[0].padding.left, 10.0);

    doc.set_inline_style(wrap, "width: 200px;");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(1));
    let flow_store = doc
      .layout_state()
      .text_store(doc.slot(p).unwrap())
      .and_then(crate::layout::paragraph::TextStore::as_flow)
      .unwrap();
    assert_eq!(flow_store.verified_basis, Some(200.0_f32.to_bits()));
    assert_eq!(flow_store.insets[0].padding.left, 20.0);
  }

  #[test]
  fn inline_flow_refresh_detects_text_style_dom_and_font_mutations() {
    let (mut doc, p) = flow_page(400.0, "p { width: 80px; } span { display: inline; }");
    let span = element(&mut doc, p, "span");
    let run = text(&mut doc, span, "aaaa bbbb");

    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(0));

    doc.set_inline_style(span, "padding-left: 10px;");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(1));
    assert_eq!(
      doc
        .layout_state()
        .text_store(doc.slot(p).unwrap())
        .and_then(crate::layout::paragraph::TextStore::as_flow)
        .unwrap()
        .insets[0]
        .padding
        .left,
      10.0
    );

    doc.set_inline_style(span, "padding-left: 10px; font-size: 20px;");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(2));

    doc.set_inline_style(
      span,
      "padding-left: 10px; font-size: 20px; color: rgb(255, 0, 0);",
    );
    doc.set_inline_style(p, "width: 90px;");
    doc.flush_styles_with_damage_sink(&mut |_, _| {});
    assert!(
      doc
        .layout_state()
        .text_store(doc.slot(p).unwrap())
        .and_then(crate::layout::paragraph::TextStore::as_flow)
        .unwrap()
        .dirty
    );
    doc.layout();
    assert!(
      !doc
        .layout_state()
        .text_store(doc.slot(p).unwrap())
        .and_then(crate::layout::paragraph::TextStore::as_flow)
        .unwrap()
        .dirty
    );

    doc.set_text_node_data(run, "aaaa bbbb cccc");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(3));

    let extra = text(&mut doc, span, " dddd");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(4));
    doc.remove_element(extra);
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(5));

    doc.add_stylesheet(
      "@font-face { font-family: CustomFlowAhem; src: url(\"app:///ahem.ttf\"); }
             .custom { font-family: CustomFlowAhem; }",
      StylesheetOrigin::Author,
    );
    let custom = doc.create_element("p");
    doc.set_classes(custom, "custom");
    doc.append_child(doc.document_element().id(), custom);
    text(&mut doc, custom, "cccc");
    doc.layout();
    assert_eq!(
      doc.text_block_rebuilds(p),
      Some(0),
      "a sheet declaring a face relayouts all text once"
    );
    let requests = doc.take_font_face_requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].family, "CustomFlowAhem");
    doc.set_text_node_data(run, "aaaa cccc");
    doc.layout();
    assert_eq!(doc.text_block_rebuilds(p), Some(1));
    let generation = doc.layout_state().text_context_generation();

    assert_eq!(
      doc.register_font_face(requests[0].id, FontBlob::from_static(AHEM)),
      1
    );
    assert_ne!(doc.layout_state().text_context_generation(), generation);
    assert_eq!(doc.layout_cache_is_empty(p), Some(false));
    assert_eq!(doc.layout_cache_is_empty(custom), Some(true));
    doc.layout();
    assert_eq!(
      doc.text_block_rebuilds(p),
      Some(1),
      "a paragraph that never waited for the face keeps its shaping"
    );
    assert_eq!(doc.text_block_rebuilds(custom), Some(0));
    assert_eq!(doc.take_font_face_requests(), []);
  }

  fn requesting_page(locale: &str) -> (Document, NodeId) {
    let (mut doc, p) = flow_page(400.0, "");
    let mut context = crate::layout_engine::text::TextContext::new();
    assert_eq!(context.register_fonts(FontBlob::from_static(AHEM)), 1);
    assert!(context.set_locale(locale));
    context.request_fallbacks();
    doc.layout_state_mut().text_context = Some(Box::new(context));
    doc.invalidate_layout_all();
    (doc, p)
  }

  fn fallback_requests(doc: &mut Document) -> Vec<(Vec<String>, bool, Option<String>)> {
    doc
      .take_fallback_font_requests()
      .iter()
      .map(|request| {
        (
          request.scripts().map(str::to_owned).collect(),
          request.bold(),
          request.locale().map(str::to_owned),
        )
      })
      .collect()
  }

  #[test]
  fn a_fallback_answer_relayouts_only_the_paragraphs_that_missed_its_scripts() {
    const ROBOTO: &[u8] = include_bytes!("../../tests/fixtures/Roboto-Regular.ttf");
    let (mut doc, latin) = requesting_page("uk");
    text(&mut doc, latin, "aaaa");
    let page = doc.document_element().id();
    let cyrillic = element(&mut doc, page, "p");
    text(&mut doc, cyrillic, "бв");
    let thai = element(&mut doc, page, "p");
    text(&mut doc, thai, "กข");
    doc.layout();
    let width = |doc: &Document, p| doc.inline_flow(p).expect("a flow").size().width;
    let missing = width(&doc, cyrillic);
    let thai_width = width(&doc, thai);

    assert_eq!(doc.take_font_face_requests(), []);
    let requests = doc.take_fallback_font_requests();
    assert_eq!(requests.len(), 1, "one request per weight class");
    assert_eq!(requests[0].scripts().collect::<Vec<_>>(), ["Cyrl", "Thai"]);
    assert!(!requests[0].bold());
    assert_eq!(requests[0].locale(), Some("uk"));
    let generation = doc.layout_state().text_context_generation();

    assert_eq!(
      doc.answer_fallback_fonts(&requests[0], vec![FontBlob::from_static(ROBOTO)]),
      1
    );
    assert_ne!(doc.layout_state().text_context_generation(), generation);
    assert_eq!(doc.layout_cache_is_empty(latin), Some(false));
    assert_eq!(doc.layout_cache_is_empty(cyrillic), Some(true));
    assert_eq!(
      doc.layout_cache_is_empty(thai),
      Some(true),
      "one answer wakes the waiters of every script it closes"
    );
    doc.layout();
    assert_eq!(
      doc.text_block_rebuilds(latin),
      Some(0),
      "a paragraph that missed nothing keeps its shaping"
    );
    assert!(
      (width(&doc, cyrillic) - missing).abs() > 1.0,
      "the answered font sets the Cyrillic text"
    );
    assert_eq!(width(&doc, thai), thai_width);
    assert_eq!(fallback_requests(&mut doc), []);
  }

  #[test]
  fn han_and_kana_in_one_paragraph_ask_once_per_weight() {
    let (mut doc, p) = requesting_page("ja");
    text(&mut doc, p, "今日はひらがな");
    let bold = element(&mut doc, p, "span");
    doc.set_inline_style(bold, "font-weight: 700;");
    text(&mut doc, bold, "明日");
    doc.layout();

    let requests = doc.take_fallback_font_requests();
    let ja = Some("ja".to_owned());
    assert_eq!(
      requests
        .iter()
        .map(|request| (
          request.scripts().map(str::to_owned).collect::<Vec<_>>(),
          request.bold(),
          request.locale().map(str::to_owned)
        ))
        .collect::<Vec<_>>(),
      [
        (
          vec!["Hani".to_owned(), "Hira".to_owned()],
          false,
          ja.clone()
        ),
        (vec!["Hani".to_owned()], true, ja),
      ]
    );

    for request in &requests {
      assert_eq!(doc.answer_fallback_fonts(request, Vec::new()), 0);
    }
    assert_eq!(
      doc.layout_cache_is_empty(p),
      Some(false),
      "an empty answer relayouts nothing"
    );
    doc.set_text_node_data(
      doc
        .get(p)
        .expect("the paragraph")
        .first_child()
        .expect("its text")
        .id(),
      "明日はかたかな",
    );
    doc.layout();
    assert_eq!(
      fallback_requests(&mut doc),
      [],
      "answered scripts are not asked again"
    );
  }

  const EMOJI: &[u8] = include_bytes!("../../tests/fixtures/NotoColorEmoji-Subset.ttf");

  #[test]
  fn an_emoji_request_names_its_characters_and_its_answer_relayouts_the_waiters() {
    let (mut doc, latin) = requesting_page("en");
    text(&mut doc, latin, "aaaa");
    let page = doc.document_element().id();
    let emoji = element(&mut doc, page, "p");
    text(&mut doc, emoji, "a\u{2705}");
    let bold = element(&mut doc, page, "p");
    doc.set_inline_style(bold, "font-weight: 700;");
    text(&mut doc, bold, "\u{1F440}");
    doc.layout();
    let width = |doc: &Document, p| doc.inline_flow(p).expect("a flow").size().width;
    let missing = width(&doc, emoji);

    let requests = doc.take_fallback_font_requests();
    assert_eq!(requests.len(), 1, "one emoji request whatever the weight");
    assert!(requests[0].is_emoji());
    assert_eq!(requests[0].scripts().collect::<Vec<_>>(), ["Zsye"]);
    assert!(!requests[0].bold());
    assert_eq!(requests[0].characters(), "\u{2705}\u{1F440}");
    assert_eq!(requests[0].locale(), Some("en"));

    assert_eq!(
      doc.answer_fallback_fonts(&requests[0], vec![FontBlob::from_static(EMOJI)]),
      1
    );
    assert_eq!(doc.layout_cache_is_empty(latin), Some(false));
    assert_eq!(doc.layout_cache_is_empty(emoji), Some(true));
    assert_eq!(doc.layout_cache_is_empty(bold), Some(true));
    doc.layout();
    assert_eq!(
      doc.text_block_rebuilds(latin),
      Some(0),
      "a paragraph that missed no emoji keeps its shaping"
    );
    assert!(
      (width(&doc, emoji) - missing).abs() > 1.0,
      "the answered font sets the emoji"
    );
    assert_eq!(fallback_requests(&mut doc), []);
  }

  #[test]
  fn an_empty_emoji_answer_relayouts_the_waiters_and_asks_again_for_the_rest() {
    let (mut doc, first) = requesting_page("en");
    text(&mut doc, first, "\u{2705}");
    doc.layout();
    let asked = doc.take_fallback_font_requests();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].characters(), "\u{2705}");

    let page = doc.document_element().id();
    let second = element(&mut doc, page, "p");
    text(&mut doc, second, "\u{1F440}");
    doc.layout();
    let held = doc.take_fallback_font_requests();
    assert_eq!(held.len(), 1);
    assert_eq!(held[0].characters(), "\u{1F440}");

    assert_eq!(doc.answer_fallback_fonts(&asked[0], Vec::new()), 0);
    assert_eq!(
      doc.layout_cache_is_empty(first),
      Some(true),
      "an empty emoji answer still wakes its waiters"
    );
    assert_eq!(doc.layout_cache_is_empty(second), Some(true));
    doc.layout();
    let again = doc.take_fallback_font_requests();
    assert_eq!(
      again
        .iter()
        .map(crate::style::font_face::FallbackFontRequest::characters)
        .collect::<Vec<_>>(),
      ["\u{1F440}"],
      "the answered character is final and the other pending one is asked again"
    );
  }
}

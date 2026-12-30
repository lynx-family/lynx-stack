// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Where the boundaries of non-atomic inline boxes go among the characters.
//!
//! CSS 2.2 §10.3.1, §8.3 and §8.4 with `box-decoration-break: slice`
//! (css-break-3 §5.4, the only value the engine has): the start edge sits on
//! the box's first fragment and the end edge on its last. An edge never
//! creates a soft wrap opportunity: a line breaks at a box boundary as if no
//! boundary were there (css-text-3 §5.1).
//!
//! White-space processing marks each boundary at the byte it has among the
//! kept characters. The boundary lands there, except that:
//!
//! - a start edge follows the collapsible space it was found in, when that space is kept, so the
//!   space stays outside the box;
//! - an end edge sits before the collapsible space its box ends with, so the space still hangs at a
//!   soft wrap, and is drawn after the edge;
//! - a box whose content ends with a forced break ends before the break, as Blink's does.
//!
//! Edges follow the logical, not the visual, start and end of a box.

use super::{InlineBoxOpen, InlineFlowItem};
use crate::layout_engine::text::measured::{
  Content, Edge, EdgeSide, OBJECT_LEN, is_mandatory_break, small,
};
use crate::layout_engine::text::paragraph::content::{MarkerAt, MarkerPlaces, NormalizedBlock};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) struct Landing {
  pub(super) byte: u32,
  pub(super) edges_before: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SpanAt {
  pub(super) item: u32,
  pub(super) parent: Option<u32>,
  pub(super) start: Landing,
  pub(super) end: Landing,
}

#[derive(Debug, Default)]
pub(in crate::layout_engine::text) struct BoxPlaces {
  pub(super) spans: Vec<SpanAt>,
  pub(super) item_span: Vec<Option<u32>>,
}

#[derive(Debug, Clone, Copy)]
enum Event {
  Marker(u32),
  Atom(u32),
}

#[derive(Debug, Clone, Copy)]
struct Marker {
  span: u32,
  open: bool,
  byte: u32,
  pending: Option<u32>,
  slots_before: u32,
}

#[derive(Debug, Clone)]
struct SpanRecord {
  item: u32,
  parent: Option<u32>,
  open: u32,
}

struct Boundaries {
  spans: Vec<SpanRecord>,
  markers: Vec<Marker>,
  pending_emitted: Vec<bool>,
  item_span: Vec<Option<u32>>,
}

impl Boundaries {
  fn of(places: MarkerPlaces, items: &[InlineFlowItem<'_>]) -> Self {
    let mut spans: Vec<SpanRecord> = Vec::new();
    let mut markers: Vec<Marker> = Vec::new();
    let mut open: Vec<u32> = Vec::new();
    let mut item_span = Vec::with_capacity(items.len());
    let mut found = places.markers.iter();
    let boundary = |found: &mut core::slice::Iter<'_, MarkerAt>,
                    span: u32,
                    opening: bool,
                    markers: &mut Vec<Marker>| {
      let at = found.next().expect("one marker per box boundary");
      debug_assert!(
        !opening
          || items
            .get(at.item as usize)
            .is_some_and(|item| matches!(item, InlineFlowItem::Open(_))),
        "an opening boundary is an `Open` item's marker",
      );
      markers.push(Marker {
        span,
        open: opening,
        byte: at.byte,
        pending: at.space,
        slots_before: at.atoms_before,
      });
      small(markers.len() - 1)
    };
    for (index, item) in items.iter().enumerate() {
      let item_index = small(index);
      match item {
        InlineFlowItem::Open(_) => {
          let span = small(spans.len());
          let marker = boundary(&mut found, span, true, &mut markers);
          spans.push(SpanRecord {
            item: item_index,
            parent: open.last().copied(),
            open: marker,
          });
          open.push(span);
          item_span.push(Some(span));
        }
        InlineFlowItem::Close => {
          let Some(span) = open.pop() else {
            debug_assert!(false, "a close item matches an open one");
            found.next();
            item_span.push(None);
            continue;
          };
          boundary(&mut found, span, false, &mut markers);
          item_span.push(Some(span));
        }
        InlineFlowItem::Run(_) | InlineFlowItem::Atom(_) => {
          item_span.push(open.last().copied());
        }
      }
    }
    while let Some(span) = open.pop() {
      boundary(&mut found, span, false, &mut markers);
    }
    Self {
      spans,
      markers,
      pending_emitted: places.space_kept,
      item_span,
    }
  }
}

fn landing(boundaries: &Boundaries, text: &str, atoms: &[u32], index: usize) -> u32 {
  let markers = &boundaries.markers;
  let marker = markers[index];
  let after_space = u32::from(
    marker
      .pending
      .is_some_and(|id| boundaries.pending_emitted[id as usize]),
  );
  if marker.open {
    return marker.byte + after_space;
  }
  let open = boundaries.spans[marker.span as usize].open as usize;
  let opened = markers[open];
  if marker.pending.is_some() && opened.pending == marker.pending {
    return marker.byte + after_space;
  }
  let last_atom = (marker.slots_before as usize)
    .checked_sub(1)
    .map(|slot| atoms[slot]);
  match before_forced_break(text, marker.byte) {
    Some(byte)
      if landing(boundaries, text, atoms, open) <= byte
        && last_atom.is_none_or(|atom| atom <= byte)
        && markers[..index]
          .iter()
          .rev()
          .take_while(|earlier| earlier.byte > byte)
          .all(|earlier| !earlier.open) =>
    {
      byte
    }
    _ => marker.byte,
  }
}

fn before_forced_break(text: &str, end: u32) -> Option<u32> {
  let before = &text[..end as usize];
  let last = before.chars().next_back()?;
  if !is_mandatory_break(last) {
    return None;
  }
  let mut start = before.len() - last.len_utf8();
  if last == '\n' && before[..start].ends_with('\r') {
    start -= 1;
  }
  Some(small(start))
}

pub(in crate::layout_engine::text) fn place_edges(
  content: &mut Content,
  block: &NormalizedBlock,
  places: MarkerPlaces,
  items: &[InlineFlowItem<'_>],
) -> BoxPlaces {
  let boxes: Vec<&InlineBoxOpen<'_>> = items
    .iter()
    .filter_map(|item| match item {
      InlineFlowItem::Open(open) => Some(open),
      _ => None,
    })
    .collect();
  if boxes.is_empty() {
    return BoxPlaces::default();
  }
  let boundaries = Boundaries::of(places, items);
  let mut spans: Vec<SpanAt> = boundaries
    .spans
    .iter()
    .map(|record| SpanAt {
      item: record.item,
      parent: record.parent,
      start: Landing::default(),
      end: Landing::default(),
    })
    .collect();
  let mut atoms_before = 0;
  for (byte, event) in events_in_order(&boundaries, block) {
    let marker = match event {
      Event::Marker(marker) => boundaries.markers[marker as usize],
      Event::Atom(slot) => {
        atoms_before = slot + 1;
        continue;
      }
    };
    let landing = Landing {
      byte: byte + OBJECT_LEN * atoms_before,
      edges_before: small(content.edges.len()),
    };
    let edges = &boxes[marker.span as usize].edges;
    let span = &mut spans[marker.span as usize];
    let (side, has, width) = if marker.open {
      span.start = landing;
      (EdgeSide::Start, edges.has_start(), edges.start())
    } else {
      span.end = landing;
      (EdgeSide::End, edges.has_end(), edges.end())
    };
    if has {
      content.edges.push(Edge {
        byte,
        atoms_before,
        side,
        direction: boxes[marker.span as usize].direction,
        width,
        span: marker.span,
      });
    }
  }
  BoxPlaces {
    spans,
    item_span: boundaries.item_span,
  }
}

fn events_in_order(boundaries: &Boundaries, block: &NormalizedBlock) -> Vec<(u32, Event)> {
  let atoms: Vec<u32> = block.boxes.iter().map(|entry| entry.byte).collect();
  let mut events: Vec<(u32, u32, u8, u32, Event)> = boundaries
    .markers
    .iter()
    .enumerate()
    .map(|(index, marker)| {
      let event = small(index);
      (
        landing(boundaries, &block.text, &atoms, index),
        marker.slots_before,
        0,
        event,
        Event::Marker(event),
      )
    })
    .chain(block.boxes.iter().enumerate().map(|(slot, entry)| {
      let slot = small(slot);
      (entry.byte, slot, 1, 0, Event::Atom(slot))
    }))
    .collect();
  events.sort_by_key(|&(byte, slots, kind, index, _)| (byte, slots, kind, index));
  events
    .into_iter()
    .map(|(byte, _, _, _, event)| (byte, event))
    .collect()
}

#[cfg(test)]
mod tests {
  use super::super::{InlineAtom, InlineRun, lay_in};
  use super::*;
  use crate::layout_engine::text::inline::InlineEdges;
  use crate::layout_engine::text::paragraph::{
    BreakStyle, Direction, RunStyle, TextSecurity, TextWrap, VerticalAlign, WhiteSpaceCollapse,
  };

  fn run<'src>(style: &'src RunStyle, text: &'src str) -> InlineFlowItem<'src> {
    run_with(style, text, WhiteSpaceCollapse::Collapse)
  }

  fn run_with<'src>(
    style: &'src RunStyle,
    text: &'src str,
    white_space: WhiteSpaceCollapse,
  ) -> InlineFlowItem<'src> {
    InlineFlowItem::Run(InlineRun {
      text,
      style,
      white_space,
      text_security: TextSecurity::None,
      breaking: BreakStyle::default(),
    })
  }

  fn open(style: &RunStyle, start: f32, end: f32) -> InlineFlowItem<'_> {
    InlineFlowItem::Open(InlineBoxOpen {
      style,
      direction: Direction::Ltr,
      edges: InlineEdges {
        start_inset: start,
        end_inset: end,
        ..InlineEdges::default()
      },
    })
  }

  const fn atom() -> InlineFlowItem<'static> {
    InlineFlowItem::Atom(InlineAtom {
      vertical_align: VerticalAlign::Baseline,
      text_wrap: TextWrap::Wrap,
    })
  }

  const CLOSE: InlineFlowItem<'static> = InlineFlowItem::Close;

  struct Placed {
    shown: String,
    spans: Vec<(u32, EdgeSide)>,
    places: BoxPlaces,
    block: NormalizedBlock,
  }

  fn placed(items: &[InlineFlowItem<'_>]) -> Placed {
    let (block, content, boxes) = lay_in(items);
    let mut shown = String::new();
    let mut edges = content.edges.iter().peekable();
    let mut atoms = block.boxes.iter().zip(1..).peekable();
    let text = block.text.as_str();
    for (byte, character) in text
      .char_indices()
      .map(|(byte, character)| (byte, Some(character)))
      .chain([(text.len(), None)])
    {
      let byte = small(byte);
      let mut atoms_before = small(block.boxes.iter().filter(|atom| atom.byte < byte).count());
      loop {
        while let Some(edge) =
          edges.next_if(|edge| edge.byte == byte && edge.atoms_before == atoms_before)
        {
          shown.push(match edge.side {
            EdgeSide::Start => '<',
            EdgeSide::End => '>',
          });
        }
        let Some((_, count)) = atoms.next_if(|(atom, _)| atom.byte == byte) else {
          break;
        };
        shown.push('#');
        atoms_before = count;
      }
      shown.extend(character);
    }
    assert!(edges.next().is_none(), "an edge at no place: {shown}");
    Placed {
      shown,
      spans: content
        .edges
        .iter()
        .map(|edge| (edge.span, edge.side))
        .collect(),
      places: boxes.places,
      block,
    }
  }

  fn shown(items: &[InlineFlowItem<'_>]) -> String {
    placed(items).shown
  }

  #[test]
  fn an_edge_stands_beside_the_text_and_counts_no_unit() {
    let style = RunStyle::default();
    let items = [
      run(&style, "aa "),
      open(&style, 5.0, 0.0),
      run(&style, "bb"),
      CLOSE,
      run(&style, " cc"),
    ];
    let placed = placed(&items);
    assert_eq!(placed.shown, "aa <bb cc");
    assert_eq!(placed.spans, [(0, EdgeSide::Start)]);
    assert_eq!(placed.block.text, "aa bb cc");
    assert_eq!(placed.block.map.source_len(), 8);
    assert_eq!(placed.block.item_units[1], 3..3);
    assert_eq!(placed.block.item_units[3], 5..5);
    assert_eq!(
      placed.places.item_span,
      [None, Some(0), Some(0), Some(0), None]
    );
    let span = &placed.places.spans[0];
    assert_eq!((span.start.byte, span.end.byte), (3, 5));
  }

  #[test]
  fn the_space_that_survives_collapsing_keeps_its_side_of_the_edge() {
    let style = RunStyle::default();
    let outside = [
      run(&style, "foo "),
      open(&style, 5.0, 0.0),
      run(&style, " bar"),
      CLOSE,
    ];
    assert_eq!(shown(&outside), "foo <bar");
    let inside = [
      run(&style, "foo"),
      open(&style, 5.0, 0.0),
      run(&style, " bar"),
      CLOSE,
    ];
    assert_eq!(shown(&inside), "foo< bar");
  }

  #[test]
  fn an_end_edge_stays_before_the_collapsible_space_its_box_ends_with() {
    let style = RunStyle::default();
    let trailing = [
      open(&style, 0.0, 5.0),
      run(&style, "bar "),
      CLOSE,
      run(&style, "baz"),
    ];
    let trailing = placed(&trailing);
    assert_eq!(trailing.shown, "bar> baz");
    assert_eq!(trailing.block.item_units[1], 0..4);
    let after = [
      open(&style, 0.0, 5.0),
      run(&style, "bar"),
      CLOSE,
      run(&style, " baz"),
    ];
    assert_eq!(shown(&after), "bar> baz");
  }

  #[test]
  fn an_end_edge_stays_before_the_forced_break_its_box_ends_with() {
    let style = RunStyle::default();
    let preserved = |text| run_with(&style, text, WhiteSpaceCollapse::Preserve);
    let ended = [
      open(&style, 0.0, 5.0),
      preserved("ab\n"),
      CLOSE,
      run(&style, "cd"),
    ];
    let ended = placed(&ended);
    assert_eq!(ended.shown, "ab>\ncd");
    assert_eq!(ended.block.item_units[1], 0..3);
    let nested = placed(&[
      open(&style, 0.0, 5.0),
      open(&style, 0.0, 5.0),
      preserved("ab\n"),
      CLOSE,
      CLOSE,
    ]);
    assert_eq!(nested.shown, "ab>>\n");
    assert_eq!(nested.spans, [(1, EdgeSide::End), (0, EdgeSide::End)]);
    let empty_after = placed(&[
      open(&style, 0.0, 5.0),
      preserved("ab\n"),
      open(&style, 2.0, 2.0),
      CLOSE,
      CLOSE,
    ]);
    assert_eq!(empty_after.shown, "ab\n<>>");
    assert_eq!(
      empty_after.spans,
      [(1, EdgeSide::Start), (1, EdgeSide::End), (0, EdgeSide::End)]
    );
    let atom_after = [open(&style, 0.0, 5.0), preserved("ab\n"), atom(), CLOSE];
    assert_eq!(shown(&atom_after), "ab\n#>");
    let opened_after = [
      preserved("ab\n"),
      open(&style, 0.0, 5.0),
      run(&style, "cd"),
      CLOSE,
    ];
    assert_eq!(shown(&opened_after), "ab\ncd>");
  }

  #[test]
  fn edges_meeting_at_one_place_keep_the_order_of_their_boxes() {
    let style = RunStyle::default();
    let siblings = [
      open(&style, 3.0, 3.0),
      run(&style, "x"),
      CLOSE,
      open(&style, 3.0, 3.0),
      run(&style, "y"),
      CLOSE,
    ];
    assert_eq!(shown(&siblings), "<x><y>");
    let nested = placed(&[
      open(&style, 3.0, 3.0),
      open(&style, 2.0, 2.0),
      run(&style, "x"),
      CLOSE,
      CLOSE,
    ]);
    assert_eq!(nested.shown, "<<x>>");
    assert_eq!(
      nested.spans,
      [
        (0, EdgeSide::Start),
        (1, EdgeSide::Start),
        (1, EdgeSide::End),
        (0, EdgeSide::End)
      ]
    );
    assert_eq!(nested.places.spans[1].parent, Some(0));
  }

  #[test]
  fn an_empty_box_has_both_its_edges_at_one_place() {
    let style = RunStyle::default();
    let items = [
      run(&style, "a"),
      open(&style, 2.0, 3.0),
      CLOSE,
      run(&style, "b"),
    ];
    assert_eq!(shown(&items), "a<>b");
    let bare = placed(&[
      run(&style, "a"),
      open(&style, 0.0, 0.0),
      CLOSE,
      run(&style, "b"),
    ]);
    assert_eq!(bare.shown, "ab");
    let span = &bare.places.spans[0];
    assert_eq!((span.start.byte, span.end.byte), (1, 1));
  }

  #[test]
  fn edges_stand_on_both_sides_of_an_atomic_box() {
    let style = RunStyle::default();
    let items = [
      run(&style, "a"),
      open(&style, 5.0, 7.0),
      atom(),
      CLOSE,
      run(&style, "b"),
    ];
    assert_eq!(shown(&items), "a<#>b");
  }

  #[test]
  fn a_segment_break_between_cjk_characters_is_removed_across_a_boundary() {
    let style = RunStyle::default();
    let items = [
      run(&style, "中"),
      open(&style, 1.0, 1.0),
      run(&style, "\n文"),
      CLOSE,
    ];
    assert_eq!(shown(&items), "中<文>");
  }
}

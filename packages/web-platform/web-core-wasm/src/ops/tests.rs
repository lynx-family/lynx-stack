// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Round trips, interning, the skip rule, malformed buffers, and the fixture
//! that pins the byte layout the TypeScript reader is tested against.

use web_core_engine::link::scroll::{
  CaptureAxes, ScrollAction, ScrollArea, ScrollAxes, ScrollCapture, ScrollCommand, ScrollContainer,
  ScrollData, SnapPoint, SnapTable,
};
use web_core_engine::link::{Size2D, Vector2D};

use super::{
  DecodeError, Edges, FINISH_FIRST_SCREEN, FieldBasis, HEADER_WORDS, Kind, Layout, LineEnd, NONE,
  Op, OpReader, OpWriter, PictureRequest, Placement, ScrollOp, Section, dump, opcode,
};
use crate::ops::animation::{Effect, Keyframe, Timeline, Timing, Track};
use crate::ops::scroll::{Frame, Sticky};

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/ops-v5.bin");
const FIXTURE_DUMP: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/ops-v5.txt");

fn layout() -> Layout {
  Layout {
    x: 10.5,
    y: -4.0,
    width: 200.0,
    height: 120.25,
    padding: Edges {
      top: 1.0,
      right: 2.0,
      bottom: 3.0,
      left: 4.0,
    },
    border: Edges {
      top: 5.0,
      right: 6.0,
      bottom: 7.0,
      left: 8.0,
    },
  }
}

const LOOSE: &str = "Hello wörld\n";
const LINE_ENDS: [LineEnd; 2] = [
  LineEnd {
    at: 5,
    held: 1,
    breaks: true,
  },
  LineEnd {
    at: 11,
    held: 0,
    breaks: false,
  },
];

const FIXED: Placement = Placement {
  fixed: true,
  contained: false,
  scroll_extent: Some((300.0, 960.5)),
};

const CONTAINED: [Placement; 2] = [
  Placement {
    fixed: false,
    contained: true,
    scroll_extent: None,
  },
  Placement {
    fixed: true,
    contained: true,
    scroll_extent: Some((300.0, 960.5)),
  },
];

fn scroll_ops() -> [ScrollOp; 9] {
  let to = Vector2D::new(-1.5, 100.25);
  let area = ScrollArea {
    scrollport: Size2D::new(100.0, 60.5),
    scroll_size: Size2D::new(300.0, 960.5),
    user_scrollable: ScrollAxes { x: true, y: true },
    chains: ScrollAxes { x: false, y: true },
    circular: ScrollAxes { x: true, y: false },
    capture: CaptureAxes {
      x: ScrollCapture::Auto,
      y: ScrollCapture::NearestForward,
    },
  };
  let point = |min, max, stop| SnapPoint { min, max, stop };
  let container = |data| ScrollContainer {
    id: 1,
    data,
    offset: Vector2D::new(12.0, 0.25),
  };
  let command = |number, action| {
    ScrollOp::Command(ScrollCommand {
      number,
      id: 1,
      action,
    })
  };
  [
    ScrollOp::SetContainer {
      claimed: ScrollAxes { x: true, y: false },
      container: container(ScrollData::default()),
    },
    ScrollOp::SetContainer {
      claimed: ScrollAxes { x: true, y: true },
      container: container(ScrollData {
        area,
        x: Some(SnapTable {
          points: vec![point(0.0, 0.0, false), point(100.0, 150.5, true)],
          period: Some(300.0),
          mandatory: true,
        }),
        y: Some(SnapTable::default()),
      }),
    },
    command(1, ScrollAction::Shift { by: to }),
    command(2, ScrollAction::Place { to }),
    command(
      3,
      ScrollAction::Glide {
        to,
        yields_to_pointer: true,
        keeps_speed: false,
      },
    ),
    command(
      4,
      ScrollAction::Glide {
        to,
        yields_to_pointer: false,
        keeps_speed: true,
      },
    ),
    command(
      5,
      ScrollAction::AutoScroll {
        rate: -60.0,
        horizontal: true,
        stop_at_edge: true,
      },
    ),
    ScrollOp::SetSticky {
      id: 2,
      sticky: Sticky {
        insets: [Some(0.0), None, None, Some(-5.0)],
        frame: Frame {
          x: 1.0,
          y: 2.0,
          width: 3.0,
          height: 4.0,
        },
        containing: Frame {
          x: 5.0,
          y: 6.0,
          width: 7.0,
          height: 800.5,
        },
      },
    },
    ScrollOp::ClearSticky { id: 2 },
  ]
}

const BASIS: FieldBasis = FieldBasis {
  version: 7,
  seen: 9,
};

fn animations() -> Vec<Effect<'static>> {
  let keyframe = |offset, value| Keyframe {
    offset,
    easing: "linear",
    value,
  };
  let fade = Track {
    property: "opacity",
    keyframes: vec![keyframe(0.0, "0"), keyframe(1.0, "1")],
  };
  let turn = Track {
    property: "transform",
    keyframes: vec![keyframe(0.25, "none"), keyframe(0.5, "rotateY(45deg)")],
  };
  let timing = Timing {
    duration: None,
    delay: 0.0,
    iterations: 1.0,
    direction: "normal",
    fill: "both",
    easing: "linear",
  };
  let clock = Timing {
    duration: Some(1000.0),
    delay: -250.5,
    iterations: f64::INFINITY,
    ..timing
  };
  let effect = |timeline, timing, tracks| Effect {
    timeline,
    timing,
    tracks,
  };
  vec![
    effect(
      Timeline::Scroll {
        source: 0,
        axis: "y",
        range: ["normal", "50%"],
      },
      timing,
      vec![fade.clone()],
    ),
    effect(
      Timeline::View {
        subject: 1,
        axis: "x",
        inset: [0.0, 12.5],
        range: ["entry 0%", "cover 100%"],
      },
      timing,
      vec![fade.clone(), turn.clone()],
    ),
    effect(
      Timeline::Running {
        start_time: 1_234_567.125,
      },
      clock,
      vec![turn],
    ),
    effect(Timeline::Held { local_time: 500.0 }, clock, vec![fade]),
  ]
}

fn every_op(writer: &mut OpWriter) -> Vec<u8> {
  writer.create(0, Kind::Box);
  writer.create(1, Kind::Box);
  writer.create(2, Kind::Text);
  writer.create(3, Kind::Inline);
  writer.set_inline(3, 2);
  writer.set_root(0);
  writer.insert(0, 1, None);
  writer.insert(0, 2, Some(1));
  writer.remove(0, 2);
  writer.set_attribute(1, "id", "main");
  writer.remove_attribute(1, "id");
  writer.set_style(1, "background-color", "rgb(255, 0, 0)");
  writer.remove_style(1, "background-color");
  writer.set_layout(1, &layout(), Placement::default());
  writer.set_layout(2, &layout(), FIXED);
  writer
    .set_text(2)
    .line(14.0, 18.75)
    .run(0.0, 30.5, "Hello ", "font: 16px serif")
    .within(18.75, None)
    .run(30.5, 20.0, "wörld", "font: 16px serif; color: red")
    .within(17.5, Some(3))
    .line(34.0, 20.0)
    .run(0.0, 12.0, "✓", "font: 16px serif");
  drop(writer.set_text(1));
  writer.enable_event(1, "tap");
  writer.disable_event(1, "tap");
  writer.create(4, Kind::LineControl);
  writer.insert(NONE, 4, None);
  writer.enable_event(NONE, "keydown");
  writer.disable_event(NONE, "keydown");
  writer.remove(NONE, 4);
  for op in scroll_ops() {
    writer.scroll(&op);
  }
  writer.load_picture(
    "a.png",
    PictureRequest {
      crossorigin: Some("anonymous"),
      ..PictureRequest::default()
    },
  );
  writer.load_picture(
    "svg-content:1",
    PictureRequest {
      markup: Some("<svg/>"),
      ..PictureRequest::default()
    },
  );
  writer.set_picture(1, Some("a.png"));
  writer.set_picture(1, None);
  writer.set_parameter(1, "html", Some("<p>"));
  writer.set_parameter(1, "html", None);
  writer.forget_picture("svg-content:1");
  writer.set_field_value(4, BASIS, "wörld", &(1..3));
  writer.set_field_selection(4, BASIS, &(0..5));
  writer.set_field_focus(4, true);
  writer.set_animations(1, &animations());
  writer.set_animations(1, &[]);
  for placement in CONTAINED {
    writer.set_layout(1, &layout(), placement);
  }
  writer.set_loose_text(2, LOOSE, &LINE_ENDS);
  writer.set_loose_text(2, "", &[]);
  writer.destroy(3);
  writer.destroy(2);
  writer.finish(FINISH_FIRST_SCREEN)
}

fn ops(buffer: &[u8]) -> Vec<String> {
  dump(buffer).lines().skip(1).map(str::to_owned).collect()
}

#[test]
#[expect(clippy::too_many_lines, reason = "one case per op")]
#[expect(clippy::float_cmp, reason = "the expected values are exact")]
fn every_op_round_trips() {
  let buffer = every_op(&mut OpWriter::new());
  let reader = OpReader::new(&buffer).unwrap();
  let decoded: Vec<Op<'_>> = reader.ops().collect::<Result<_, _>>().unwrap();
  assert_eq!(decoded.len(), 52);
  assert_eq!(
    decoded[0],
    Op::Create {
      id: 0,
      kind: Kind::Box
    }
  );
  assert_eq!(decoded[4], Op::SetInline { id: 3, parent: 2 });
  assert_eq!(decoded[5], Op::SetRoot { id: 0 });
  assert_eq!(
    decoded[6],
    Op::Insert {
      parent: 0,
      child: 1,
      before: None
    }
  );
  assert_eq!(
    decoded[7],
    Op::Insert {
      parent: 0,
      child: 2,
      before: Some(1)
    }
  );
  assert_eq!(
    decoded[8],
    Op::Remove {
      parent: 0,
      child: 2
    }
  );
  assert_eq!(
    decoded[9],
    Op::SetAttribute {
      id: 1,
      name: "id",
      value: "main"
    }
  );
  assert_eq!(decoded[10], Op::RemoveAttribute { id: 1, name: "id" });
  assert_eq!(
    decoded[11],
    Op::SetStyle {
      id: 1,
      property: "background-color",
      value: "rgb(255, 0, 0)"
    }
  );
  assert_eq!(
    decoded[12],
    Op::RemoveStyle {
      id: 1,
      property: "background-color"
    }
  );
  assert_eq!(
    decoded[13],
    Op::SetLayout {
      id: 1,
      layout: layout(),
      placement: Placement::default()
    }
  );
  assert_eq!(
    decoded[14],
    Op::SetLayout {
      id: 2,
      layout: layout(),
      placement: FIXED
    }
  );
  let Op::SetText { id, lines } = decoded[15].clone() else {
    panic!("{:?}", decoded[15]);
  };
  assert_eq!(id, 2);
  let lines: Vec<_> = lines.collect();
  assert_eq!(lines.len(), 2);
  assert_eq!(lines[0].baseline, 14.0);
  assert_eq!(
    [lines[0].height, lines[1].height],
    [Some(18.75), Some(20.0)]
  );
  let runs: Vec<_> = lines[0].runs.clone().collect();
  assert_eq!(runs[1].text, "wörld");
  assert_eq!(runs[1].x, 30.5);
  assert_eq!(
    (runs[1].content_height, runs[1].inline),
    (Some(17.5), Some(3))
  );
  let Op::SetText { id: 1, lines } = decoded[16].clone() else {
    panic!("{:?}", decoded[16]);
  };
  assert!(lines.is_empty());
  assert_eq!(decoded[17], Op::EnableEvent { id: 1, name: "tap" });
  assert_eq!(decoded[18], Op::DisableEvent { id: 1, name: "tap" });
  assert_eq!(
    decoded[20],
    Op::Insert {
      parent: NONE,
      child: 4,
      before: None
    }
  );
  for (op, scroll) in decoded[24..33].iter().zip(scroll_ops()) {
    assert_eq!(*op, Op::Scroll(scroll));
  }
  assert_eq!(
    decoded[33],
    Op::LoadPicture {
      source: "a.png",
      request: PictureRequest {
        crossorigin: Some("anonymous"),
        ..PictureRequest::default()
      }
    }
  );
  assert_eq!(
    decoded[35],
    Op::SetPicture {
      id: 1,
      source: Some("a.png")
    }
  );
  assert_eq!(
    decoded[38],
    Op::SetParameter {
      id: 1,
      name: "html",
      value: None
    }
  );
  assert_eq!(
    decoded[39],
    Op::ForgetPicture {
      source: "svg-content:1"
    }
  );
  assert_eq!(
    decoded[40],
    Op::SetFieldValue {
      id: 4,
      basis: BASIS,
      value: "wörld",
      selection: 1..3
    }
  );
  assert_eq!(
    decoded[41],
    Op::SetFieldSelection {
      id: 4,
      basis: BASIS,
      selection: 0..5
    }
  );
  assert_eq!(
    decoded[42],
    Op::SetFieldFocus {
      id: 4,
      focused: true
    }
  );
  let [set, ended] = [animations(), Vec::new()];
  assert_eq!(
    decoded[43],
    Op::SetAnimations {
      id: 1,
      effects: set
    }
  );
  assert_eq!(
    decoded[44],
    Op::SetAnimations {
      id: 1,
      effects: ended
    }
  );
  for (op, placement) in decoded[45..47].iter().zip(CONTAINED) {
    assert_eq!(
      *op,
      Op::SetLayout {
        id: 1,
        layout: layout(),
        placement
      }
    );
  }
  let looses = [(LOOSE, LINE_ENDS.to_vec()), ("", Vec::new())];
  for (op, (text, ends)) in decoded[47..49].iter().zip(looses) {
    assert_eq!(*op, Op::SetLooseText { id: 2, text, ends });
  }
  assert_eq!(decoded[50], Op::Destroy { id: 2 });
  assert_eq!(decoded[51], Op::Finish { flags: 1 });
}

#[test]
fn a_kind_is_the_number_the_table_gives_it() {
  for (number, kind) in (0..).zip(Kind::ALL) {
    assert_eq!(kind as u32, number);
  }
  let mut writer = OpWriter::new();
  writer.create(1, Kind::Frame);
  let mut w = words(&writer.finish(0));
  w[HEADER_WORDS + 2] = 99;
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  assert!(matches!(
    reader.ops().next(),
    Some(Err(DecodeError::MalformedOp {
      opcode: opcode::CREATE,
      ..
    }))
  ));
}

#[test]
fn strings_are_stored_once_per_flush() {
  let mut writer = OpWriter::new();
  for id in 0..100 {
    writer.set_style(id, "color", "red");
  }
  let buffer = writer.finish(0);
  let reader = OpReader::new(&buffer).unwrap();
  assert_eq!(reader.strings(), &["color", "red"]);

  writer.enable_event(0, "red");
  let buffer = writer.finish(0);
  assert_eq!(OpReader::new(&buffer).unwrap().strings(), &["red"]);
}

#[test]
fn interning_survives_table_growth() {
  let mut writer = OpWriter::new();
  let names: Vec<String> = (0..500).map(|n| format!("name-{n}")).collect();
  for (id, name) in (0..).zip(&names) {
    writer.enable_event(id, name);
  }
  for (id, name) in (0..).zip(&names) {
    writer.enable_event(id, name);
  }
  let buffer = writer.finish(0);
  let reader = OpReader::new(&buffer).unwrap();
  assert_eq!(reader.strings().len(), 500);
  for (op, (id, name)) in reader.ops().skip(500).zip((0..).zip(&names)) {
    assert_eq!(op.unwrap(), Op::EnableEvent { id, name });
  }
}

#[test]
fn sequence_advances_and_wraps() {
  let mut writer = OpWriter::new();
  for expected in 0..3 {
    let buffer = writer.finish(0);
    assert_eq!(OpReader::new(&buffer).unwrap().sequence(), expected);
  }
  assert_eq!(writer.sequence(), 3);
  let mut writer = OpWriter::new();
  writer.sequence = u32::MAX;
  let buffer = writer.finish(0);
  assert_eq!(OpReader::new(&buffer).unwrap().sequence(), u32::MAX);
  assert_eq!(writer.sequence(), 0);
}

fn words(buffer: &[u8]) -> Vec<u32> {
  buffer
    .as_chunks::<4>()
    .0
    .iter()
    .map(|c| u32::from_le_bytes(*c))
    .collect()
}

fn bytes(words: &[u32]) -> Vec<u8> {
  words.iter().flat_map(|w| w.to_le_bytes()).collect()
}

#[test]
fn unknown_opcodes_are_skipped() {
  let mut writer = OpWriter::new();
  writer.destroy(7);
  let buffer = writer.finish(0);
  let mut w = words(&buffer);
  let unknown = [0xC8 | (3 << 8), 1, 2, 3];
  w.splice(HEADER_WORDS..HEADER_WORDS, unknown);
  w[3] += 4;
  assert_eq!(ops(&bytes(&w)), ["destroy 7", "finish 0"]);
}

#[test]
fn known_ops_ignore_trailing_operands() {
  let mut w = words(&OpWriter::new().finish(0));
  w.splice(
    HEADER_WORDS..HEADER_WORDS,
    [u32::from(opcode::DESTROY) | (2 << 8), 9, 99],
  );
  w[3] += 3;
  assert_eq!(ops(&bytes(&w)), ["destroy 9", "finish 0"]);
}

#[test]
fn a_loose_text_with_a_missing_line_end_or_string_is_an_error() {
  let mut writer = OpWriter::new();
  writer.set_loose_text(2, LOOSE, &LINE_ENDS);
  let good = words(&writer.finish(0));
  let first = |edit: &dyn Fn(&mut [u32])| {
    let mut words = good.clone();
    edit(&mut words[HEADER_WORDS..]);
    let buffer = bytes(&words);
    let reader = OpReader::new(&buffer).expect("whole sections");
    reader.ops().next().expect("an op").err()
  };
  assert_eq!(first(&|_| {}), None);
  let malformed = DecodeError::MalformedOp {
    opcode: opcode::SET_LOOSE_TEXT,
    offset: 0,
  };
  assert_eq!(first(&|ops| ops[3] = 3), Some(malformed));
  let missing = DecodeError::StringOutOfRange {
    opcode: opcode::SET_LOOSE_TEXT,
    offset: 0,
    index: 9,
  };
  assert_eq!(first(&|ops| ops[2] = 9), Some(missing));
}

#[test]
fn set_text_without_line_heights_is_read() {
  let mut writer = OpWriter::new();
  writer.set_text(1).line(1.0, 2.0).run(0.0, 1.0, "a", "");
  let mut w = words(&writer.finish(0));
  w[HEADER_WORDS] -= 3 << 8;
  w[HEADER_WORDS + 9] = 0xC8 | (2 << 8);
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  let Some(Ok(Op::SetText { lines, .. })) = reader.ops().next() else {
    panic!("a SetText without line heights is read");
  };
  let lines: Vec<_> = lines.collect();
  assert_eq!((lines[0].baseline, lines[0].height), (1.0, None));
  let runs: Vec<_> = lines[0].runs.clone().collect();
  assert_eq!((runs.len(), runs[0].content_height), (1, None));
}

#[test]
fn malformed_buffers_are_errors() {
  let mut writer = OpWriter::new();
  writer.enable_event(1, "view");
  let good = writer.finish(0);
  let error = |buffer: &[u8]| OpReader::new(buffer).err();

  assert_eq!(
    error(&good[..20]),
    Some(DecodeError::Truncated(Section::Header))
  );
  let mut w = words(&good);
  w[0] = 0;
  assert_eq!(error(&bytes(&w)), Some(DecodeError::BadMagic(0)));
  let mut w = words(&good);
  w[1] = 1;
  assert_eq!(error(&bytes(&w)), Some(DecodeError::BadVersion(1)));
  let mut w = words(&good);
  w[3] = 1000;
  assert_eq!(
    error(&bytes(&w)),
    Some(DecodeError::Truncated(Section::Ops))
  );
  let mut w = words(&good);
  w[4] = 1000;
  assert_eq!(
    error(&bytes(&w)),
    Some(DecodeError::Truncated(Section::StringIndex))
  );
  let mut w = words(&good);
  w[5] = 1000;
  assert_eq!(
    error(&bytes(&w)),
    Some(DecodeError::Truncated(Section::Utf8))
  );
  let mut long = good.clone();
  long.extend_from_slice(&[0; 4]);
  assert_eq!(error(&long), Some(DecodeError::TrailingBytes));

  let index = HEADER_WORDS + words(&good)[3] as usize;
  let mut w = words(&good);
  w[index + 1] = 5;
  assert_eq!(
    error(&bytes(&w)),
    Some(DecodeError::StringBounds { index: 0 })
  );
  let mut b = good.clone();
  b[(index + 2) * 4] = 0xFF;
  assert_eq!(error(&b), Some(DecodeError::InvalidUtf8 { index: 0 }));

  let mut w = words(&good);
  w[HEADER_WORDS + 2] = 7;
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  assert_eq!(
    reader.ops().next(),
    Some(Err(DecodeError::StringOutOfRange {
      opcode: opcode::ENABLE_EVENT,
      offset: 0,
      index: 7
    }))
  );

  let mut w = words(&good);
  w[HEADER_WORDS] = u32::from(opcode::ENABLE_EVENT) | (1 << 8);
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  let all: Vec<_> = reader.ops().collect();
  assert_eq!(
    all[0],
    Err(DecodeError::MalformedOp {
      opcode: opcode::ENABLE_EVENT,
      offset: 0
    })
  );
  assert_eq!(all.len(), 1);

  let mut w = words(&good);
  w[HEADER_WORDS] = u32::from(opcode::ENABLE_EVENT) | (40 << 8);
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  assert_eq!(
    reader.ops().next(),
    Some(Err(DecodeError::TruncatedOp { offset: 0 }))
  );

  let mut text = OpWriter::new();
  text.set_text(1).line(1.0, 2.0).run(0.0, 1.0, "a", "");
  let good_text = text.finish(0);

  let mut w = words(&good_text);
  w[HEADER_WORDS + 2] = 4;
  let reader_bytes = bytes(&w);
  let reader = OpReader::new(&reader_bytes).unwrap();
  assert!(matches!(
    reader.ops().next(),
    Some(Err(DecodeError::MalformedOp {
      opcode: opcode::SET_TEXT,
      ..
    }))
  ));
}

#[test]
fn fixture_matches_writer() {
  let buffer = every_op(&mut OpWriter::new());
  let text = dump(&buffer);
  if std::env::var_os("WEB_CORE_WASM_UPDATE_FIXTURES").is_some() {
    std::fs::write(FIXTURE, &buffer).unwrap();
    std::fs::write(FIXTURE_DUMP, &text).unwrap();
  }
  assert_eq!(
    std::fs::read(FIXTURE).unwrap(),
    buffer,
    "rerun with WEB_CORE_WASM_UPDATE_FIXTURES=1"
  );
  assert_eq!(std::fs::read_to_string(FIXTURE_DUMP).unwrap(), text);
}

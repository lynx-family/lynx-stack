// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! `SetText`: lines and runs of a text host with nested inline text and an
//! inline box, re-sent when the paragraph reflows and when a run's colour
//! changes without a reflow; the font of a run or a host, and the faces of the
//! card's `@font-face` rules.

use web_core_engine::link::NodeId;
use web_core_engine::link::event::ListenerKinds;
use web_core_engine::lynx::{ComponentDetail, ComponentEvent};

use super::{Page, ROOT, TestDocument as _};
use crate::engine::{RunOffset, Viewport};

const CSS: &str = "page { display: flex; flex-direction: column; align-items: flex-start; }
text { font-family: Ahem; font-size: 10px; color: rgb(0, 0, 0); }
inline-text { font-size: 20px; color: rgb(255, 0, 0); }
.inline { width: 6px; height: 6px; }";

fn page() -> Page {
  Page::new(CSS)
}

fn text_ops(dump: &str) -> Vec<&str> {
  dump
    .lines()
    .filter(|line| line.starts_with("set-text"))
    .collect()
}

const PLAIN: &str = "font-family: Ahem; font-size: 10px; font-weight: 400; font-stretch: 100%; \
                     font-style: normal; color: rgb(0, 0, 0)";
const RED: &str = "font-family: Ahem; font-size: 20px; font-weight: 400; font-stretch: 100%; \
                   font-style: normal; color: rgb(255, 0, 0)";

#[test]
fn an_adopted_selection_is_in_offsets_of_the_source() {
  let mut page = page();
  let host = page.el(ROOT, "text", "");
  page
    .engine
    .document_mut()
    .set_attribute(host, "text-selection", "true");
  page.text(host, "ab");
  page.el(host, "view", "width: 6px; height: 6px");
  let nested = page.el(host, "inline-text", "font-size: 10px");
  page.text(nested, "efgh");
  page.text(host, "cd");
  page.flush();
  for node in [host, nested] {
    page
      .engine
      .open_listener(node, "selectionchange", ListenerKinds::from_bits(1));
  }
  let id = page.engine.wire_id(host).expect("a number");
  let select = |page: &mut Page, ends: Option<[(usize, u32); 2]>| {
    let ends = ends.map(|ends| (id, ends.map(|(run, offset)| RunOffset { run, offset })));
    page.engine.adopt_selection(ends);
    let events = page.engine.components().events.take();
    events
      .into_iter()
      .filter_map(|event| match event {
        ComponentEvent::Detailed {
          node,
          detail: ComponentDetail::TextSelection { range, forward },
          ..
        } => Some((node, range, forward)),
        _ => None,
      })
      .collect::<Vec<_>>()
  };
  assert_eq!(
    select(&mut page, Some([(0, 1), (2, 1)])),
    [(host, Some(1..7), true)],
    "the box counts for nothing"
  );
  assert_eq!(
    select(&mut page, Some([(1, 3), (1, 0)])),
    [(host, Some(2..5), false), (nested, Some(0..3), false)]
  );
  assert_eq!(select(&mut page, Some([(1, 3), (1, 0)])), []);
  let mut none = select(&mut page, None);
  none.sort_by_key(|(node, ..)| *node != host);
  assert_eq!(none, [(host, None, true), (nested, None, true)]);
  assert_eq!(select(&mut page, Some([(9, 0), (0, 1)])), [], "no such run");
}

#[test]
fn a_wrapped_paragraph_with_inline_text_and_an_inline_box() {
  let mut page = page();
  let text = page.el(
    ROOT,
    "text",
    "width: 60px; padding: 2px; border: 1px solid black",
  );
  page.text(text, "aa bb ");
  let inline = page.el(text, "inline-text", "");
  page.text(inline, "cc");
  let boxed = page.el(text, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(boxed, "class", "inline");
  let dump = page.flush().expect("the first screen");
  assert_eq!(
        text_ops(&dump),
        [format!(
            "set-text 1 | baseline=10 height=10 [x=2 w=60 \"aa bb \" style={PLAIN:?} content=10 in=none] | baseline=28 height=20 [x=2 w=40 \"cc\" style={RED:?} content=20 in=3]"
        )
        .as_str()]
    );
  assert!(dump.contains("create 2 box"), "{dump}");
  assert!(dump.contains("insert 1 2 before=none"), "{dump}");
}

#[test]
fn a_reflow_and_a_colour_change_send_the_text_again() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  let words = page.text(text, "aa");
  let inline = page.el(text, "inline-text", "");
  page.text(inline, "b");
  page.flush();

  page.engine.document_mut().set_text_node_data(words, "aaa");
  let dump = page.flush().expect("the paragraph reflowed");
  assert_eq!(text_ops(&dump).len(), 1, "{dump}");
  assert!(dump.contains("\"aaa\""), "{dump}");

  page
    .engine
    .document_mut()
    .write_style(inline, "color: rgb(0, 0, 255)");
  let dump = page.flush().expect("a run changed colour");
  let ops = text_ops(&dump);
  assert_eq!(ops.len(), 1, "{dump}");
  assert!(ops[0].contains("color: rgb(0, 0, 255)"), "{dump}");

  page
    .engine
    .document_mut()
    .write_style(inline, "color: rgb(0, 0, 255)");
  page.expect("none");
}

#[test]
fn a_listener_on_inline_text_names_the_inline_element_of_its_run() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  let inline = page.el(text, "inline-text", "");
  page.text(inline, "x");
  page
    .engine
    .document_mut()
    .add_listener(inline, "tap", ListenerKinds::from_bits(1));
  let dump = page.flush().expect("the first screen");
  let wire = page
    .engine
    .wire_id(inline)
    .expect("an inline element has a number");
  assert!(dump.contains(&format!("content=20 in={wire}")), "{dump}");
  assert!(
    dump.contains(&format!("enable-event {wire} \"tap\"")),
    "{dump}"
  );
  assert!(dump.contains(&format!("set-inline {wire} 1")), "{dump}");
  assert_eq!(page.engine.node_of(wire), Some(inline));
}

fn targets(page: &Page, text: NodeId) -> Vec<(String, NodeId)> {
  let wire = page.engine.wire_id(text).expect("a number");
  let node = &page.model.nodes[&wire];
  let loose = node.loose.iter().map(|(text, _)| (text.clone(), None));
  let runs = node.text.iter().flat_map(|(_, runs)| runs);
  loose
    .chain(runs.map(|run| (run.2.clone(), run.4)))
    .map(|(characters, inline)| {
      let target = inline.map_or(text, |inline| page.engine.node_of(inline).expect("live"));
      (characters, target)
    })
    .collect()
}

#[test]
fn the_target_of_a_run_is_the_text_element_around_it_and_never_a_raw_text() {
  for (style, strict) in [("", false), ("color: linear-gradient(red, blue)", true)] {
    let mut page = page();
    let plain = page.el(ROOT, "text", style);
    let of_plain = raw(&mut page, plain, "ab", "");
    let own = page.el(ROOT, "text", style);
    page.engine.document_mut().set_attribute(own, "text", "ab");
    page.flush().expect("the first screen");
    for text in [plain, own] {
      assert_eq!(characters(&page, text).is_none(), strict);
      assert_eq!(targets(&page, text), [("ab".to_owned(), text)]);
    }
    assert_eq!(
      page.engine.wire_id(of_plain),
      None,
      "a raw-text is not sent"
    );
  }
}

#[test]
fn the_target_of_a_run_in_an_inline_element_is_the_innermost_one() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 45px");
  raw(&mut page, text, "a ", "");
  let nested = page.el(text, "text", "");
  raw(&mut page, nested, "bb cc ", "");
  let inner = page.el(nested, "inline-text", "");
  raw(&mut page, inner, "d", "");
  let cut = page.el(ROOT, "text", "width: 60px; text-overflow: ellipsis");
  page
    .engine
    .document_mut()
    .set_attribute(cut, "text-maxline", "1");
  raw(&mut page, cut, "aa bb cc dd", "");
  let truncation = page.el(cut, "inline-truncation", "");
  let more = page.el(truncation, "text", "");
  raw(&mut page, more, "x", "");
  page.flush().expect("the first screen");
  let of = |text| {
    targets(&page, text)
      .into_iter()
      .map(|(characters, target)| (characters.trim_end().to_owned(), target))
      .collect::<Vec<_>>()
  };
  let run = |characters: &str, target| (characters.to_owned(), target);
  assert_eq!(
    of(text),
    [
      run("a", text),
      run("bb", nested),
      run("cc", nested),
      run("d", inner)
    ],
    "a nested text over two lines, and one in it"
  );
  assert_eq!(of(cut), [run("aa", cut), run("x", more)]);
}

#[test]
fn a_shrink_to_fit_box_at_a_fractional_ratio_keeps_its_text_on_one_line() {
  let mut page = Page::in_viewport(
    Viewport {
      width: 393.0,
      height: 727.0,
      snap_ratio: 2.75,
      auto_height: true,
    },
    "",
  );
  let view = page.el(ROOT, "view", "");
  let text = page.el(view, "text", "font-size: 40.3px");
  page.text(text, "hello world");
  let boxed = page.el(text, "view", "padding: 10px; border: 1px solid red");
  let sub = page.el(boxed, "text", "font-size: 30.7px");
  page.text(sub, "sub text");
  let dump = page.flush().expect("the first screen");
  assert!(dump.contains("\"sub text\""), "{dump}");
}

#[test]
fn a_gradient_color_is_one_background_shared_by_the_runs() {
  let mut page = page();
  let text = page.el(
    ROOT,
    "text",
    "width: 40px; padding: 2px; color: linear-gradient(red, blue)",
  );
  page.text(text, "aaa bbb");
  let dump = page.flush().expect("the first screen");
  let shared = "color: transparent; background: linear-gradient(rgb(255, 0, 0), \
                  rgb(0, 0, 255)) ";
  let clip = "no-repeat; -webkit-background-clip: text; background-clip: text";
  for offset in ["-2px -2px", "-2px -12px"] {
    assert!(
      dump.contains(&format!("{shared}{offset} / 40px 24px {clip}")),
      "{offset}: {dump}"
    );
  }

  page
    .engine
    .document_mut()
    .write_style(text, "width: 40px; padding: 2px; color: rgb(0, 0, 0)");
  let dump = page.flush().expect("a colour change");
  assert!(!dump.contains("background"), "{dump}");
}

#[test]
fn pointer_events_none_of_an_inline_element_is_stated_by_its_runs() {
  let mut page = page();
  let text = page.el(ROOT, "text", "pointer-events: none");
  page.text(text, "a");
  let inline = page.el(text, "inline-text", "pointer-events: auto");
  page.text(inline, "b");
  let dump = page.flush().expect("the first screen");
  let runs: Vec<bool> = text_ops(&dump)[0]
    .split("w=")
    .skip(1)
    .map(|run| run.contains("pointer-events: none"))
    .collect();
  assert_eq!(runs, [false, false], "{dump}");
  assert!(
    dump.contains("set-style 1 \"pointer-events\" \"none\""),
    "the run of the host inherits it: {dump}"
  );

  page
    .engine
    .document_mut()
    .write_style(text, "pointer-events: auto");
  let dump = page.flush().expect("a change of the value alone");
  assert_eq!(text_ops(&dump).len(), 0, "{dump}");

  let of_inline = page.engine.document_mut();
  of_inline.write_style(inline, "pointer-events: none");
  let dump = page.flush().expect("the inline element takes no pointer");
  let ops = text_ops(&dump);
  let (host, nested) = ops[0].split_once("\"b\"").expect("a run each");
  assert!(!host.contains("pointer-events"), "{dump}");
  assert!(nested.contains("pointer-events: none"), "{dump}");
}

#[test]
fn the_pointer_events_of_a_raw_text_do_not_count_in_an_inline_element() {
  for (of_nested, of_raw, stated) in [("none", "auto", true), ("auto", "none", false)] {
    let mut page = page();
    let text = page.el(ROOT, "text", "");
    let nested = page.el(text, "text", &format!("pointer-events: {of_nested}"));
    raw(&mut page, nested, "a", &format!("pointer-events: {of_raw}"));
    let dump = page.flush().expect("the first screen");
    let op = text_ops(&dump)[0];
    assert_eq!(op.contains("pointer-events: none"), stated, "{dump}");
  }
}

#[test]
fn a_change_of_an_inline_elements_pointer_events_alone_sends_its_text_again() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  let nested = page.el(text, "text", "pointer-events: auto");
  raw(&mut page, nested, "a", "pointer-events: auto");
  page.flush().expect("the first screen");
  for (value, stated) in [("none", true), ("auto", false)] {
    page
      .engine
      .document_mut()
      .write_style(nested, &format!("pointer-events: {value}"));
    let dump = page.flush().expect("another value");
    let ops = text_ops(&dump);
    assert_eq!(ops.len(), 1, "{dump}");
    assert_eq!(ops[0].contains("pointer-events: none"), stated, "{dump}");
  }
}

#[test]
fn an_inline_element_has_an_element_while_it_has_a_run() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  page.text(text, "a");
  let outer = page.el(text, "inline-text", "");
  page.text(outer, "b");
  let inner = page.el(outer, "text", "");
  let words = page.text(inner, "c");
  let document = page.engine.document_mut();
  document.set_attribute(outer, "id", "outer");
  document.set_attribute(outer, "style", "opacity: 1");
  document.set_attribute(inner, "data-part", "inner");
  let dump = page.flush().expect("the first screen");
  let wire = |page: &Page, node| page.engine.wire_id(node).expect("a number");
  let (o, i) = (wire(&page, outer), wire(&page, inner));
  let sent: Vec<&str> = dump
    .lines()
    .filter(|line| line.starts_with("create") || line.contains("inline"))
    .filter(|line| !line.starts_with("set-text"))
    .skip(2)
    .collect();
  assert_eq!(
    sent,
    [
      format!("create {o} inline"),
      format!("set-inline {o} 1"),
      format!("create {i} inline"),
      format!("set-inline {i} {o}"),
    ]
  );
  assert!(
    dump.contains(&format!("set-attribute {o} \"id\" \"outer\"")),
    "{dump}"
  );
  assert!(!dump.contains("opacity"), "{dump}");

  page
    .engine
    .document_mut()
    .set_attribute(inner, "class", "late");
  page.expect(&format!(
    "flush 1\nset-attribute {i} \"class\" \"late\"\nfinish 0"
  ));

  page.engine.document_mut().set_text_node_data(words, "");
  let dump = page.flush().expect("the inner text is empty");
  assert!(dump.contains(&format!("destroy {i}")), "{dump}");
  assert!(!dump.contains(&format!("destroy {o}")), "{dump}");
}

#[test]
fn an_inline_text_that_becomes_a_block_changes_its_element() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  page.text(text, "a");
  let inline = page.el(text, "text", "");
  page.text(inline, "b");
  let nested = page.el(inline, "inline-text", "");
  page.text(nested, "c");
  page.flush();

  let document = page.engine.document_mut();
  document.remove_element(inline);
  document.append_child(ROOT, inline);
  let dump = page.flush().expect("the text is a block now");
  let wire = page.engine.wire_id(inline).expect("a number");
  let at = |line: String| {
    dump
      .lines()
      .position(|known| known == line)
      .unwrap_or_else(|| panic!("{line}: {dump}"))
  };
  assert!(at(format!("destroy {wire}")) < at(format!("create {wire} text")));

  let document = page.engine.document_mut();
  document.remove_element(inline);
  document.append_child(text, inline);
  page.flush().expect("and inline again");

  let document = page.engine.document_mut();
  document.remove_element(text);
  page.flush().expect("the whole text goes");
}

#[test]
fn a_decoration_reaches_the_runs_below_the_element_that_has_it() {
  let mut page = Page::new("");
  let view = page.el(ROOT, "view", "color: green; text-decoration: underline");
  let text = page.el(view, "text", "font-size: 20px; color: red");
  page.text(text, "ab");
  let decoration = |page: &Page| {
    ["line", "color", "style"]
      .map(|part| text_style(page, text, &format!("text-decoration-{part}")))
      .join(" ")
  };
  page.flush().expect("the first screen");
  assert_eq!(decoration(&page), "underline rgb(0, 128, 0) solid");

  page
    .engine
    .document_mut()
    .write_style(text, "font-size: 20px; text-decoration: line-through");
  page.flush().expect("a restyled text");
  let both = decoration(&page);
  assert!(both.starts_with("line-through underline "), "{both}");

  page.engine.document_mut().write_style(view, "color: green");
  page.flush().expect("a restyled ancestor");
  let own = decoration(&page);
  assert!(own.starts_with("line-through rgb"), "{own}");
}

#[test]
fn a_decoration_in_the_current_colour_of_a_gradient_is_transparent() {
  let decoration = |outer: &str, own: &str| {
    let mut page = page();
    let view = page.el(ROOT, "view", outer);
    let text = page.el(view, "text", own);
    page.text(text, "ab");
    page.flush().expect("the first screen");
    ["text-decoration-line", "text-decoration-color"]
      .map(|property| text_style(&page, text, property))
      .join(" ")
  };
  let gradient = "color: linear-gradient(red, blue)";
  let underlined = &format!("{gradient}; text-decoration: underline");
  let clear = "underline rgba(0, 0, 0, 0)";
  assert_eq!(decoration(underlined, ""), clear);
  assert_eq!(decoration("", underlined), clear);
  assert_eq!(
    decoration(&format!("{underlined} green"), ""),
    "underline rgb(0, 128, 0)"
  );
  assert_eq!(
    decoration("color: red; text-decoration: underline", gradient),
    "underline rgb(255, 0, 0)"
  );
  assert_eq!(
    decoration("color: red; text-decoration: line-through", underlined),
    "line-through rgb(255, 0, 0)"
  );
}

fn truncated(attributes: &[(&str, &str)], style: &str, fragment: bool) -> String {
  let mut page = page();
  let text = page.el(ROOT, "text", &format!("width: 100px; {style}"));
  for (name, value) in attributes {
    page.engine.document_mut().set_attribute(text, name, value);
  }
  let inline = page.el(text, "inline-text", "font-size: 10px");
  page.text(inline, "aa bb cc dd ee ff gg");
  let past_the_cut = page.el(text, "view", "");
  page
    .engine
    .document_mut()
    .set_attribute(past_the_cut, "class", "inline");
  if fragment {
    let truncation = page.el(text, "inline-truncation", "");
    page.text(truncation, "more");
    let boxed = page.el(truncation, "view", "");
    page
      .engine
      .document_mut()
      .set_attribute(boxed, "class", "inline");
  }
  page.flush().expect("the first screen")
}

#[test]
fn a_cut_text_sends_its_marker_in_the_colour_the_paragraph_gives_it() {
  let marker = |dump: &str| {
    let ops = text_ops(dump).join("");
    let (_, run) = ops.split_once(" \"...\" ")?;
    let (_, color) = run.split_once("; color: ")?;
    Some(color.split_once(')')?.0.to_owned())
  };
  let ellipsis = "text-overflow: ellipsis";
  for limit in [("text-maxline", "1"), ("text-maxlength", "4")] {
    let cut = truncated(&[limit], ellipsis, false);
    assert_eq!(marker(&cut).as_deref(), Some("rgb(255, 0, 0"), "{cut}");
    assert!(!cut.contains("\"view\""), "{cut}");
    let converted = truncated(&[limit, ("tail-color-convert", "true")], ellipsis, false);
    assert_eq!(
      marker(&converted).as_deref(),
      Some("rgb(0, 0, 0"),
      "{converted}"
    );
    assert_eq!(marker(&truncated(&[limit], "", false)), None);
  }
}

#[test]
fn a_cut_text_sends_its_inline_truncation_and_the_box_in_it() {
  let dump = truncated(&[("text-maxline", "1")], "text-overflow: ellipsis", true);
  let ops = text_ops(&dump).join("");
  assert!(ops.contains("[x=0 w=30 \"aa \""), "{ops}");
  assert!(ops.contains("[x=30 w=40 \"more\""), "{ops}");
  assert!(!ops.contains("\"...\""), "{ops}");
  assert!(dump.contains(" inline\n"), "{dump}");
  assert_eq!(dump.matches(" box\n").count(), 2, "{dump}");
  assert!(dump.contains("x=70 y=2 w=6 h=6"), "{dump}");
}

#[test]
fn a_listened_text_gives_its_lines_each_time_it_is_laid_out() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 62px; padding: 5px; border: 1px solid");
  let words = page.text(text, "aa bb cc dd");
  let quiet = page.el(ROOT, "text", "");
  page.text(quiet, "aa");
  page
    .engine
    .document_mut()
    .add_listener(text, "layout", ListenerKinds::from_bits(1));
  page.flush().expect("the first screen");
  let lines = |page: &mut Page| {
    let events = page.engine.components().events.take();
    let [
      ComponentEvent::TextLayout {
        node,
        line_count,
        lines,
        width,
        height,
      },
    ] = &events[..]
    else {
      panic!("one laid out text, not {events:?}");
    };
    assert_eq!(*node, text);
    (*width, *height, *line_count, lines.clone())
  };
  assert_eq!(
    lines(&mut page),
    (50.0, 20.0, 2, "[0,5,0,6,11,0]".to_owned())
  );
  assert_eq!(page.flush(), None);
  assert_eq!(page.engine.components().events.take(), []);

  page.engine.document_mut().set_text_node_data(words, "aa");
  page.flush().expect("another text");
  assert_eq!(lines(&mut page), (50.0, 10.0, 1, "[0,2,0]".to_owned()));

  page.engine.document_mut().write_style(
    text,
    "width: 62px; padding: 5px; border: 1px solid; color: red",
  );
  page.flush().expect("a colour");
  assert!(
    page.engine.components().events.take().is_empty(),
    "a colour lays nothing out"
  );
}

fn style_value(style: &str, property: &str) -> Option<String> {
  let mut declarations = style.split("; ").filter_map(|text| text.split_once(": "));
  declarations
    .find(|(name, _)| *name == property)
    .map(|(_, value)| value.to_owned())
}

fn text_style(page: &Page, text: NodeId, property: &str) -> String {
  let node = &page.model.nodes[&page.engine.wire_id(text).expect("a number")];
  let value = if node.loose.is_some() {
    node.styles.get(property).cloned()
  } else {
    style_value(&node.text[0].1[0].3, property)
  };
  value.unwrap_or_default()
}

fn characters(page: &Page, text: NodeId) -> Option<String> {
  let wire = page.engine.wire_id(text).expect("a number");
  let loose = page.model.nodes[&wire].loose.as_ref();
  loose.map(|(characters, _)| characters.clone())
}

fn line_ends(page: &Page, text: NodeId) -> Vec<(u32, u32, bool)> {
  let wire = page.engine.wire_id(text).expect("a number");
  let (_, ends) = page.model.nodes[&wire].loose.as_ref().expect("loose");
  ends
    .iter()
    .map(|end| (end.at, end.held, end.breaks))
    .collect()
}

fn raw(page: &mut Page, parent: NodeId, text: &str, style: &str) -> NodeId {
  let raw = page.el(parent, "raw-text", style);
  page.engine.document_mut().set_attribute(raw, "text", text);
  raw
}

fn is_loose(style: &str, build: impl FnOnce(&mut Page, NodeId)) -> bool {
  let mut page = page();
  let text = page.el(ROOT, "text", style);
  build(&mut page, text);
  page.flush().expect("the first screen");
  let wire = page.engine.wire_id(text).expect("a number");
  let node = &page.model.nodes[&wire];
  assert_eq!(node.text.is_empty(), node.loose.is_some(), "one form");
  node.loose.is_some()
}

fn words(text: &str) -> impl FnOnce(&mut Page, NodeId) {
  move |page, host| {
    page.text(host, text);
  }
}

#[test]
fn a_loose_text_is_its_characters_and_the_styles_of_its_host() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 45px; padding: 2px; color: red");
  page.text(text, "aa bb cc");
  raw(&mut page, text, " dd", "");
  raw(&mut page, text, "\nee", "");
  let dump = page.flush().expect("the first screen");
  let sent: Vec<&str> = dump
    .lines()
    .skip_while(|line| !line.contains("font-family"))
    .collect();
  assert_eq!(
    sent,
    [
      r#"set-style 1 "font-family" "Ahem""#,
      r#"set-style 1 "font-size" "10px""#,
      r#"set-style 1 "color" "rgb(255, 0, 0)""#,
      r#"set-style 1 "line-height" "10px""#,
      r#"set-loose-text 1 "aa bb cc dd\nee" [at=3 held=0 breaks=true] [at=6 held=0 breaks=true] [at=9 held=0 breaks=true]"#,
      "finish 1",
    ],
    "{dump}"
  );
}

#[test]
fn a_box_or_an_inline_truncation_makes_a_text_strict() {
  assert!(is_loose("", words("ab")));
  assert!(!is_loose("", |page, text| {
    page.text(text, "ab");
    page.el(text, "view", "width: 5px; height: 5px");
  }));
  let cut = "width: 60px; text-overflow: ellipsis";
  for (truncated, loose) in [(false, true), (true, false)] {
    let now = is_loose(cut, |page, text| {
      page
        .engine
        .document_mut()
        .set_attribute(text, "text-maxline", "1");
      page.text(text, "aa bb cc dd");
      if truncated {
        let more = page.el(text, "inline-truncation", "");
        page.text(more, "x");
      }
    });
    assert_eq!(now, loose, "{truncated}");
  }
}

#[test]
fn a_run_has_the_card_s_own_font() {
  let font = "font-family: My Font, Ahem, serif; font-weight: 650; font-stretch: 75%; font-style: oblique 10deg; font-size: 20px";
  let mut page = page();
  let strict = page.el(ROOT, "text", font);
  page.text(strict, "ab");
  page.el(strict, "view", "");
  let loose = page.el(ROOT, "text", font);
  page.text(loose, "ab");
  page.flush().expect("the first screen");
  for text in [strict, loose] {
    assert_eq!(characters(&page, text).is_some(), text == loose);
    for declaration in font.split("; ") {
      let (property, value) = declaration.split_once(": ").expect("a declaration");
      assert_eq!(text_style(&page, text, property), value);
    }
    assert_eq!(text_style(&page, text, "font-synthesis"), "");
  }
}

#[test]
fn the_host_font_is_that_of_text_that_names_none() {
  let mut page = Page::new("");
  page.engine.set_host_font_family("");
  page.engine.set_host_font_family("Page Font, serif");
  page.engine.set_host_font_family("Later");
  let view = page.el(ROOT, "view", "font-family: monospace");
  let texts = ["", "font-family: sans-serif", "font-family: Own"].map(|style| {
    let text = page.el(view, "text", style);
    page.text(text, "ab");
    text
  });
  page.flush().expect("the first screen");
  assert_eq!(
    texts.map(|text| text_style(&page, text, "font-family")),
    ["Page Font, serif", "sans-serif", "Own"]
  );
}

#[test]
fn the_faces_of_the_card_are_declared_before_its_text_is_measured() {
  let mut page = Page::based(
    "https://a.test/cards/",
    "@font-face { font-family: Card; src: local(\"A \\\"b\\\"\"), url(a.woff2) format(\"woff2\"), url(/a.ttf); }",
  );
  let text = page.el(ROOT, "text", "font-family: Card");
  page.text(text, "ab");
  page.flush().expect("the first screen");
  assert_eq!(
    page.fonts.take_seen(),
    [
      "declare 0 Card local(\"A \\\"b\\\"\"), url(\"https://a.test/cards/a.woff2\") format(\"woff2\"), url(\"https://a.test/a.ttf\")",
      "measure",
    ]
  );
  let document = page.engine.document_mut();
  let rules = vec![document.build_font_face_rule("font-family: Late; src: local(x)")];
  let mounted = document.append_rules(rules);
  page.flush();
  assert_eq!(page.fonts.take_seen(), ["declare 1 Late local(\"x\")"]);
  page.engine.document_mut().remove_rules(mounted);
  page.flush();
  assert_eq!(page.fonts.take_seen(), ["remove 1"]);
}

#[test]
fn a_font_that_has_loaded_lays_the_texts_that_name_it_out_again() {
  let mut page = page();
  let text = page.el(ROOT, "text", "font-family: Card");
  page.text(text, "ab");
  let other = page.el(ROOT, "text", "");
  page.text(other, "ab");
  let dump = page.flush().expect("the first screen");
  assert_eq!(dump.matches("w=20 h=10").count(), 2, "{dump}");
  page.fonts.load_card(1.5);
  assert_eq!(page.flush(), None, "nothing says that the answers changed");
  page.engine.fonts_changed(&["card"]);
  let dump = page.flush().expect("the text in its font");
  assert!(dump.contains("w=30 h=15"), "{dump}");
  assert!(dump.contains("\"line-height\" \"15px\""), "{dump}");
  assert!(!dump.contains("set-loose-text"), "the same text: {dump}");
}

#[test]
fn a_text_in_another_font_than_its_host_is_loose_only_at_the_same_baseline() {
  for (ems, loose) in [(1.0, true), (1.5, false)] {
    let mut page = page();
    page.fonts.load_card(ems);
    let text = page.el(ROOT, "text", "font-size: 40px; line-height: 40px");
    raw(&mut page, text, "ab", "font-family: Card");
    page.flush().expect("the first screen");
    assert_eq!(characters(&page, text).is_some(), loose, "{ems}");
  }
}

#[test]
fn half_a_line_s_leading_is_a_whole_number_of_pixels() {
  for height in ["21px", "7px", "1.75", "normal"] {
    let style = format!("line-height: {height}");
    assert!(is_loose(&style, words("ab")), "{height}");
  }
}

#[test]
fn a_text_that_is_the_parent_of_a_box_is_strict_while_it_is() {
  let mut page = page();
  let text = page.el(ROOT, "text", "");
  page.text(text, "ab");
  page.flush().expect("the first screen");
  assert!(characters(&page, text).is_some());
  let style = "position: absolute; width: 5px; height: 5px";
  let child = page.el(text, "view", style);
  page.flush().expect("a box in the text");
  assert!(characters(&page, text).is_none());
  for (display, loose) in [("none", true), ("flex", false)] {
    page
      .engine
      .document_mut()
      .write_style(child, &format!("{style}; display: {display}"));
    page.flush().expect("another display");
    assert_eq!(characters(&page, text).is_some(), loose, "{display}");
  }
  page.engine.document_mut().remove_element(child);
  page.flush().expect("the box is gone");
  assert!(characters(&page, text).is_some());
}

#[test]
fn an_element_in_a_text_or_a_second_style_makes_it_strict() {
  assert!(!is_loose("", |page, text| {
    let nested = page.el(text, "text", "");
    page.text(nested, "ab");
  }));
  assert!(!is_loose("color: linear-gradient(red, blue)", words("ab")));
  for (style, loose) in [
    ("", true),
    ("color: rgb(0, 0, 0)", true),
    ("color: red", false),
    ("letter-spacing: 1px", false),
    ("font-size: 11px", false),
    ("font-family: Other", false),
    ("font-weight: 700", false),
    ("font-style: italic", false),
    ("font-stretch: 75%", false),
    ("pointer-events: none", true),
  ] {
    let now = is_loose("", |page, text| {
      raw(page, text, "ab", "");
      raw(page, text, "cd", style);
    });
    assert_eq!(now, loose, "{style}");
  }
}

#[test]
fn a_right_to_left_run_makes_a_text_strict() {
  assert!(!is_loose("", words("\u{5d0}\u{5d1}")));
  assert!(!is_loose("", words("ab \u{5d0}\u{5d1}")));
}

#[test]
fn a_text_is_loose_where_its_alignment_alone_places_its_lines() {
  for align in ["start", "center", "end", "left", "right"] {
    for content in ["aa", "aa bb cc ", "aa\n\nb", "aaaaaaaa"] {
      for direction in ["ltr", "rtl"] {
        let style = format!("width: 45px; text-align: {align}; direction: {direction}");
        let loose = is_loose(&style, words(content));
        let ends_right = direction == "rtl" && content.ends_with(' ');
        assert!(loose || ends_right, "{style}: {content:?}");
      }
    }
  }
  assert!(!is_loose("width: 45px; text-indent: 5px", words("aa bb")));
  let uneven = |page: &mut Page, text: NodeId| {
    raw(page, text, "aa\n", "");
    raw(page, text, "bb", "line-height: 20px");
  };
  assert!(!is_loose("", uneven), "lines of two heights");
}

#[test]
fn a_loose_text_has_whole_layout_units_a_line_and_drifts_by_half_a_pixel_at_most() {
  let lines = |count: usize| {
    let mut page = page();
    let text = page.el(ROOT, "text", "line-height: 21.3px");
    page.text(text, &vec!["a"; count].join("\n"));
    page.flush().expect("the first screen");
    characters(&page, text).map(|_| text_style(&page, text, "line-height"))
  };
  assert_eq!(lines(150).as_deref(), Some("21.296875px"));
  assert_eq!(lines(170), None);
}

#[test]
fn a_preserved_tab_makes_a_text_strict() {
  assert!(is_loose("", words("a b")));
  assert!(!is_loose("", words("a\tb")));
  assert!(!is_loose("", |page, text| {
    raw(page, text, "a\tb", "");
  }));
}

#[test]
fn a_text_changes_its_form_and_the_page_holds_one() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 45px; text-align: center");
  page.text(text, "aa bb");
  page.flush().expect("the first screen");
  let first = "aa bb".to_owned();
  assert_eq!(characters(&page, text), Some(first.clone()));
  assert_eq!(text_style(&page, text, "text-align"), "center");

  let nested = page.el(text, "inline-text", "font-size: 10px");
  page.text(nested, "c");
  let dump = page.flush().expect("a strict text");
  assert_eq!(characters(&page, text), None);
  for property in [
    "font-family",
    "font-size",
    "color",
    "line-height",
    "text-align",
  ] {
    assert!(
      dump.contains(&format!("remove-style 1 \"{property}\"")),
      "{dump}"
    );
  }
  let inline = page.engine.wire_id(nested).expect("a number");
  assert!(dump.contains(&format!("set-inline {inline} 1")), "{dump}");

  page.engine.document_mut().remove_element(nested);
  let dump = page.flush().expect("loose again");
  assert_eq!(characters(&page, text), Some(first));
  assert!(dump.contains(&format!("destroy {inline}")), "{dump}");
  assert_eq!(text_style(&page, text, "text-align"), "center");
}

#[test]
fn a_loose_text_sends_what_changed() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 100px");
  let words = page.text(text, "ab");
  page.flush().expect("the first screen");

  page.engine.document_mut().set_text_node_data(words, "abc");
  page.expect("flush 1\nset-loose-text 1 \"abc\"\nfinish 0");

  let document = page.engine.document_mut();
  document.write_style(text, "width: 100px; color: rgb(255, 0, 0)");
  page.expect("flush 2\nset-style 1 \"color\" \"rgb(255, 0, 0)\"\nfinish 0");

  let document = page.engine.document_mut();
  document.write_style(text, "width: 100px");
  page.expect("flush 3\nset-style 1 \"color\" \"rgb(0, 0, 0)\"\nfinish 0");

  page.engine.document_mut().set_text_node_data(words, "");
  let dump = page.flush().expect("no text");
  assert!(dump.contains("set-text 1\n"), "{dump}");
  assert_eq!(characters(&page, text), None);
}

#[test]
fn a_loose_text_is_the_characters_of_its_source() {
  for align in ["start", "center", "end"] {
    for content in [
      "aa bb cc",
      "aa  bb   cc ",
      "aa\n\nbb cc\n",
      "\naa \n bb",
      "aaaaaaaaaa",
      "\u{6c34}\u{6c34}\u{3000}\u{6c34} \n",
      "aa \u{1f16a}\u{1f16a}\u{1f16a}\u{1f16a} b",
    ] {
      let mut page = page();
      let style = format!("width: 45px; text-align: {align}");
      let text = page.el(ROOT, "text", &style);
      let half = content.char_indices().nth(4).expect("five characters").0;
      raw(&mut page, text, &content[..half], "");
      raw(&mut page, text, &content[half..], "");
      page.flush().expect("the first screen");
      let sent = characters(&page, text);
      assert_eq!(sent.as_deref(), Some(content), "{align}");
    }
  }
}

#[test]
fn a_line_end_is_where_the_engine_broke_a_line_and_holds_what_takes_no_width() {
  let set = |width: u32, align: &str, content: &str| {
    let mut page = page();
    let style = format!("width: {width}px; text-align: {align}");
    let text = page.el(ROOT, "text", &style);
    page.text(text, content);
    page.flush().expect("the first screen");
    line_ends(&page, text)
  };
  let ends = |align: &str, content: &str| set(45, align, content);
  let none: [(u32, u32, bool); 0] = [];
  assert_eq!(ends("start", "aa\n\nbb"), none, "line feeds of the source");
  assert_eq!(ends("start", "aa bb"), [(3, 0, true)]);
  assert_eq!(ends("start", "aaaaaa"), [(4, 0, true)], "inside a word");
  assert_eq!(ends("start", "aa  \nbb "), none, "spaces a line keeps");
  assert_eq!(ends("center", "aa  bb"), [(2, 2, true)]);
  assert_eq!(
    set(40, "center", "aaaa bb"),
    [(5, 0, true)],
    "a line that fills its box starts at its edge"
  );
  assert_eq!(
    ends("end", "aa \n\n bb "),
    [(2, 1, false), (8, 1, false)],
    "before a line feed of the source and at the end"
  );
  assert_eq!(
    set(
      45,
      "center",
      "\u{1f16a}\u{1f16a}\u{1f16a}\u{1f16a} \u{1f16a}\u{1f16a}\u{1f16a}\u{1f16a}"
    ),
    [(8, 1, true)],
    "in UTF-16 units"
  );
}

#[test]
fn a_break_that_moves_sends_the_text_again() {
  let mut page = page();
  let text = page.el(ROOT, "text", "width: 45px");
  page.text(text, "aa bb cc");
  page.flush().expect("the first screen");
  assert_eq!(line_ends(&page, text), [(3, 0, true), (6, 0, true)]);
  page.engine.document_mut().write_style(text, "width: 55px");
  let dump = page.flush().expect("a wider text");
  assert!(
    dump.contains("set-loose-text 1 \"aa bb cc\" [at=6 held=0 breaks=true]"),
    "{dump}"
  );
}

#[test]
fn a_place_in_a_loose_text_is_converted_to_the_source() {
  let selected = |align: &str, ends: [u32; 2]| {
    let mut page = page();
    let text = page.el(ROOT, "text", &format!("width: 45px; text-align: {align}"));
    page
      .engine
      .document_mut()
      .set_attribute(text, "text-selection", "true");
    page.text(text, "aa  bb\n\ncc");
    raw(&mut page, text, " dd", "");
    page.flush().expect("the first screen");
    assert!(characters(&page, text).is_some());
    let wire = page.engine.wire_id(text).expect("a number");
    let ends = ends.map(|offset| RunOffset { run: 0, offset });
    page.engine.adopt_selection(Some((wire, ends)));
    let selection = page.engine.document().selection();
    let range = selection.map(|selection| (selection.anchor, selection.focus));
    (characters(&page, text).expect("loose"), range)
  };
  for align in ["start", "center"] {
    for ends in [[1, 5], [4, 3], [2, 4], [6, 7], [8, 12], [13, 0]] {
      let (characters, range) = selected(align, ends);
      assert_eq!(characters, "aa  bb\n\ncc dd");
      assert_eq!(range, Some((ends[0], ends[1])), "{align}");
    }
  }
}

#[test]
fn a_place_in_the_marker_of_a_loose_text_is_where_the_source_was_cut() {
  let mut page = page();
  let style = "width: 80px; text-overflow: ellipsis";
  let text = page.el(ROOT, "text", style);
  let document = page.engine.document_mut();
  document.set_attribute(text, "text-selection", "true");
  document.set_attribute(text, "text-maxline", "1");
  page.text(text, "aa bb cc dd");
  page.flush().expect("the first screen");
  let sent = characters(&page, text).expect("loose");
  let units = |text: &str| u32::try_from(text.len()).expect("short");
  let shown = units(sent.strip_suffix("...").expect("a marker"));
  let wire = page.engine.wire_id(text).expect("a number");
  let mut select = |focus: u32| {
    let ends = [0, focus].map(|offset| RunOffset { run: 0, offset });
    page.engine.adopt_selection(Some((wire, ends)));
    page.engine.document().selection().expect("selected").focus
  };
  assert_eq!(select(shown - 1), shown - 1);
  let cut = select(shown + 1);
  assert!((shown..11).contains(&cut), "{cut}");
  assert_eq!(select(units(&sent)), cut);
}

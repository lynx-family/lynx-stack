// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Contents an ancestor skips (`content-visibility`): their platform nodes
//! stay, what the card changes in them meanwhile is right when they are shown
//! again, and an unchanged subtree costs no op.
//!
//! `Model::assert_matches` compares the tree, the layouts, the attributes and
//! the values after every flush; `settled` compares the texts, by writing each
//! one again whatever was sent of it.

use web_core_engine::link::{Document, Node, NodeId};

use super::{AHEM, Page, ROOT, TestDocument as _};

const CSS: &str = "page, view { display: flex; flex-direction: column; }
scroll-view { width: 60px; height: 20px; overflow-y: scroll; }
text { font-family: Ahem; font-size: 10px; }
.wide { width: 90px; } .red { background-color: red; color: red; }";

const SEEDS: u64 = 60;

struct Subtree {
  page: Page,
  outer: NodeId,
  skipper: NodeId,
}

impl Subtree {
  fn new() -> Self {
    let mut page = Page::new(CSS);
    page
      .engine
      .register_font("Ahem", &AHEM.to_vec().into())
      .expect("a font");
    let outer = page.el(ROOT, "view", "height: 200px");
    let skipper = page.el(outer, "view", "width: 200px; height: 200px");
    Self {
      page,
      outer,
      skipper,
    }
  }

  fn move_away(&mut self, away: bool) {
    let top = if away { "4000px" } else { "0" };
    self.page.engine.document_mut().write_style(
      self.skipper,
      &format!(
        "width: 200px; height: 200px; content-visibility: auto; \
                 position: absolute; top: {top}"
      ),
    );
    self.frames();
  }

  fn frames(&mut self) {
    self.page.flush();
    while self.page.engine.wants_frame() {
      self.page.flush();
    }
  }

  fn skip(&mut self, skipped: bool) -> Option<String> {
    let value = if skipped { "hidden" } else { "visible" };
    self.page.engine.document_mut().write_style(
      self.skipper,
      &format!("width: 200px; height: 200px; content-visibility: {value}"),
    );
    self.page.flush()
  }

  fn settled(&mut self) {
    let shown = self.page.model.nodes.clone();
    let texts = self.page.engine.write_texts_again();
    self.page.model.apply(&texts);
    assert_eq!(self.page.model.nodes, shown);
  }
}

#[test]
fn an_unchanged_subtree_costs_no_op_when_it_is_shown_again() {
  let mut tree = Subtree::new();
  let skipper = tree.skipper;
  let text = tree.page.el(skipper, "text", "");
  tree.page.text(text, "one two");
  let inline = tree.page.el(text, "text", "color: blue");
  tree.page.text(inline, "three");
  tree
    .page
    .el(skipper, "x-input", "width: 50px; height: 20px");
  let scroller = tree.page.el(skipper, "scroll-view", "");
  let row = tree.page.el(scroller, "view", "height: 90px; flex: none");
  tree
    .page
    .el(row, "view", "width: 10px; height: 10px; border: 1px solid");
  tree.page.flush();
  let nodes = tree.page.engine.platform_node_count();
  let shown = tree.page.model.nodes.clone();

  let contain = |value: &str| format!("set-style 2 \"contain\" \"{value}\"");
  let dump = tree.skip(true).expect("the skipping element's own values");
  assert!(dump.contains(&contain("size layout style paint")), "{dump}");
  for line in dump.lines() {
    assert!(
      ["flush", "finish", "set-style 2 "]
        .iter()
        .any(|start| line.starts_with(start)),
      "{dump}"
    );
  }
  assert_eq!(tree.page.engine.platform_node_count(), nodes);
  let dump = tree.skip(false).expect("the skipping element's own values");
  for line in dump.lines() {
    assert!(
      ["flush", "finish", "remove-style 2 "]
        .iter()
        .any(|start| line.starts_with(start)),
      "{dump}"
    );
  }
  assert_eq!(tree.page.model.nodes, shown);
}

#[test]
fn a_nested_scroller_keeps_its_offset() {
  let mut tree = Subtree::new();
  let scroller = tree.page.el(tree.skipper, "scroll-view", "");
  tree.page.el(scroller, "view", "height: 90px; flex: none");
  tree.page.flush();
  let wire = tree.page.engine.wire_id(scroller).expect("numbered");
  assert!(tree.page.adopt_scroll_offset(wire, 0.0, 30.0, false));
  tree.page.flush();
  tree.skip(true);
  tree.skip(false);
  let offset = tree.page.engine.document().scroll_offset(scroller);
  assert_eq!((offset.x, offset.y), (0.0, 30.0));
}

#[test]
fn an_element_that_leaves_skipped_contents_is_destroyed_at_once() {
  let mut tree = Subtree::new();
  let first = tree.page.el(tree.skipper, "view", "height: 10px");
  let inner = tree.page.el(first, "view", "height: 5px");
  tree.page.el(tree.skipper, "view", "height: 10px");
  tree.page.flush();
  tree.skip(true);
  tree.page.engine.document_mut().remove_element(first);
  tree.page.engine.document_mut().drop_subtree(first);
  tree.page.expect(
    "flush 2
remove 2 3
destroy 3
destroy 5
finish 0",
  );
  assert_eq!(tree.page.engine.wire_id(inner), None);
}

#[test]
fn an_element_that_moves_out_of_skipped_contents_keeps_its_node() {
  let mut tree = Subtree::new();
  let moved = tree.page.el(tree.skipper, "x-input", "height: 10px");
  tree.page.flush();
  tree.skip(true);
  let outer = tree.outer;
  tree.page.engine.document_mut().append_child(outer, moved);
  let dump = tree.page.flush().expect("the element is shown");
  assert!(dump.contains("insert 1 3"), "{dump}");
  assert!(!dump.contains("create"), "{dump}");
  tree.settled();
}

#[test]
fn a_subtree_that_moves_into_skipped_contents_is_whole_when_it_is_shown() {
  let mut tree = Subtree::new();
  let outer = tree.outer;
  let moved = tree
    .page
    .el(outer, "view", "position: absolute; height: 9px");
  tree.page.el(moved, "view", "height: 5px");
  tree.page.flush();
  let nodes = tree.page.engine.platform_node_count();
  tree.skip(true);
  let skipper = tree.skipper;
  tree.page.engine.document_mut().append_child(skipper, moved);
  tree.page.flush();
  assert_eq!(tree.page.engine.platform_node_count(), nodes - 2);
  tree.skip(false);
  assert_eq!(tree.page.engine.platform_node_count(), nodes);
}

#[test]
fn a_value_equal_to_its_parents_stays_when_the_parents_changes() {
  let mut page = Page::new(CSS);
  let top = page.el(ROOT, "view", "visibility: hidden");
  let middle = page.el(top, "view", "");
  page.el(middle, "view", "visibility: hidden; height: 5px");
  page.flush();
  let document = page.engine.document_mut();
  document.write_style(top, "");
  let dump = page.flush().expect("the values changed");
  assert_eq!(
    dump,
    r#"flush 1
remove-style 1 "visibility"
remove-style 2 "visibility"
finish 0
"#
  );
}

const STYLES: [&str; 11] = [
  "",
  "display: none",
  "display: contents",
  "height: 7px",
  "background-color: blue; margin-top: 3px",
  "position: relative; left: 4px; top: 5px; color: green",
  "content-visibility: hidden; height: 9px",
  "font-size: 20px; visibility: hidden",
  "z-index: 2; height: 6px",
  "position: fixed; left: 1px; top: 2px; width: 4px; height: 4px",
  "position: fixed; z-index: 0; left: 0; top: 0; width: 3px; height: 8px",
];
const TAGS: [&str; 6] = ["view", "scroll-view", "wrapper", "text", "x-input", "image"];
const PARENTS: usize = 3;

struct Random(u64);

impl Random {
  fn next(&mut self, bound: usize) -> usize {
    self.0 = self
      .0
      .wrapping_mul(6_364_136_223_846_793_005)
      .wrapping_add(1);
    usize::try_from(self.0 >> 33).expect("31 bits") % bound
  }

  fn of<T: Copy>(&mut self, among: &[T]) -> T {
    among[self.next(among.len())]
  }
}

impl Subtree {
  fn children(&self, id: NodeId) -> Vec<NodeId> {
    let document = self.page.engine.document();
    document.get(id).expect("live").child_ids().to_vec()
  }

  fn below(&self, id: NodeId, tags: &[&str]) -> Vec<NodeId> {
    let document = self.page.engine.document();
    let mut found = Vec::new();
    let mut pending = vec![id];
    while let Some(id) = pending.pop() {
      let tag = document.get(id).and_then(Node::tag_name);
      if tag.is_some_and(|tag| tags.contains(&tag)) {
        found.push(id);
      }
      pending.extend(self.children(id));
    }
    found
  }

  fn grow(&mut self, parent: NodeId, tag: &str) {
    let child = self.page.el(parent, tag, "");
    if tag == "text" {
      self.page.text(child, "ab cd");
      let inline = self.page.el(child, "text", "color: blue");
      self.page.text(inline, "ef");
      self.page.el(child, "view", "width: 5px; height: 5px");
    }
  }

  fn change(&mut self, random: &mut Random) {
    let any = random.of(&self.below(self.skipper, &TAGS));
    let parent = random.of(&self.below(self.skipper, &TAGS[..PARENTS]));
    let tag = random.of(&TAGS);
    let within = |document: &Document| {
      std::iter::successors(Some(parent), |id| document.get(*id)?.parent_id()).any(|id| id == any)
    };
    let first = self.children(parent).into_iter().find(|id| *id != any);
    let document = self.page.engine.document_mut();
    let action = random.next(8);
    if any == self.skipper || action < 3 {
      self.grow(parent, tag);
      return;
    }
    match action {
      3 | 4 if document.get(any).and_then(Node::tag_name) != Some("wrapper") => {
        document.write_style(any, random.of(&STYLES));
      }
      5 => {
        document.set_attribute(any, "class", random.of(&["", "wide", "red", "wide red"]));
        document.set_attribute(any, "name", random.of(&["a", "b"]));
      }
      6 if random.next(2) == 0 => {
        document.remove_element(any);
        document.drop_subtree(any);
      }
      _ if !within(document) => document.insert_before(parent, any, first),
      _ => {}
    }
  }
}

#[test]
fn whatever_changes_in_skipped_contents_is_right_when_they_are_shown() {
  for seed in 1..=SEEDS {
    let mut random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let mut tree = Subtree::new();
    let by_place = seed % 2 == 0;
    let turn = |tree: &mut Subtree, skipped: bool| {
      if by_place {
        tree.move_away(skipped);
      } else {
        tree.skip(skipped);
      }
    };
    for _ in 0..12 {
      for _ in 0..random.next(8) {
        tree.change(&mut random);
        if random.next(4) == 0 {
          tree.page.flush();
        }
      }
      let skipped = random.next(3) != 0;
      turn(&mut tree, skipped);
    }
    turn(&mut tree, false);
    tree.settled();
  }
}

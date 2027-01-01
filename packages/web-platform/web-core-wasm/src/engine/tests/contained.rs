// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which nodes `SetLayout` calls contained: one with children and neither a
//! fixed box nor a `z-index` below it, never the page root. What makes a
//! blocker, moves it or takes it away sends the ancestors' new flag in the
//! same flush. `PlatformTree::assert_containment` and `Model::assert_matches`
//! compare every count and flag with ones made from nothing after each flush.

use web_core_engine::link::NodeId;

use super::{Page, ROOT, TestDocument as _};

const CSS: &str = "page, view { display: flex; flex-direction: column; }
view { width: 50px; }
.fixed { position: fixed; left: 3px; top: 4px; width: 5px; height: 5px; }
.stacked { z-index: 1; }";

const BLOCKERS: [&str; 2] = ["fixed", "stacked"];

struct Tree {
  page: Page,
  levels: [NodeId; 3],
  sibling: NodeId,
  leaf: NodeId,
}

impl Tree {
  fn new() -> Self {
    let mut page = Page::new(CSS);
    let outer = page.el(ROOT, "view", "");
    let middle = page.el(outer, "view", "");
    let inner = page.el(middle, "view", "");
    page.el(inner, "view", "height: 10px");
    let sibling = page.el(ROOT, "view", "");
    let leaf = page.el(sibling, "view", "height: 10px");
    page.flush();
    Self {
      page,
      levels: [outer, middle, inner],
      sibling,
      leaf,
    }
  }

  fn contained(&self, id: NodeId) -> bool {
    let wire = self.page.engine.wire_id(id).expect("a platform node");
    let (_, placement) = self.page.model.nodes[&wire].layout.expect("laid out");
    placement.contained
  }

  fn assert_levels(&self, contained: [bool; 3]) {
    assert_eq!(self.levels.map(|id| self.contained(id)), contained);
  }

  fn set_class(&mut self, id: NodeId, class: &str) {
    self
      .page
      .engine
      .document_mut()
      .set_attribute(id, "class", class);
  }

  fn blocker(&mut self, parent: NodeId, class: &str) -> NodeId {
    let blocker = self.page.el(parent, "view", "height: 5px");
    self.set_class(blocker, class);
    blocker
  }

  fn skip(&mut self, skipped: bool) {
    let style = if skipped {
      "content-visibility: hidden"
    } else {
      ""
    };
    let middle = self.levels[1];
    self.page.engine.document_mut().write_style(middle, style);
    self
      .page
      .flush()
      .expect("the contents are skipped or shown");
  }
}

#[test]
fn a_parent_is_contained_and_a_leaf_and_the_root_are_not() {
  let tree = Tree::new();
  tree.assert_levels([true; 3]);
  assert!(tree.contained(tree.sibling));
  assert!(!tree.contained(tree.leaf));
  assert!(!tree.contained(ROOT));
}

#[test]
fn a_blocker_frees_every_ancestor_in_its_own_flush_until_it_is_removed() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let blocker = tree.blocker(tree.levels[2], class);
    tree.page.flush();
    tree.assert_levels([false; 3]);
    assert!(tree.contained(tree.sibling), "{class}");
    tree.page.engine.document_mut().remove_element(blocker);
    tree.page.flush();
    tree.assert_levels([true; 3]);
  }
}

#[test]
fn an_element_that_becomes_a_blocker_and_is_none_again_moves_the_flag() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let child = tree.blocker(tree.levels[2], "");
    tree.page.flush();
    tree.assert_levels([true; 3]);
    tree.set_class(child, class);
    let dump = tree.page.flush().expect("the class matters");
    tree.assert_levels([false; 3]);
    let lines = |start: &str| dump.lines().filter(|line| line.starts_with(start)).count();
    assert_eq!(lines("create"), 0, "{dump}");
    assert!(lines("set-layout") >= 3, "{dump}");
    tree.set_class(child, "");
    tree.page.flush();
    tree.assert_levels([true; 3]);
  }
}

#[test]
fn an_element_that_is_fixed_and_stacked_blocks_until_it_is_neither() {
  let mut tree = Tree::new();
  let child = tree.blocker(tree.levels[2], "fixed stacked");
  for (class, contained) in [("fixed stacked", false), ("stacked", false), ("", true)] {
    tree.set_class(child, class);
    tree.page.flush();
    tree.assert_levels([contained; 3]);
  }
}

#[test]
fn a_blocker_leaves_itself_and_what_is_below_it_contained() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let [_, middle, _] = tree.levels;
    tree.set_class(middle, class);
    tree.page.flush();
    tree.assert_levels([false, true, true]);
  }
}

#[test]
fn a_subtree_takes_its_blocker_along_when_it_moves() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let [outer, middle, inner] = tree.levels;
    tree.blocker(inner, class);
    tree.page.flush();
    let sibling = tree.sibling;
    tree
      .page
      .engine
      .document_mut()
      .append_child(sibling, middle);
    tree.page.flush();
    tree.assert_levels([false; 3]);
    assert!(!tree.contained(sibling), "{class}");
    tree.page.el(outer, "view", "height: 10px");
    tree.page.flush();
    tree.assert_levels([true, false, false]);
    tree.page.engine.document_mut().append_child(outer, middle);
    tree.page.flush();
    tree.assert_levels([false; 3]);
    assert!(tree.contained(sibling), "{class}");
  }
}

#[test]
fn a_node_is_contained_from_its_first_child_to_its_last() {
  let mut tree = Tree::new();
  let (sibling, leaf) = (tree.sibling, tree.leaf);
  let child = tree.page.el(leaf, "view", "height: 5px");
  tree.page.flush();
  assert!(tree.contained(leaf));
  tree.page.engine.document_mut().remove_element(child);
  tree.page.flush();
  assert!(!tree.contained(leaf));
  tree.page.engine.document_mut().remove_element(leaf);
  tree.page.flush();
  assert!(!tree.contained(sibling));
}

#[test]
fn a_blocker_in_skipped_contents_counts_until_it_is_gone() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let inner = tree.levels[2];
    let blocker = tree.blocker(inner, class);
    tree.page.flush();
    tree.skip(true);
    tree.assert_levels([false; 3]);
    tree.page.engine.document_mut().remove_element(blocker);
    tree.page.flush();
    tree.assert_levels([true, true, false]);
    tree.skip(false);
    tree.assert_levels([true; 3]);
  }
}

#[test]
fn what_becomes_a_blocker_in_skipped_contents_counts_when_it_is_shown() {
  for class in BLOCKERS {
    let mut tree = Tree::new();
    let inner = tree.levels[2];
    let child = tree.blocker(inner, "");
    tree.page.flush();
    tree.skip(true);
    tree.set_class(child, class);
    tree.blocker(inner, class);
    tree.page.flush();
    tree.assert_levels([true; 3]);
    tree.skip(false);
    tree.assert_levels([false; 3]);
    tree.skip(true);
    tree.set_class(child, "");
    tree.page.flush();
    tree.assert_levels([false; 3]);
  }
}

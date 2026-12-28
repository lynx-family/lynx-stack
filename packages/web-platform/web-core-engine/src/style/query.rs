// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! DOM selector queries — `matches`, `querySelector`, and
//! `querySelectorAll` — answered against the node tree.
//!
//! The matching is Stylo's [`dom_apis`], as in Gecko, Servo and Blitz, over
//! the same `TElement` impl the cascade uses, so there is no second matcher
//! to drift from the stylesheet one.
//!
//! Queries never use the invalidation-driven path
//! ([`MayUseInvalidation::No`]), as Gecko and Servo both pass: that path is
//! the one whose scoping is unconditionally correct, since `dom_apis` warns
//! that a scoped `#a div` query under invalidation needs extra work it does
//! not do.
//!
//! Two indexes the browsers keep are deliberately absent, and [`dom_apis`]
//! degrades to correct-but-linear behaviour without them. There is no id map,
//! because it would be a new side table on every mutation path. There is no subtree bloom
//! filter, so a query visits every descendant.
//!
//! `:has(...)` and `:nth-child(An+B of S)` are reported as
//! [`InvalidSelector`], as a stylesheet rule using them is dropped, because
//! the vendored selector parser keeps them disabled.

use std::fmt;

use selectors::SelectorList;
use stylo::context::QuirksMode;
use stylo::dom::TDocument;
use stylo::dom_apis::{self, MayUseInvalidation, QueryAll, QueryFirst};
use stylo::selector_parser::{SelectorImpl, SelectorParser};

use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvalidSelector {
  selectors: String,
}

impl fmt::Display for InvalidSelector {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(f, "`{}` is not a valid selector", self.selectors)
  }
}

impl std::error::Error for InvalidSelector {}

impl Document {
  pub fn query_selector(
    &self,
    root: NodeId,
    selectors: &str,
  ) -> Result<Option<NodeId>, InvalidSelector> {
    let list = self.parse_selectors(selectors)?;
    let mut first = None;
    dom_apis::query_selector::<&Node, QueryFirst>(
      self.query_root(root),
      &list,
      &mut first,
      MayUseInvalidation::No,
    );
    Ok(first.map(Node::id))
  }

  pub fn query_selector_all(
    &self,
    root: NodeId,
    selectors: &str,
  ) -> Result<Vec<NodeId>, InvalidSelector> {
    let list = self.parse_selectors(selectors)?;
    let mut all = dom_apis::QuerySelectorAllResult::new();
    dom_apis::query_selector::<&Node, QueryAll>(
      self.query_root(root),
      &list,
      &mut all,
      MayUseInvalidation::No,
    );
    Ok(all.into_iter().map(Node::id).collect())
  }

  pub fn matches(&self, element: NodeId, selectors: &str) -> Result<bool, InvalidSelector> {
    let list = self.parse_selectors(selectors)?;
    Ok(dom_apis::element_matches(
      &self.live_element(element),
      &list,
      self.quirks_mode(),
    ))
  }

  fn parse_selectors(
    &self,
    selectors: &str,
  ) -> Result<SelectorList<SelectorImpl>, InvalidSelector> {
    SelectorParser::parse_author_origin_no_namespace(
      selectors,
      self.root_node().document_url_data(),
    )
    .map_err(|_| InvalidSelector {
      selectors: selectors.to_owned(),
    })
  }

  pub(crate) fn quirks_mode(&self) -> QuirksMode {
    TDocument::quirks_mode(&self.root_node())
  }

  fn query_root(&self, root: NodeId) -> &Node {
    let node = self.live(root);
    assert!(
      node.is_document() || node.is_element() || node.is_shadow_root(),
      "Document selector queries are rooted at a document, element, or shadow root"
    );
    node
  }
}

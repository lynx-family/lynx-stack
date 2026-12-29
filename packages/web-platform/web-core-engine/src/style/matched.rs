// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The style rules that matched an element, for a developer-tools backend:
//! read from the rule node chain of the element's last computed style, each
//! block mapped back to its style rule by pointer equality over a walk of
//! every rule in the `Stylist`'s sheets and in the shadow roots whose sheets
//! can apply to the element. Nothing is cached; each call repeats the walk.
//!
//! The caller names the [`MountedSheet`]s it wants to recognize. A rule of one
//! of them carries a [`SheetRule`]: the sheet's position in the caller's list
//! and the number of style rules that start before it in the sheet, nested ones
//! and those inside at-rules included. Declarations that follow a nested rule
//! are listed on their own, under the index of the rule they are written in.
//! `Document::sheet_rule` reads a rule by that index, with the same walk: the
//! declarations before its first nested rule, whether it matches or not.

use cssparser::ToCss;
use rustc_hash::FxHashMap;
use selectors::matching::{
  MatchingContext, MatchingForInvalidation, MatchingMode, NeedsSelectorFlags, SelectorCaches,
  matches_selector,
};
use selectors::{Element, SelectorList};
use stylo::properties::{PropertyDeclarationBlock, PropertyDeclarationId};
use stylo::rule_tree::StyleSource;
use stylo::selector_parser::SelectorImpl;
use stylo::servo_arc::Arc;
use stylo::shared_lock::{Locked, SharedRwLockReadGuard};
use stylo::stylesheets::{CssRule, DocumentStyleSheet, Origin, StylesheetInDocument};

use crate::style::computed::is_author_facing;
use crate::style::engine::{MountedSheet, RuleGuards};
use crate::tree::document::{Document, NodeId};
use crate::tree::node::Node;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedStyles {
  pub inline: Option<Vec<MatchedDeclaration>>,
  pub presentational: Option<Vec<MatchedDeclaration>>,
  pub rules: Vec<MatchedRule>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedRule {
  pub origin: Origin,
  pub sheet: Option<SheetRule>,
  pub selectors: Vec<MatchedSelector>,
  pub declarations: Vec<MatchedDeclaration>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SheetRule {
  pub sheet: usize,
  pub index: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedSelector {
  pub text: String,
  pub matches: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedDeclaration {
  pub name: String,
  pub value: String,
  pub important: bool,
}

type Block = Arc<Locked<PropertyDeclarationBlock>>;
type BlockKey = std::ptr::NonNull<()>;
type Selectors = SelectorList<SelectorImpl>;
type Visit<'v> = dyn FnMut(&Block, usize, &Selectors, &dyn Fn() -> Selectors) + 'v;

#[derive(Clone, Copy)]
struct Parent<'a> {
  index: usize,
  written: &'a Selectors,
  matching: &'a Selectors,
}

struct FoundRule<'a> {
  origin: Origin,
  sheet: Option<SheetRule>,
  host: Option<&'a Node>,
  written: Selectors,
  matching: Selectors,
}

impl Document {
  #[must_use]
  pub fn matched_styles(&self, element: NodeId, sheets: &[&MountedSheet]) -> Option<MatchedStyles> {
    let node = self.get(element).filter(|node| node.is_element())?;
    let style = node.computed_style()?;
    let mut sources: Vec<&Block> = style
      .rules()
      .self_and_ancestors()
      .filter_map(|rule_node| rule_node.style_source().map(StyleSource::get))
      .collect();
    sources.reverse();
    let mut chain: Vec<Block> = Vec::new();
    for block in sources {
      if !chain.iter().any(|seen| Arc::ptr_eq(seen, block)) {
        chain.push(block.clone());
      }
    }
    let wanted: Vec<BlockKey> = chain.iter().map(Arc::raw_ptr).collect();

    let guards = self.style_engine().rule_guards();
    let author = guards.for_origin(Origin::Author);
    let found = self.rules_by_block(node, &wanted, sheets, &guards);

    let mut caches = SelectorCaches::default();
    let mut context = MatchingContext::new(
      MatchingMode::Normal,
      None,
      &mut caches,
      self.quirks_mode(),
      NeedsSelectorFlags::No,
      MatchingForInvalidation::No,
    );
    context.scope_element = Some(Element::opaque(&node));
    let containing_host = Element::containing_shadow_host(&node);

    let same =
      |own: &Option<Block>, block: &Block| own.as_ref().is_some_and(|own| Arc::ptr_eq(own, block));
    let mut matched = MatchedStyles {
      inline: None,
      presentational: None,
      rules: Vec::new(),
    };
    for block in &chain {
      if same(&node.parsed_inline_style, block) {
        matched.inline = Some(declarations(block, author));
      } else if same(&node.presentational_hints, block) {
        matched.presentational = Some(declarations(block, author));
      } else if let Some(rule) = found.get(&block.raw_ptr()) {
        let host = rule.host.or(containing_host);
        let selectors = context.with_shadow_host(host, |context| {
          rule
            .written
            .slice()
            .iter()
            .zip(rule.matching.slice())
            .map(|(written, matching)| MatchedSelector {
              text: written.to_css_string(),
              matches: matches_selector(matching, 0, None, node, context),
            })
            .collect()
        });
        matched.rules.push(MatchedRule {
          origin: rule.origin,
          sheet: rule.sheet,
          selectors,
          declarations: declarations(block, guards.for_origin(rule.origin)),
        });
      }
    }
    Some(matched)
  }

  #[must_use]
  pub fn sheet_rule(&self, sheet: &MountedSheet, index: usize) -> Option<Vec<MatchedDeclaration>> {
    let guards = self.style_engine().rule_guards();
    let guard = guards.for_origin(Origin::Author);
    let mut found = None;
    collect(
      sheet.sheet().contents(guard).rules(guard),
      guard,
      None,
      &mut 0,
      &mut |block, at, _, _| {
        if at == index && found.is_none() {
          found = Some(declarations(block, guard));
        }
      },
    );
    found
  }

  fn rules_by_block<'a>(
    &'a self,
    node: &'a Node,
    wanted: &[BlockKey],
    sheets: &[&MountedSheet],
    guards: &RuleGuards<'_>,
  ) -> FxHashMap<BlockKey, FoundRule<'a>> {
    let mut found = FxHashMap::default();
    let mut scan = |sheet: &DocumentStyleSheet, guard: &SharedRwLockReadGuard<'_>, origin, host| {
      let position = sheets.iter().position(|mounted| mounted.is(sheet));
      let rules = sheet.contents(guard).rules(guard);
      collect(
        rules,
        guard,
        None,
        &mut 0,
        &mut |block, index, written, matching| {
          if wanted.contains(&block.raw_ptr()) {
            found.entry(block.raw_ptr()).or_insert_with(|| FoundRule {
              origin,
              sheet: position.map(|sheet| SheetRule { sheet, index }),
              host,
              written: written.clone(),
              matching: matching(),
            });
          }
        },
      );
    };
    let stylist = self.style_engine().stylist();
    for origin in [Origin::UserAgent, Origin::User, Origin::Author] {
      let guard = guards.for_origin(origin);
      for index in 0..stylist.sheet_count(origin) {
        if let Some(sheet) = stylist.sheet_at(origin, index) {
          scan(sheet, guard, origin, None);
        }
      }
    }
    let author = guards.for_origin(Origin::Author);
    let mut current = Some(node);
    while let Some(at) = current {
      if let Some(root) = at.shadow_root_id().and_then(|id| self.get(id))
        && let Some(data) = root.shadow_data()
      {
        let host = root.shadow_host_id().and_then(|id| self.get(id));
        for sheet in data.styles.stylesheets.iter() {
          scan(sheet, author, Origin::Author, host);
        }
      }
      current = if at.is_shadow_root() {
        at.shadow_host_id().and_then(|id| self.get(id))
      } else {
        at.parent_id().and_then(|id| self.get(id))
      };
    }
    found
  }
}

fn collect<'a>(
  rules: &'a [CssRule],
  guard: &'a SharedRwLockReadGuard<'_>,
  parent: Option<Parent<'_>>,
  next: &mut usize,
  visit: &mut Visit<'_>,
) {
  for rule in rules {
    match rule {
      CssRule::Style(locked) => {
        let style = locked.read_with(guard);
        let index = *next;
        *next += 1;
        let matching = || match parent {
          Some(parent) => style.selectors.replace_parent_selector(parent.matching),
          None => style.selectors.clone(),
        };
        visit(&style.block, index, &style.selectors, &matching);
        if let Some(nested) = &style.rules {
          let matching = matching();
          collect(
            &nested.read_with(guard).0,
            guard,
            Some(Parent {
              index,
              written: &style.selectors,
              matching: &matching,
            }),
            next,
            visit,
          );
        }
      }
      CssRule::NestedDeclarations(locked) => {
        if let Some(parent) = parent {
          visit(
            &locked.read_with(guard).block,
            parent.index,
            parent.written,
            &|| parent.matching.clone(),
          );
        }
      }
      _ => collect(rule.children(guard), guard, parent, next, visit),
    }
  }
}

fn declarations(block: &Block, guard: &SharedRwLockReadGuard<'_>) -> Vec<MatchedDeclaration> {
  block
    .read_with(guard)
    .declaration_importance_iter()
    .filter(|(declaration, _)| match declaration.id() {
      PropertyDeclarationId::Longhand(longhand) => is_author_facing(longhand),
      PropertyDeclarationId::Custom(_) => true,
    })
    .map(|(declaration, importance)| {
      let mut value = String::new();
      let _ = declaration.to_css(&mut value);
      MatchedDeclaration {
        name: declaration.id().name().into_owned(),
        value,
        important: importance.important(),
      }
    })
    .collect()
}

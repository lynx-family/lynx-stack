// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The pre-parsed author-stylesheet contract and its lowering into the
//! document's cascade.
//!
//! A `.web.bundle` ships CSS that a build step already tokenized. Decoding
//! that container is a bundle decoder's work, so this module owns the
//! vocabulary a decoder lowers into, [`PreparsedStyleSheet`], and the
//! conversion from it into the rules of an engine document.
//!
//! The conversion never produces stylesheet text. Each rule contributes one
//! selector-list parse and one value parse per declaration, which is the
//! floor: the wire format keeps attribute selectors and functional
//! pseudo-classes as raw text rather than decomposing them, and stylo builds
//! specified values only through its value parsers. Sheet tokenization and
//! at-rule and declaration-block parsing are skipped.

use std::borrow::Cow;

use crate::link::{CssDeclaration, CssKeyframe, CssRule, Document, MountedSheet};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PreparsedStyleSheet {
  pub rules: Vec<PreparsedRule>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum PreparsedRule {
  Style {
    selectors: String,
    declarations: Vec<PreparsedDeclaration>,
  },
  Keyframes {
    name: String,
    keyframes: Vec<PreparsedKeyframe>,
  },
  FontFace {
    descriptors: String,
  },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreparsedKeyframe {
  pub selector: String,
  pub declarations: Vec<PreparsedDeclaration>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreparsedDeclaration {
  pub property: Cow<'static, str>,
  pub value: String,
  pub important: bool,
}

fn declarations(source: &[PreparsedDeclaration]) -> impl Iterator<Item = CssDeclaration<'_>> {
  source.iter().map(|declaration| CssDeclaration {
    property: &declaration.property,
    value: declaration.value.as_str().into(),
    important: declaration.important,
  })
}

fn lower(document: &Document, sheet: &PreparsedStyleSheet) -> Vec<CssRule> {
  sheet
    .rules
    .iter()
    .filter_map(|rule| match rule {
      PreparsedRule::Style {
        selectors,
        declarations: block,
      } => document.build_style_rule(selectors, declarations(block)),
      PreparsedRule::Keyframes { name, keyframes } => document.build_keyframes_rule(
        name,
        keyframes.iter().map(|keyframe| CssKeyframe {
          selector: keyframe.selector.as_str(),
          declarations: declarations(&keyframe.declarations).collect(),
        }),
      ),
      PreparsedRule::FontFace { descriptors } => Some(document.build_font_face_rule(descriptors)),
    })
    .collect()
}

pub fn add_preparsed_style_sheet(
  document: &mut Document,
  sheet: &PreparsedStyleSheet,
) -> MountedSheet {
  let rules = lower(document, sheet);
  document.append_rules(rules)
}

pub fn replace_preparsed_style_sheet(
  document: &mut Document,
  mounted: MountedSheet,
  sheet: &PreparsedStyleSheet,
) -> MountedSheet {
  let rules = lower(document, sheet);
  document.replace_rules(mounted, rules)
}

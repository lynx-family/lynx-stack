// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which paragraphs name a font family.
//!
//! The host reports a font change by family, and a page loads its fonts one
//! by one while it has thousands of nodes, so the paragraphs of one family
//! are found here and not by a walk over the document.
//!
//! A paragraph is filed under its families whenever its store is built or
//! refreshed, and nothing is taken out when it changes its fonts or goes
//! away. The list of a family is checked when that family is asked for: each
//! entry whose paragraph is gone or names other fonts is dropped then. An
//! entry is an arena key, which a later node takes over, so a list never holds
//! more entries than the arena has nodes however many come and go.
//!
//! Family names are filed in ASCII lower case, since they are compared without
//! regard to it. Generic families are not filed: the host names families it
//! has loaded.

use rustc_hash::{FxHashMap, FxHashSet};
use stylo::Atom;
use stylo::values::computed::font::FontFamily;

use crate::layout_engine::text::family_names;

#[derive(Default)]
pub(crate) struct TextFamilies {
  paragraphs: FxHashMap<Atom, FxHashSet<usize>>,
}

impl TextFamilies {
  pub(crate) fn file(&mut self, paragraph: usize, family: &FontFamily) {
    for name in family_names(family) {
      self
        .paragraphs
        .entry(name.to_ascii_lowercase())
        .or_default()
        .insert(paragraph);
    }
  }

  pub(crate) fn naming(
    &mut self,
    families: &[&str],
    still_names: impl Fn(usize, &str) -> bool,
  ) -> Vec<usize> {
    let mut found = Vec::new();
    for family in families {
      let name = Atom::from(*family).to_ascii_lowercase();
      let Some(filed) = self.paragraphs.get_mut(&name) else {
        continue;
      };
      filed.retain(|&paragraph| still_names(paragraph, family));
      found.extend(filed.iter().copied());
      if filed.is_empty() {
        self.paragraphs.remove(&name);
      }
    }
    found.sort_unstable();
    found.dedup();
    found
  }

  #[cfg(test)]
  pub(crate) fn filed_under(&self, family: &str) -> usize {
    self
      .paragraphs
      .get(&Atom::from(family))
      .map_or(0, FxHashSet::len)
  }
}

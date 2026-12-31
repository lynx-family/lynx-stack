// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Where each section of a container is placed: the one walk that decides the
//! URL of every lepus chunk and custom section, with the check that refuses two
//! different bodies at one URL.
//!
//! `WebTemplate::function_body_table` places function bodies through it for a
//! runtime that answers its realm's loads from memory. It hands the walk a
//! function that writes the body of a section; the walk decides where it goes
//! and whether it may.
//!
//! Two placements at one URL are one when their bodies are equal (`PartialEq`
//! of the consumer's body type): the second is dropped and the first kept.

use std::collections::BTreeMap;

use url::Url;

use crate::bundle::section_url::named_chunk_url;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SectionConflict(pub(crate) Url);

impl std::fmt::Display for SectionConflict {
  fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
    write!(
      f,
      "two different sections of the container are placed at {}",
      self.0
    )
  }
}

impl std::error::Error for SectionConflict {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Section {
  Lepus,
  Custom,
}

#[derive(Debug)]
pub(crate) struct Placement<B> {
  entries: BTreeMap<Url, B>,
}

impl<B> Default for Placement<B> {
  fn default() -> Self {
    Self {
      entries: BTreeMap::new(),
    }
  }
}

impl<B: PartialEq> Placement<B> {
  pub(crate) fn insert(&mut self, url: Url, body: B) -> Result<(), SectionConflict> {
    match self.entries.get(&url) {
      Some(existing) if *existing != body => return Err(SectionConflict(url)),
      Some(_) => {}
      None => {
        self.entries.insert(url, body);
      }
    }
    Ok(())
  }

  pub(crate) fn lepus_code<'s>(
    &mut self,
    container: &Url,
    lepus_code: impl IntoIterator<Item = (&'s str, &'s str)>,
    mut write: impl FnMut(Section, &'s str, &'s str) -> B,
  ) -> Result<(), SectionConflict> {
    for (name, body) in lepus_code {
      self.insert(
        named_chunk_url(container, name),
        write(Section::Lepus, name, body),
      )?;
    }
    Ok(())
  }

  pub(crate) fn custom_sections<'s>(
    &mut self,
    container: &Url,
    custom_sections: Option<&'s serde_json::Value>,
    mut write: impl FnMut(Section, &'s str, &'s str) -> B,
  ) -> Result<(), SectionConflict> {
    if let Some(serde_json::Value::Object(sections)) = custom_sections {
      for (name, section) in sections {
        if let Some(content) = section.get("content").and_then(serde_json::Value::as_str) {
          self.insert(
            named_chunk_url(container, name),
            write(Section::Custom, name, content),
          )?;
        }
      }
    }
    Ok(())
  }

  pub(crate) fn into_entries(self) -> BTreeMap<Url, B> {
    self.entries
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The engine's side of the main-thread script realm: what the host members
//! of `web-core-wasm-internal:host` need beyond the document the engine holds.
//!
//! The realm is the card's scope in the engine's Worker, running the built-ins of
//! `web-core-wasm-builtins`. Its host members are TypeScript functions over the wasm
//! `Engine`'s exports (`crate::binding`), each a thin wrapper over one `Document`
//! call or one function of `web_core_engine::lynx::page::element`. What those
//! exports need that is not the document lives here, in plain Rust
//! that native tests reach:
//!
//! - the card's function bodies and its boot text (`sources.rs`);
//! - the open dispatch (`dispatch.rs`);
//! - the named style sheets a URL names (`sources.rs`).
//!
//! There is one realm, so every listener registration and every dispatch
//! names one listener key.

mod dispatch;
mod sources;

#[cfg(test)]
mod tests;

pub(crate) use self::dispatch::{Dispatches, Event, LONG_PRESS, Payload};
pub(crate) use self::sources::{CardSources, Screen, StyleSheetAt};

#[derive(Debug, Default)]
pub(crate) struct Realm {
  sources: Option<CardSources>,
  dispatches: Dispatches,
}

impl Realm {
  pub(crate) fn set_sources(&mut self, sources: CardSources) {
    self.sources = Some(sources);
  }

  #[must_use]
  pub(crate) const fn sources(&self) -> Option<&CardSources> {
    self.sources.as_ref()
  }

  pub(crate) const fn sources_mut(&mut self) -> Option<&mut CardSources> {
    self.sources.as_mut()
  }

  pub(crate) const fn dispatches(&mut self) -> &mut Dispatches {
    &mut self.dispatches
  }
}

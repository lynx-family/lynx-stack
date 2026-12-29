// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The engine side of the web-core-wasm browser runtime.
//!
//! A page has one instance of the module, in a Worker, and each view has an `Engine` of it.
//! The engine holds the element tree, the cascade, box and text layout, beside
//! the views' main-thread scripts in a Worker of the page, and
//! turns the result into UI ops: a stream of create, insert, update-props and
//! layout records that the applier carries out on plain elements. The document
//! and the built-in elements are `web-core-engine`'s. A flush of ops is one
//! `ArrayBuffer`; no `SharedArrayBuffer` and no `Atomics` are needed.
//!
//! What moves the scroll containers is not here: it is TypeScript
//! (`ts/scroll/machine/`), which runs on the page's thread.
//!
//! The wire format is defined once, in `docs/ui-ops.md`, and both the Rust
//! writer here and the TypeScript reader in `ts/ops.ts` follow it.
//!
//! `engine` is the engine over a `web_core_engine` document; `bundle` decodes the
//! sections of a `.web.bundle`; `realm` is what the main-thread
//! script realm's host members need beyond the document (the card's function
//! bodies and boot text, the document claim, the open dispatches);
//! `binding` exposes them to the engine's program and is compiled only for
//! wasm32, so everything else builds and tests natively.

#![cfg_attr(not(test), deny(unreachable_pub))]
#![cfg_attr(
  not(target_arch = "wasm32"),
  allow(
    dead_code,
    unused_imports,
    reason = "`binding`, compiled for wasm32 only, is the caller"
  )
)]

#[cfg(target_arch = "wasm32")]
mod binding;
mod bundle;
mod engine;
#[cfg(test)]
mod fixtures;
mod ops;
mod realm;

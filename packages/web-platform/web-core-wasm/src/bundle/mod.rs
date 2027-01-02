// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Decode the binary style sections of a Lynx web template (`.web.bundle`)
//! into the engine's pre-parsed stylesheet vocabulary.
//!
//! Script chunks (`LepusCode`), `CustomSections` JSON and `Configurations`
//! stay in JavaScript (`ts/engine-realm/container-sources.ts`), so JS source
//! text is never copied into or stored inside WebAssembly linear memory.
#![deny(unsafe_code)]
#![warn(clippy::undocumented_unsafe_blocks)]

mod lower_style;
pub(crate) mod section_url;
pub(crate) mod web;

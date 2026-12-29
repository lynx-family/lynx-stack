// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What a Lynx page is, below the runtime that hosts it.
//!
//! A page reaches the runtime as configuration, Lynx tag names and author
//! style sheets a build step already tokenized. The bundle decoder produces
//! this vocabulary and the runtime mounts it onto an engine document. It owns
//! no JavaScript engine and no thread.
//!
//! The script contract is here too, because it is written against the
//! built-in TypeScript and not against a runtime: the names a chunk is given and the
//! boot text (`script`), the Element PAPI's work over the document
//! (`element`, `record`), the arguments of `Element.animate()`
//! (`animation`), the event dispatch walk and its encoding (`dispatch`), and
//! the primitive values that cross to a realm (`value`).

pub mod animation;
pub mod config;
pub mod dispatch;
pub mod element;
pub mod record;
pub mod script;
pub mod style;
pub mod tag;
pub mod value;

pub use config::PageConfig;
pub use style::{PreparsedDeclaration, PreparsedKeyframe, PreparsedRule, PreparsedStyleSheet};
pub use tag::{document_tag, lynx_tag};

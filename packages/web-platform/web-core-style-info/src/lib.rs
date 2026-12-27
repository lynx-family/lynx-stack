/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

//! The wire types of the `StyleInfo` and `CustomSectionsStyleInfo` sections of
//! a web bundle, serialized with rkyv 0.7.
//!
//! The order and the types of the fields, and the discriminants of the enums,
//! are the wire format: published bundles depend on them.

pub mod css_property;
pub mod css_tokenizer;
pub mod raw_style_info;
pub mod raw_style_info_map;
#[cfg(feature = "validation")]
pub mod validation;

/// Why a style info could not be serialized.
#[cfg(feature = "encode")]
pub type SerializeError = <rkyv::ser::serializers::AllocSerializer<1024> as rkyv::Fallible>::Error;

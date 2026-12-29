// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The primitive values that cross between Rust and a realm's JavaScript.
//!
//! [`HostArgument`] borrows: an argument of a call in either direction, which
//! the binding converts from or to a JavaScript value one by one.
//! [`HostValue`] owns: the answer of a UI method, a status code or a record
//! of fields. Nothing else crosses in this form, so neither has a variant
//! for an object: a value only JavaScript reads stays with the binding.

#[derive(Clone, Debug, PartialEq)]
pub enum HostValue {
  Number(f64),
  String(String),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HostArgument<'a> {
  Undefined,
  Null,
  Boolean(bool),
  Number(f64),
  String(&'a str),
}

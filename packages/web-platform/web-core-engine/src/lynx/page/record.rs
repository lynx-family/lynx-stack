// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The writer half of the `<utf16Length>:<text>` record format every host
//! answer with more than one string field uses: an element's attribute names,
//! its computed style, a list's relevance span and a component method's data.
//! `splitRecord` of `web-core-wasm-builtins/src/record.ts` is the one reader in
//! JavaScript, so whatever answers those members writes through this.

use std::fmt::Write as _;

pub fn write_record_field(record: &mut String, text: &str) {
  let units: usize = text.chars().map(char::len_utf16).sum();
  write!(record, "{units}:").expect("writing to a String cannot fail");
  record.push_str(text);
}

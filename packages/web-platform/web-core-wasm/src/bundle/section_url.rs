// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The URL each section of a container is loaded by, relative to the
//! container's own URL: the one rule
//! `web-core-wasm-builtins/src/section-url.ts` writes in JavaScript, here for Rust.
//!
//! The main-thread realm's synchronous loads are answered under these URLs.

use url::Url;

use crate::bundle::function_body::bare;

fn under(container: &Url, tail: &str) -> Url {
  let mut url = container.clone();
  let path = container.path();
  url.set_path(&format!(
    "{}/{tail}",
    path.strip_suffix('/').unwrap_or(path)
  ));
  url
}

fn encoded(name: &str) -> String {
  url::form_urlencoded::byte_serialize(name.as_bytes())
    .collect::<String>()
    .replace('+', "%20")
}

#[must_use]
pub(crate) fn named_chunk_url(container: &Url, name: &str) -> Url {
  under(container, &format!("{}.js", encoded(bare(name))))
}

#[must_use]
pub(crate) fn named_style_url(container: &Url, key: &str) -> Url {
  under(container, &format!("custom_section/{}.css", encoded(key)))
}

#[must_use]
pub(crate) fn bundle_style_url(container: &Url) -> Url {
  under(container, "style-info.css")
}

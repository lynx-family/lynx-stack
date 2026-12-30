// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The one URL rule a container's sections are named by.
//
// Every section URL lies under the container URL's path with its `?#` suffix
// kept. The engine of the runtime that uses this package registers exactly
// these strings.

/**
 * One section name as the engine percent-encodes it: `form_urlencoded`'s
 * byte serializer, which escapes `!~'()` where `encodeURIComponent` leaves
 * them, and writes a space as `%20` rather than `+`.
 */
export function encodedSection(key: string): string {
  return encodeURIComponent(key).replace(
    /[!~'()]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** A container URL's path and its `?#` suffix, which a section URL goes between. */
function parts(bundleURL: string): [string, string] {
  const suffixAt = bundleURL.search(/[?#]/);
  return suffixAt < 0
    ? [bundleURL, '']
    : [bundleURL.slice(0, suffixAt), bundleURL.slice(suffixAt)];
}

/**
 * The resource URL one named section lives at: the container URL's path, then
 * the encoded section name as a `.js` file, the `?#` suffix kept.
 *
 * One leading `/` is stripped first, so `background` and `/background` — the
 * two spellings a container carries one body under — name one URL.
 */
export function sectionURL(name: string, bundleURL: string): string {
  const [path, suffix] = parts(bundleURL);
  const section = name.startsWith('/') ? name.slice(1) : name;
  return `${path.replace(/\/$/, '')}/${encodedSection(section)}.js${suffix}`;
}

/**
 * The resource URL one named stylesheet lives at: the container URL's path,
 * then `custom_section/` and the encoded section name as a `.css` file, the
 * `?#` suffix kept — the compiler's `CSS` section is `custom_section/CSS.css`.
 */
export function styleSheetURL(key: string, bundleURL: string): string {
  const [path, suffix] = parts(bundleURL);
  return `${path.replace(/\/$/, '')}/custom_section/${
    encodedSection(key)
  }.css${suffix}`;
}

/**
 * The resource URL a container's own StyleInfo lives at: the container URL's
 * path, then `style-info.css`, the `?#` suffix kept. A page adopts its own
 * as the view's listed author sheet and a `<frame src>` boot adopts its
 * card's into the frame's shadow root; a lazy component's is registered and
 * never asked for.
 */
export function bundleStyleSheetURL(bundleURL: string): string {
  const [base, suffix] = parts(bundleURL);
  return `${base.replace(/\/$/, '')}/style-info.css${suffix}`;
}

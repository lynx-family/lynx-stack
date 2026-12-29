// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The one URL rule a container's sections are named by, as a table.
//
// The engine registers every body and stylesheet of a container at
// exactly these strings and the realms ask for them by these, so the two
// halves agree only while the rule does: the same rows are pinned on the Rust
// side, in `src/bundle/section_url.rs`'s unit tests. Each row
// keeps the container's `?#` suffix after what it adds, drops a trailing `/`
// of the container's path, and encodes a section name the way
// `form_urlencoded` does, with a space as `%20`.

import { describe, expect, it } from '@rstest/core';
import {
  bundleStyleSheetURL,
  sectionURL,
  styleSheetURL,
} from '../../ts/builtins/section-url.ts';

const BUNDLE = 'https://cdn.test/app/card.web.bundle';

describe('the container URL rule', () => {
  it('names a section as an encoded .js file under the container', () => {
    expect(sectionURL('background', BUNDLE)).toBe(`${BUNDLE}/background.js`);
    expect(sectionURL('/background', BUNDLE)).toBe(`${BUNDLE}/background.js`);
    expect(sectionURL('A &/中', BUNDLE)).toBe(
      `${BUNDLE}/A%20%26%2F%E4%B8%AD.js`,
    );
    expect(sectionURL('it\'s (x)!~*', BUNDLE)).toBe(
      `${BUNDLE}/it%27s%20%28x%29%21%7E*.js`,
    );
    expect(sectionURL('main-thread', `${BUNDLE}?v=1#f`)).toBe(
      `${BUNDLE}/main-thread.js?v=1#f`,
    );
    expect(sectionURL('root', `${BUNDLE}/`)).toBe(`${BUNDLE}/root.js`);
  });

  it('names a named stylesheet under custom_section/', () => {
    expect(styleSheetURL('CSS', BUNDLE)).toBe(
      `${BUNDLE}/custom_section/CSS.css`,
    );
    expect(styleSheetURL('A &/中', `${BUNDLE}/#entry`))
      .toBe(`${BUNDLE}/custom_section/A%20%26%2F%E4%B8%AD.css#entry`);
  });

  it('names the page\'s own StyleInfo style-info.css', () => {
    expect(bundleStyleSheetURL(BUNDLE)).toBe(`${BUNDLE}/style-info.css`);
    expect(bundleStyleSheetURL(`${BUNDLE}?rev=1`)).toBe(
      `${BUNDLE}/style-info.css?rev=1`,
    );
    expect(bundleStyleSheetURL(`${BUNDLE}/#f`)).toBe(
      `${BUNDLE}/style-info.css#f`,
    );
    // Written as a `<frame src>` names it: a relative container stays
    // relative, for the realm's base to resolve.
    expect(bundleStyleSheetURL('./card.web.bundle?rev=2'))
      .toBe('./card.web.bundle/style-info.css?rev=2');
    expect(sectionURL('root', './card.web.bundle?rev=2')).toBe(
      './card.web.bundle/root.js?rev=2',
    );
  });
});

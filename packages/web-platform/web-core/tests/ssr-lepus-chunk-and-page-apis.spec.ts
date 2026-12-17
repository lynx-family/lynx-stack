// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';

import { encode } from '../ts/encode/webEncoder.js';
import { executeTemplate } from '../ts/server/deploy.js';

function makeBundle(lepusCode: Record<string, string>) {
  return encode({
    styleInfo: {},
    manifest: { '/app-service.js': '' },
    cardType: 'react',
    appType: 'card',
    pageConfig: {
      enableCSSSelector: 'true',
      enableRemoveCSSScope: 'true',
      defaultDisplayLinear: 'false',
      defaultOverflowVisible: 'false',
      enableJSDataProcessor: 'false',
    },
    lepusCode,
    customSections: {},
    elementTemplates: {},
  });
}

describe('SSR __LoadLepusChunk and page Element PAPIs', () => {
  test('loads sibling chunks in strict isolated scopes and preserves FIFO __RenderPage order', () => {
    const buffer = makeBundle({
      root: [
        'const sharedName = "from-root";',
        'lynx.getEngine().addEventListener("__RenderPage", () => {',
        '  const page = __CreatePage("0", 0);',
        '  __AddDataset(page, "source", sharedName);',
        '  const pid = __GetElementUniqueID(page);',
        '  const first = __CreateText(pid);',
        '  __SetID(first, "first");',
        '  __AppendElement(first, __CreateRawText("one"));',
        '  __AppendElement(page, first);',
        '}, { once: true });',
        'const loaded = __LoadLepusChunk("sibling");',
        'if (!loaded) throw new Error("expected sibling chunk to load");',
      ].join('\n'),
      sibling: [
        'const sharedName = "from-sibling";',
        'lynx.getEngine().addEventListener("__RenderPage", (event) => {',
        '  const page = __GetPageElement();',
        '  const reused = __CreatePage("0", 0);',
        '  if (page !== reused) throw new Error("__CreatePage must be idempotent");',
        '  __AddDataset(page, "loaded", sharedName);',
        '  const data = event.data && event.data[0];',
        '  const pid = __GetElementUniqueID(page);',
        '  const second = __CreateText(pid);',
        '  __SetID(second, "second");',
        '  __AppendElement(second, __CreateRawText(data.label));',
        '  __AppendElement(page, second);',
        '});',
      ].join('\n'),
    });

    const html = executeTemplate(
      Buffer.from(buffer),
      { label: 'two' },
      {},
      [],
      false,
      false,
    );
    expect(html).toBeDefined();
    expect(html).toContain('data-source="from-root"');
    expect(html).toContain('data-loaded="from-sibling"');
    expect(html).toContain('id="first"');
    expect(html).toContain('id="second"');
    expect(html).toContain('one');
    expect(html).toContain('two');
    expect(html!.indexOf('id="first"')).toBeLessThan(
      html!.indexOf('id="second"'),
    );
  });

  test('returns false for missing, prototype-key, or non-card dynamicComponentEntry chunks and propagates runtime errors', () => {
    const missingBuffer = makeBundle({
      root: [
        'const results = [',
        '  __LoadLepusChunk("does-not-exist"),',
        '  __LoadLepusChunk("toString"),',
        '  __LoadLepusChunk("sibling", { dynamicComponentEntry: "https://example.com/other.bundle" }),',
        '  __LoadLepusChunk("sibling", { dynamicComponentEntry: "__Card__" }),',
        '];',
        'lynx.getEngine().addEventListener("__RenderPage", () => {',
        '  const page = __CreatePage("0", 0);',
        '  __AddDataset(page, "results", results.join(","));',
        '});',
      ].join('\n'),
      sibling: '/* loaded */',
    });

    const html = executeTemplate(
      Buffer.from(missingBuffer),
      {},
      {},
      [],
      false,
      false,
    );
    expect(html).toContain('data-results="false,false,false,true"');

    const throwingBuffer = makeBundle({
      root: '__LoadLepusChunk("broken");',
      broken: 'throw new Error("boom-from-sibling");',
    });
    expect(() =>
      executeTemplate(Buffer.from(throwingBuffer), {}, {}, [], false, false)
    ).toThrow('boom-from-sibling');
  });

  test('isolates and restores caller module and exports across normal, nested, and throwing sibling loads', () => {
    const buffer = makeBundle({
      root: [
        'module.exports = { owner: "root" };',
        'exports.tag = "root-exports";',
        '__LoadLepusChunk("outer");',
        'let caught = "";',
        'try {',
        '  __LoadLepusChunk("failing");',
        '} catch (err) {',
        '  caught = err.message;',
        '}',
        'lynx.getEngine().addEventListener("__RenderPage", () => {',
        '  const page = __CreatePage("0", 0);',
        '  __AddDataset(page, "owner", module.exports.owner);',
        '  __AddDataset(page, "exportsTag", exports.tag);',
        '  __AddDataset(page, "outerOk", globalThis.__outerRestored ? "yes" : "no");',
        '  __AddDataset(page, "caught", caught);',
        '});',
      ].join('\n'),
      outer: [
        'module.exports = { owner: "outer" };',
        'exports.tag = "outer-exports";',
        '__LoadLepusChunk("inner");',
        'globalThis.__outerRestored = module.exports.owner === "outer" && exports.tag === "outer-exports";',
      ].join('\n'),
      inner: [
        'module.exports = { owner: "inner" };',
        'exports.tag = "inner-exports";',
      ].join('\n'),
      failing: [
        'module.exports = { owner: "failing" };',
        'exports.tag = "failing-exports";',
        'throw new Error("failing-sibling");',
      ].join('\n'),
    });

    const html = executeTemplate(
      Buffer.from(buffer),
      {},
      {},
      [],
      false,
      false,
    );
    expect(html).toContain('data-owner="root"');
    expect(html).toContain('data-exportsTag="root-exports"');
    expect(html).toContain('data-outerOk="yes"');
    expect(html).toContain('data-caught="failing-sibling"');
  });
});

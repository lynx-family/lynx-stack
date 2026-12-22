// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';

import {
  assembleLynxXmlArtifact,
  normalizeLynxXmlArtifact,
} from '../src/index.js';
import { extractLynxXmlArtifact } from '../src/output.js';

const VALID_ARTIFACT = [
  '<!doctype lynx>',
  '<lynx engine-version="4.2">',
  '<style>.root { display: flex; }</style>',
  '<script thread="main">globalThis.processData = () => {};</script>',
  '</lynx>',
].join('\n');

describe('Lynx XML model output', () => {
  test('exposes normalization on the root entry and extraction on the output entry', async () => {
    expect(await import('../src/index.js')).not.toHaveProperty(
      'extractLynxXmlArtifact',
    );
    const output = await import('../src/output.js');
    expect(Object.keys(output).sort()).toEqual([
      'extractLynxXmlArtifact',
      'normalizeLynxXmlArtifact',
      'toNativeLynxXmlArtifact',
    ]);
  });

  test('extracts model responses before assembly', () => {
    const options = {};
    const source = VALID_ARTIFACT
      .replace(
        'globalThis.processData = () => {};',
        'LynxRuntime.onRenderPage(() => {});',
      )
      .replace('<style>', '<page><view/></page><style>');
    const expected = assembleLynxXmlArtifact(source, options);
    const response = `Here you go:\n\`\`\`xml\n${source}\n\`\`\``;
    expect(assembleLynxXmlArtifact(response, options)).toEqual(expected);
    expect(assembleLynxXmlArtifact(
      response.replace('<!doctype lynx>\n', ''),
      options,
    )).toEqual(expected);
    expect(normalizeLynxXmlArtifact(expected.text)).toBe(expected.text);
  });

  test('extracts a canonical artifact from a fenced response', () => {
    const response = `Here you go:\n\`\`\`xml\n${VALID_ARTIFACT}\n\`\`\``;
    expect(extractLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
    expect(normalizeLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
  });

  test('keeps an in-progress artifact available to streaming clients', () => {
    expect(extractLynxXmlArtifact(
      '<!doctype lynx>\n<lynx engine-version="4.2">',
    )).toBe('<!doctype lynx>\n<lynx engine-version="4.2">');
  });

  test('repairs a missing doctype when the Lynx root is present', () => {
    const withoutDoctype = VALID_ARTIFACT.replace(/^<!doctype lynx>\n/u, '');
    expect(normalizeLynxXmlArtifact(withoutDoctype)).toBe(VALID_ARTIFACT);
  });

  test('returns no source when extraction cannot find a document', () => {
    expect(extractLynxXmlArtifact('No source')).toBe('');
    expect(extractLynxXmlArtifact('Embed in <lynx-view>')).toBe('');
  });

  test('ignores <lynx-view> tags in prose before a rootless <lynx> document', () => {
    const withoutDoctype = VALID_ARTIFACT.replace(/^<!doctype lynx>\n/u, '');
    const response = `Embed in <lynx-view>:\n${withoutDoctype}`;
    expect(extractLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
    expect(normalizeLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
  });

  test.each([
    [
      VALID_ARTIFACT.replace('</lynx>', ''),
      'missing the closing </lynx> tag',
    ],
    [
      VALID_ARTIFACT.replace(' engine-version="4.2"', ''),
      '\'<lynx>\' requires exactly one non-empty \'engine-version\' attribute',
    ],
    [
      VALID_ARTIFACT.replace(
        '</lynx>',
        '<script thread="main"></script></lynx>',
      ),
      'duplicate \'<script thread="main">\' section',
    ],
    [
      VALID_ARTIFACT.replace('</script>', ''),
      'missing closing tag \'</script>\'',
    ],
  ])('rejects a broken document contract: %s', (source, error) => {
    expect(() => normalizeLynxXmlArtifact(source)).toThrow(error);
  });

  test('accepts valid root config attributes and delegates invalid root attributes to the parser', () => {
    const withConfig = VALID_ARTIFACT.replace(
      '<lynx engine-version="4.2">',
      '<lynx engine-version="4.2" config=\'{"enableAsyncRequestImage":true}\'>',
    );
    expect(normalizeLynxXmlArtifact(withConfig)).toBe(withConfig);

    const reorderedConfig = VALID_ARTIFACT.replace(
      '<lynx engine-version="4.2">',
      '<lynx config=\'{"label":"a>b"}\' engine-version="4.2">',
    );
    expect(normalizeLynxXmlArtifact(reorderedConfig)).toBe(reorderedConfig);

    for (
      const [rootTag, expected] of [
        [
          '<lynx engine-version="4.2" config=\'[]\'>',
          '\'config\' must be a JSON object',
        ],
        [
          '<lynx engine-version="4.2" config=\'{bad}\'>',
          'invalid JSON in \'config\' attribute',
        ],
        [
          '<lynx engine-version="4.2" unknown="1">',
          'invalid \'<lynx>\' attribute',
        ],
      ] as const
    ) {
      expect(() =>
        normalizeLynxXmlArtifact(
          VALID_ARTIFACT.replace('<lynx engine-version="4.2">', rootTag),
        )
      ).toThrow(expected);
    }
  });

  test('leaves JavaScript and CSS parsing to the consumer', () => {
    const source = VALID_ARTIFACT
      .replace('globalThis.processData = () => {};', 'const broken = ;')
      .replace('.root { display: flex; }', '.root {');
    expect(normalizeLynxXmlArtifact(source)).toBe(source);
  });

  test('rejects incomplete and non-canonical final artifacts', () => {
    expect(() => normalizeLynxXmlArtifact('No source')).toThrow(
      'returned no <!doctype lynx> artifact',
    );
    expect(() =>
      normalizeLynxXmlArtifact(
        '<!doctype lynx><lynx engine-version="4.2"></lynx>',
      )
    ).toThrow('missing \'<script');
    expect(() =>
      normalizeLynxXmlArtifact(
        '<!doctype lynx><lynx engine-version="4.2">'
          + '<script thread="main"><![CDATA[bad]]></script></lynx>',
      )
    ).toThrow('must not use CDATA');
  });

  test('validates declarative <page> semantics during normalization', () => {
    const validPage =
      '<!doctype lynx>\n<lynx engine-version="4.2">\n<page class="root"><text>Hello</text></page>\n</lynx>';
    expect(normalizeLynxXmlArtifact(validPage)).toBe(validPage);

    expect(() =>
      normalizeLynxXmlArtifact(
        '<!doctype lynx><lynx engine-version="4.2"><page><view>bare text</view></page></lynx>',
      )
    ).toThrow('<text>');
    expect(() =>
      normalizeLynxXmlArtifact(
        '<!doctype lynx><lynx engine-version="4.2"><page><view onclick="go" /></page></lynx>',
      )
    ).toThrow('onclick');
  });
});

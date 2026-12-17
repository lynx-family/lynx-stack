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
  test('exposes normalization while keeping extraction internal', async () => {
    expect(await import('../src/index.js')).not.toHaveProperty(
      'extractLynxXmlArtifact',
    );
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

  test('ignores prose mentions and earlier invalid/incomplete fences when extracting', () => {
    const response = [
      'Here is your <!doctype lynx> artifact:',
      '```txt',
      '<lynx>',
      '```',
      '',
      'Skeleton:',
      '```xml',
      '<lynx engine-version="4.2"><style>.root {}</style></lynx>',
      '```',
      '',
      'Invalid root:',
      '```xml',
      '<lynx><script thread="main">1;</script></lynx>',
      '```',
      '',
      '```xml',
      VALID_ARTIFACT,
      '```',
      'Make sure it closes with </lynx>.',
    ].join('\n');
    expect(extractLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
    expect(normalizeLynxXmlArtifact(response)).toBe(VALID_ARTIFACT);
  });

  test('prefers a complete unfenced artifact over an earlier invalid closed fence', () => {
    const response = [
      '```xml',
      '<lynx></lynx>',
      '```',
      '',
      VALID_ARTIFACT,
    ].join('\n');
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
});

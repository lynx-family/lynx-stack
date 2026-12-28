// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';

import {
  GENUI_CSS_ALLOWED_PROPERTIES,
  GENUI_CSS_FORBIDDEN_PROPERTIES,
} from '../src/genui-policy.js';
import {
  LYNX_XML_ENGINE_VERSION,
  LYNX_XML_SYSTEM_PROMPT,
  buildLynxXmlSystemPrompt,
} from '../src/index.js';
import type { BuildLynxXmlSystemPromptOptions } from '../src/index.js';

const PROMPT_MODES: [string, BuildLynxXmlSystemPromptOptions][] = [
  ['page', {}],
  ['style-preset', { stylePreset: 'default' }],
];

describe('buildLynxXmlSystemPrompt', () => {
  test.each(PROMPT_MODES)(
    'matches the complete prompt for %s',
    async (mode, options) => {
      // Snapshot the exact model input, including section order and whitespace.
      await expect(buildLynxXmlSystemPrompt(options)).toMatchFileSnapshot(
        `./__snapshots__/prompt/${mode}.snap.txt`,
      );
    },
  );

  test.each(PROMPT_MODES)(
    'defaults to scrolling with only an explicit single-screen exception for %s',
    (_mode, options) => {
      // Guard the policy separately so updating snapshots cannot relax it.
      const contract = buildLynxXmlSystemPrompt(options)
        .split('Lynx XML adaptation contract:\n')[1]!
        .split('\n\nArtifact boundaries:')[0]!
        .replace(/\s+/gu, ' ');

      expect(contract).toContain(
        'Default to a vertical scroll view, including when content height is uncertain.',
      );
      expect(contract).toContain(
        'Use a non-scrolling root only when the user explicitly requests a fixed single-screen layout',
      );
      expect(contract).toContain(
        'fitting one viewport alone is not an exception.',
      );
      expect(contract).not.toContain('only if content fits one viewport');
    },
  );

  test('keeps the exported prompts aligned with their generation modes', () => {
    expect(LYNX_XML_ENGINE_VERSION).toBe('4.2');
    expect(LYNX_XML_SYSTEM_PROMPT).toBe(buildLynxXmlSystemPrompt());
  });

  test('treats explicitly disabled features as the default mode', () => {
    expect(buildLynxXmlSystemPrompt({
      stylePreset: false,
    })).toBe(LYNX_XML_SYSTEM_PROMPT);
  });

  test.each(PROMPT_MODES)(
    'keeps main-thread authoring rules without skill tooling in %s',
    (_mode, options) => {
      const prompt = buildLynxXmlSystemPrompt(options);
      expect(prompt).toContain('`lynx.SystemInfo` on the main thread');
      expect(prompt).toContain('`Intl` is not built in');
      expect(prompt).not.toMatch(
        /globalThis\.SystemInfo|NativeModules|thread="background"|getJSContext|cross-thread|Rspeedy|assets\/examples|SKILL_DIR|check-lynxml|--json/u,
      );
      expect(prompt).toContain('`event.ref`');
    },
  );

  test.each(PROMPT_MODES)(
    'preserves the GenUI CSS property lists for %s',
    (_mode, options) => {
      // Independently lock the size, uniqueness, and disjointness of the
      // allowlist and forbidden list so accidental edits cannot pass silently.
      const allowedProps = GENUI_CSS_ALLOWED_PROPERTIES.split(',')
        .map(prop => prop.trim())
        .filter(Boolean);
      const forbiddenProps = GENUI_CSS_FORBIDDEN_PROPERTIES.split(',')
        .map(prop => prop.trim())
        .filter(Boolean);
      expect(allowedProps).toHaveLength(72);
      expect(new Set(allowedProps).size).toBe(72);
      expect(forbiddenProps).toHaveLength(14);
      expect(new Set(forbiddenProps).size).toBe(14);
      for (const prop of forbiddenProps) {
        expect(allowedProps).not.toContain(prop);
      }

      const prompt = buildLynxXmlSystemPrompt(options);
      const section = prompt.split('#### CSS Property Allowlist\n')[1]!
        .split('#### Responsive Sizing')[0]!;
      const [allowed, forbidden] = section.split(
        'Never emit these properties:',
      );
      expect(allowed).toContain(GENUI_CSS_ALLOWED_PROPERTIES);
      expect(forbidden).toContain(GENUI_CSS_FORBIDDEN_PROPERTIES);
      expect(prompt).not.toContain('```');
    },
  );

  test.each(PROMPT_MODES)(
    'selects compatible page and lifecycle APIs for %s',
    (_mode, options) => {
      const prompt = buildLynxXmlSystemPrompt(options);
      expect(prompt).not.toMatch(
        /<template>|createFragment|definePage|ctx\.|genui-page|var LynxRuntime/u,
      );
      expect(prompt).toContain('__AddEventListener');
      expect(prompt).toContain('__RemoveEventListener');
      expect(prompt).toContain('opaque main-thread handle');
      expect(prompt).toContain('__SetAttribute');
      expect(prompt).toContain('one <page class="..."> directly inside <lynx>');
      expect(prompt).toContain('__GetPageElement()');
      expect(prompt).toContain('__QuerySelector(page, "#count", {})');
      expect(prompt).not.toMatch(
        /__CreatePage|Do not put UI markup|create the initial Element PAPI tree/u,
      );
      expect(prompt).toContain('LynxRuntime.onRenderPage');
      expect(prompt).toContain('LynxRuntime.onUpdateData');
      expect(prompt).toContain('LynxRuntime.flushElementTree(options)');
      expect(prompt).toContain('LynxRuntime.requestNextFlush()');
      expect(prompt).toContain(
        'never mutate tree membership or flush synchronously; defer structural edits with the flush into requestAnimationFrame, or coalesce property/class flushes into the next frame with LynxRuntime.requestNextFlush()',
      );
      expect(prompt).toContain('LynxRuntime.onDestroy');
      expect(prompt).toContain('#### Host Callback Reentrancy');
      expect(prompt).toContain('Never mutate tree membership');
      expect(prompt).not.toMatch(
        /getEngine|getNative|__FlushElementTree|__RenderPage|__DestroyLifetime/u,
      );
      expect(prompt).toContain('## GenUI Source Block Policy');
      expect(prompt).toContain(
        'Do not emit `<script src>`, `<style src>`, or `<base>`.',
      );
      expect(prompt).toContain('## GenUI Style Policy');
      expect(prompt).not.toContain('display: linear');
      expect(prompt).toContain(
        '### @lynx-js/lynx-xml/skill/references/page.md',
      );
      expect(prompt).toContain(
        '### @lynx-js/skill-vanilla-lynx/references/element-papi.md',
      );
      expect(prompt).toContain(
        '### @lynx-js/skill-vanilla-lynx/references/element-events.md',
      );
      expect(prompt).toContain('__CreateElement(tag: string, pageId: number)');
      expect(prompt).toContain('__CreateElement(tag, pageId)');
      expect(prompt).not.toMatch(
        /__CreateEvent|__DispatchEvent|__StopPropagation|__StopImmediatePropagation/u,
      );
    },
  );

  test('supports a validated engine version and caller appendix', () => {
    const prompt = buildLynxXmlSystemPrompt({
      engineVersion: ' 5.1 ',
      appendix: '  Prefer a compact information hierarchy.  ',
    });

    expect(prompt).toContain(
      'Set the <lynx> root\'s engine-version to "5.1".',
    );
    expect(prompt).not.toContain(
      'Set the <lynx> root\'s engine-version to "4.2".',
    );
    expect(prompt.endsWith('Prefer a compact information hierarchy.')).toBe(
      true,
    );
  });

  test.each(['', 'latest', '4.x', '4.2" other="value'])(
    'rejects invalid engine version %j',
    engineVersion => {
      expect(() => buildLynxXmlSystemPrompt({ engineVersion })).toThrow(
        'Invalid Lynx engine version',
      );
    },
  );

  test('ignores an empty appendix', () => {
    expect(buildLynxXmlSystemPrompt({ appendix: '  ' })).toBe(
      LYNX_XML_SYSTEM_PROMPT,
    );
  });

  test('supports overriding or omitting the raw-artifact output instruction', () => {
    const replaced = buildLynxXmlSystemPrompt({
      outputInstruction: '  Put the raw artifact in the JSON source field.  ',
    });
    expect(replaced).toContain(
      'GenUI output requirements:\n- Put the raw artifact in the JSON source field.\n- Generate in main-thread-only mode:',
    );
    expect(replaced).not.toContain('Return only the raw artifact.');

    const omitted = buildLynxXmlSystemPrompt({ outputInstruction: false });
    expect(omitted).toContain(
      'GenUI output requirements:\n- Generate in main-thread-only mode:',
    );
    expect(omitted).not.toContain('Return only the raw artifact.');

    for (const invalid of ['', '   ']) {
      expect(() => buildLynxXmlSystemPrompt({ outputInstruction: invalid }))
        .toThrow('Invalid output instruction');
    }
  });
});

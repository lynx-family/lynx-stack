// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';

import styleReference from '@lynx-js/skill-vanilla-lynx/references/style.md?raw';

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
      expect(prompt).toContain(
        '`LynxRuntime.getSystemInfo()` on the main thread',
      );
      expect(prompt).not.toContain('lynx.SystemInfo');
      expect(prompt).toContain('`Intl` is not built in');
      expect(prompt).not.toMatch(
        /globalThis\.SystemInfo|NativeModules|thread="background"|getJSContext|cross-thread|Rspeedy|assets\/examples|SKILL_DIR|check-lynxml|--json/u,
      );
      expect(prompt).toContain('`event.ref`');
    },
  );

  test.each(PROMPT_MODES)(
    'preserves the upstream CSS property lists for %s',
    (_mode, options) => {
      // Keep this independent of snapshots so an update cannot silently bless
      // accidentally dropped allowed or forbidden properties.
      const propertyLists = [
        ...styleReference.matchAll(/```text\n([\s\S]*?)\n```/gu),
      ].map(match => match[1]!);
      expect(propertyLists).toHaveLength(2);

      const prompt = buildLynxXmlSystemPrompt(options);
      const section = prompt.split('#### CSS Property Allowlist\n')[1]!
        .split('#### Responsive Sizing')[0]!;
      const [allowed, forbidden] = section.split(
        'Never emit these properties:',
      );
      expect(allowed).toContain(propertyLists[0]);
      expect(forbidden).toContain(propertyLists[1]);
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
      expect(prompt).not.toContain('source-blocks.md');
      expect(prompt).toContain(
        '### @lynx-js/lynx-xml/skill/references/page.md',
      );
      expect(prompt).toContain(
        '### @lynx-js/skill-vanilla-lynx/references/element-papi.md',
      );
      expect(prompt).toContain(
        '### @lynx-js/skill-vanilla-lynx/references/element-events.md',
      );
      expect(prompt).toContain(
        '### @lynx-js/skill-vanilla-lynx/references/style.md',
      );
      expect(prompt).toContain('__CreateElement(tag: string, pageId: number)');
      expect(prompt).toContain('__CreateElement(tag, pageId)');
      expect(prompt).toContain('built-in <svg> leaf element');
      expect(prompt).toContain('#### SVG Graphics');
      expect(prompt).toContain('<x-input>/<x-textarea>');
      expect(prompt).toContain('text-maxline="N"');
      expect(prompt).toContain('never as XML attributes');
      expect(prompt).toContain('must use position: fixed');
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

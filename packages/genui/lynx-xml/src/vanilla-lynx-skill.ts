// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import pageReference from '@lynx-js/lynx-xml/skill/references/page.md?raw';
import sourceBlocksReference from '@lynx-js/lynx-xml/skill/references/source-blocks.md?raw';
import elementEventsReference from '@lynx-js/skill-vanilla-lynx/references/element-events.md?raw';
import elementPapiReference from '@lynx-js/skill-vanilla-lynx/references/element-papi.md?raw';
import styleReference from '@lynx-js/skill-vanilla-lynx/references/style.md?raw';

interface SharedReference {
  label: string;
  markdown: string;
}

const SHARED_REFERENCES: SharedReference[] = [
  {
    label: '@lynx-js/lynx-xml/skill/references/source-blocks.md',
    markdown: sourceBlocksReference,
  },
  {
    label: '@lynx-js/lynx-xml/skill/references/page.md',
    markdown: pageReference,
  },
  {
    label: '@lynx-js/skill-vanilla-lynx/references/element-papi.md',
    markdown: elementPapiReference,
  },
  {
    label: '@lynx-js/skill-vanilla-lynx/references/element-events.md',
    markdown: elementEventsReference,
  },
  {
    label: '@lynx-js/skill-vanilla-lynx/references/style.md',
    markdown: styleReference,
  },
];

/** Shared format, Element PAPI, event, and style facts bundled without semantic rewriting. */
export const VANILLA_LYNX_SKILL_GUIDANCE: string =
  /*#__PURE__*/ buildSharedGuidance();

function buildSharedGuidance(): string {
  const sections = SHARED_REFERENCES.map(({ label, markdown }) => {
    const formatted = demoteHeadings(
      stripFencedExamples(stripDocumentTitle(normalizeMarkdown(markdown))),
    );
    return `### ${label}\n\n${formatted}`;
  });

  return `
## Imported Lynx XML and Vanilla Lynx guidance

The following standalone reference documents are bundled directly from
\`@lynx-js/lynx-xml\` and \`@lynx-js/skill-vanilla-lynx\`. They are the source
of truth for Lynx XML source blocks, declarative \`<page>\` rules, Element PAPI,
element events, and Lynx styling behavior unless the GenUI adaptation contract
overrides them. Code examples are omitted to keep the generation prompt focused;
normative plain-text property lists and surrounding rules are preserved.

${sections.join('\n\n')}
`.trim();
}

function normalizeMarkdown(markdown: string): string {
  // Aligned Markdown tables otherwise add padding to every generated prompt.
  return markdown
    .replace(/\r\n?/gu, '\n')
    .replace(/ {2,}\|/gu, ' |')
    .replace(/\| -{4,}(?= \|)/gu, '| ---')
    .trim();
}

function stripDocumentTitle(markdown: string): string {
  return markdown.replace(/^# [^\n]+\n+/u, '').trim();
}

function stripFencedExamples(markdown: string): string {
  return markdown
    .replace(
      /(:[ \t]*\n+)?^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gmu,
      (
        _match,
        colon: string | undefined,
        language: string,
        content: string,
      ) =>
        // Style reference uses text fences for normative CSS property lists.
        language.trim() === 'text'
          ? `${colon ?? ''}${content.trimEnd()}`
          : (colon ? '.' : ''),
    )
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function demoteHeadings(markdown: string): string {
  return markdown
    .replace(/^### /gmu, '##### ')
    .replace(/^## /gmu, '#### ');
}

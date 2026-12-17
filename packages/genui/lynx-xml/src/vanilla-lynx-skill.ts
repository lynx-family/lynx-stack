// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import eventReference from '@lynx-js/skill-vanilla-lynx/references/event.md?raw';
import lynxXmlReference from '@lynx-js/skill-vanilla-lynx/references/lynxml.md?raw';
import mainThreadReference from '@lynx-js/skill-vanilla-lynx/references/main-thread.md?raw';
import styleReference from '@lynx-js/skill-vanilla-lynx/references/style.md?raw';
import vanillaLynxSkill from '@lynx-js/skill-vanilla-lynx/SKILL.md?raw';

const SKILL_PACKAGE_NAME = '@lynx-js/skill-vanilla-lynx';

interface SkillReferenceSelection {
  file: string;
  markdown: string;
  sections: string[];
  omitLineContaining?: string;
}

const REFERENCE_SELECTIONS: SkillReferenceSelection[] = [
  {
    file: 'SKILL.md',
    markdown: vanillaLynxSkill,
    sections: ['Core Rules'],
  },
  {
    file: 'references/lynxml.md',
    markdown: lynxXmlReference,
    sections: ['Document Contract', 'Manual Checks'],
  },
  {
    file: 'references/main-thread.md',
    markdown: mainThreadReference,
    sections: [
      'Element PAPI Surface',
      'Text Updates',
      'Image Updates',
      'Incremental Updates',
      'Bind Element Events',
    ],
    omitLineContaining: 'processData',
  },
  {
    file: 'references/event.md',
    markdown: eventReference,
    sections: [
      'Element Listener Contracts',
    ],
    omitLineContaining: '__SSRHydrate',
  },
  {
    file: 'references/style.md',
    markdown: styleReference,
    sections: [
      'Runtime Style Application',
      'Strict Authoring Rules',
      'Web Margin Collapse Migration — High Priority',
      'Runtime Transform Geometry',
      'CSS Property Allowlist',
      'Responsive Sizing',
      'Images',
    ],
  },
];

let cachedGuidance: string | undefined;

/** Lazily assemble and cache shared guidance bundled from `@lynx-js/skill-vanilla-lynx`. */
export function getVanillaLynxSkillGuidance(): string {
  cachedGuidance ??= buildSkillGuidance();
  return cachedGuidance;
}

function buildSkillGuidance(): string {
  const references = REFERENCE_SELECTIONS.map(selection => {
    const sections = selection.sections.map(sectionName => {
      let section = extractLevelTwoSection(
        selection.markdown,
        sectionName,
        selection.file,
      );
      section = stripFencedExamples(section);
      if (selection.file === 'references/style.md') {
        section = section.replace(
          'In Rspeedy main-thread code (or when targeting older Lynx versions without CSS `pointer-events` support)',
          'When targeting older Lynx versions without CSS `pointer-events` support',
        );
      } else {
        section = keepMainThreadGuidance(section);
      }
      section = stripExternalSkillLinks(section);
      if (selection.omitLineContaining) {
        section = omitLinesContaining(section, selection.omitLineContaining);
      }
      section = section.split('\n').filter(line =>
        !line.startsWith('- Put source blocks')
        && !line.startsWith('- Do not put UI markup')
        && !line.startsWith('- Create the page root')
        && !line.includes('__CreatePage')
      ).join('\n').replace(
        'create the initial Element PAPI tree',
        'bind the declared page',
      );
      section = section.replaceAll(
        '__FlushElementTree()',
        'LynxRuntime.flushElementTree()',
      )
        .replaceAll('__DestroyLifetime', 'LynxRuntime.onDestroy')
        .replaceAll('__RenderPage', 'LynxRuntime.onRenderPage');
      return demoteHeadings(section);
    });

    return `### ${selection.file}\n\n${sections.join('\n\n')}`;
  });

  return `
## Imported Vanilla Lynx guidance

The following selected guidance is bundled from ${SKILL_PACKAGE_NAME}. It is
the source of truth for Element PAPI, lifecycle, local events,
and Lynx styling behavior unless the later Lynx XML adaptation contract
explicitly overrides it. Code examples are omitted to keep the generation
prompt focused; plain-text constraint lists and surrounding rules are preserved.

${references.join('\n\n')}
`.trim();
}

function extractLevelTwoSection(
  markdown: string,
  heading: string,
  file: string,
): string {
  const normalized = normalizeMarkdown(markdown);
  const lines = normalized.split('\n');
  const marker = `## ${heading}`;
  const start = lines.findIndex(line => line === marker);
  if (start < 0) {
    throw new Error(
      `[genui-lynx-xml] Missing section ${JSON.stringify(heading)} in ${file}.`,
    );
  }

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]?.startsWith('## ')) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}

function normalizeMarkdown(markdown: string): string {
  // Aligned Markdown tables otherwise add padding to every generated prompt.
  return markdown.replace(/\r\n?/gu, '\n').replace(/ {2,}\|/gu, ' |').trim();
}

function stripFencedExamples(markdown: string): string {
  return markdown
    .replace(
      /(^|\n)([^\n]*):\n\n```(?!text\b)[^\n]*\n[\s\S]*?^```[ \t]*$/gmu,
      (_match, leading: string, intro: string) =>
        /\bexamples? below\b|^Bind a lightweight main-thread handler\b/iu.test(
            intro,
          )
          ? leading
          : `${leading}${intro}.`,
    )
    .replace(
      /^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gmu,
      (_match, language: string, content: string) =>
        // The skill uses text fences for normative CSS property lists.
        language.trim() === 'text' ? content.trimEnd() : '',
    )
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function stripExternalSkillLinks(markdown: string): string {
  return markdown
    .replace(
      /^All Element PAPI APIs available on the main thread can be found in \[[^\]]+\]\([^)]+\)\.\n*/mu,
      '',
    )
    .replace(/ ?See \[[^\]]+\]\((?!https?:)[^)]+\)[^\n]*?\.(?=\s|$)/gu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function keepMainThreadGuidance(markdown: string): string {
  // The skill mixes both thread modes in paragraphs and table rows.
  // Preserve their main-thread clauses before dropping the remaining guidance.
  // Style guidance bypasses this filter: CSS background properties are valid.
  return markdown
    .replace(
      ', `requestAnimationFrame`/`cancelAnimationFrame`, and background-only `SystemInfo`/`NativeModules`/`fetch`',
      ', and `requestAnimationFrame`/`cancelAnimationFrame`',
    )
    .replace(
      'global `SystemInfo` (or `globalThis.SystemInfo`) on the background thread and ',
      '',
    )
    .replace(/ See \[runtime sources and framework aliases\].*/u, '')
    .replace(/^- For a complete authoring request,.*\n/mu, '')
    .replace(' or `main-thread.ts` for Rspeedy', '')
    .replace(
      'the paired script contexts for app messages',
      'the local context for app messages',
    )
    .replace('local or cross-thread messages', 'local messages')
    .replace(/^For script-to-script messages, [^.]+\. /mu, '')
    .replace(
      /[.;] (?:Never call Element PAPI APIs|Background-thread source|Keep cross-thread payloads|background cleanup|A background script)\b[^\n]*/gu,
      '.',
    )
    .replaceAll(', then optional `<script thread="background">`', '')
    .split('\n')
    .filter(line => !/\bbackground\b|cross-thread/iu.test(line))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function omitLinesContaining(markdown: string, value: string): string {
  return markdown
    .split('\n')
    .filter(line => !line.includes(value))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

function demoteHeadings(markdown: string): string {
  return markdown
    .replace(/^### /gmu, '##### ')
    .replace(/^## /gmu, '#### ');
}

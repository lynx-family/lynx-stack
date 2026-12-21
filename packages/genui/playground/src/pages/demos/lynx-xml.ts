// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { html } from '@codemirror/lang-html';

import type { DemosListSource } from './DemosList.js';
import type { DemosPageSource } from './type.js';
import counterSource from '../../mock/lynx-xml/counter.lynxml?raw';
import productCardSource from '../../mock/lynx-xml/product-card.lynxml?raw';
import todoListSource from '../../mock/lynx-xml/todo-list.lynxml?raw';
import travelPlanSource from '../../mock/lynx-xml/travel-plan.lynxml?raw';
import weatherCardSource from '../../mock/lynx-xml/weather-card.lynxml?raw';
import { assembleLynxXmlExample } from '../../mock/lynx-xml.js';
import { buildLynxXmlRenderUrl } from '../../utils/renderUrl.js';

export interface LynxXmlScenario {
  id: string;
  title: string;
  description: string;
  badge: string;
  sourcePath: string;
  source: string;
  authoredSource: string;
}

interface LynxXmlPreviewInput {
  source: string;
  sourcePath?: string;
}

const htmlExtensions = [html({ autoCloseTags: false, selfClosingTags: true })];

export const LYNX_XML_SCENARIOS: readonly LynxXmlScenario[] = [
  {
    id: 'counter',
    title: 'Counter',
    description:
      'Tracks a daily goal with local taps, host data updates and preset styles.',
    badge: 'StylePreset',
    authoredSource: counterSource,
  },
  {
    id: 'travel-plan',
    title: 'Travel Plan',
    description:
      'Switches days and replaces the complete itinerary subtree on selection.',
    badge: 'Re-render',
    authoredSource: travelPlanSource,
  },
  {
    id: 'product-card',
    title: 'Product Card',
    description:
      'Selects a color, changes quantity, and confirms a purchase action.',
    badge: 'Selection',
    authoredSource: productCardSource,
  },
  {
    id: 'weather-card',
    title: 'Weather Card',
    description:
      'Computes a forecast on the background thread and returns a UI patch.',
    badge: 'Background',
    authoredSource: weatherCardSource,
  },
  {
    id: 'todo-list',
    title: 'Todo List',
    description:
      'Adds, filters and toggles tasks while reusing the existing rows.',
    badge: 'Dynamic list',
    authoredSource: todoListSource,
  },
].map(scenario => ({
  ...scenario,
  sourcePath: `demos/lynx-xml/${scenario.id}.lynxml`,
  source: assembleLynxXmlExample(scenario.id, scenario.authoredSource),
}));

export const LYNX_XML_DEMOS_LIST_SOURCE = {
  title: 'Lynx XML Showcase',
  description:
    'Explore declarative <page> layouts with LynxRuntime events and Element PAPI updates.',
  scenarios: LYNX_XML_SCENARIOS,
  sections: [
    {
      id: 'typical-apps',
      title: 'Examples',
      scenarios: LYNX_XML_SCENARIOS,
      layout: 'flow',
    },
  ],
  createPreviewUrl({ baseUrl, scenario, theme }) {
    return buildLynxXmlRenderUrl({
      sourceUrl: new URL(scenario.sourcePath, baseUrl).toString(),
      exampleId: scenario.id,
      theme,
    }, baseUrl);
  },
  createResetKey({ protocol, theme }) {
    return `${protocol.name}|${theme}`;
  },
} satisfies DemosListSource<LynxXmlScenario>;

export function findLynxXmlScenario(id?: string): LynxXmlScenario | undefined {
  if (!id) return undefined;
  // Keep previously shared counter URLs working after merging the variants.
  const key =
    ['template-counter', 'style-preset-counter', 'script-reuse-counter']
        .includes(id)
      ? 'counter'
      : id;
  return LYNX_XML_SCENARIOS.find(scenario => scenario.id === key);
}

export const LYNX_XML_DEMOS_PAGE_SOURCE = {
  scenarios: LYNX_XML_SCENARIOS,
  sections: LYNX_XML_DEMOS_LIST_SOURCE.sections,
  findScenario: findLynxXmlScenario,
  getEditorValue(scenario) {
    return scenario.authoredSource;
  },
  createScenarioPreviewInput(scenario) {
    return {
      source: scenario.source,
      sourcePath: scenario.sourcePath,
    };
  },
  commit({ editorEdited, editorValue, scenario }) {
    if (!editorValue.trim()) return { error: 'Lynx XML source is empty.' };
    let source: string;
    try {
      source = assembleLynxXmlExample(scenario?.id, editorValue);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    return {
      value: {
        previewInput: {
          source,
          sourcePath: !editorEdited && scenario?.authoredSource === editorValue
            ? scenario.sourcePath
            : undefined,
        },
        playbackChunks: [],
        meta: undefined,
      },
    };
  },
  createPreviewSource({ input, theme }) {
    return {
      kind: 'lynx-xml',
      source: input.source,
      sourcePath: input.sourcePath,
      theme,
    };
  },
  formatPlaybackChunk(chunk) {
    return chunk;
  },
  playback: false,
  emptyEditorValue: '',
  emptyPlaybackError: 'Lynx XML artifacts are rendered as a whole.',
  resetPlaybackOnFill: true,
  editor: {
    title: 'Lynx XML Source',
    badge: 'XML',
    iconOnlyActions: true,
    defaultView: 'original',
    views: [
      {
        id: 'original',
        label: 'Original',
        title: 'Edit the authored Lynx XML source',
        editable: true,
        getValue: ({ editorValue }) => editorValue,
      },
      {
        id: 'transformed',
        label: 'Transformed',
        title: 'Inspect the assembled Lynx XML used for rendering',
        editable: false,
        getValue: ({ editorValue, scenario }) => {
          if (!editorValue.trim()) return '';
          try {
            return assembleLynxXmlExample(scenario?.id, editorValue);
          } catch (error) {
            return `Conversion failed: ${
              error instanceof Error ? error.message : String(error)
            }`;
          }
        },
      },
    ],
    basicSetup: {
      lineNumbers: true,
      foldGutter: true,
      bracketMatching: true,
      closeBrackets: true,
      autocompletion: false,
    },
    extensions: htmlExtensions,
    splitterAriaLabel: 'Resize Playback and Lynx XML panels',
    panelResizeAriaLabel: 'Resize Lynx XML and preview panels',
    emptyPreviewTitle: 'Select a Lynx XML example to preview',
  },
} satisfies DemosPageSource<
  LynxXmlScenario,
  LynxXmlPreviewInput,
  string,
  undefined
>;

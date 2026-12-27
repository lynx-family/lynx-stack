// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';
import * as CSS from '@lynx-js/css-serializer';
import {
  encode,
  encodeLynxXML,
  type TasmJSONInfo,
} from '../ts/encode/index.js';
import { TemplateSectionLabel } from '../ts/constants.js';
import { readBundleSection } from '../ts/client/mainthread/hotUpdateStyleSheet.js';
import type {
  LoadTemplateMessage,
  MainMessage,
} from '../ts/client/decodeWorker/types.js';

type Message = MainMessage<TemplateSectionLabel>;

const {
  Configurations,
  CustomSections,
  CustomSectionsStyleInfo,
  LepusCode,
  Manifest,
  StyleInfo,
} = TemplateSectionLabel;

// No `TemplateManager` is imported here, so the worker never receives the
// `init` message unless a test posts it.
const worker = new Worker('decode.worker.js');
await import('../ts/client/decodeWorker/decode.worker.js');

const tasm: TasmJSONInfo = {
  styleInfo: { '0': CSS.parse('.a{color:red;width:10rpx}').root },
  manifest: { '/app-service.js': 'globalThis.__bts = 1;' },
  cardType: 'react',
  appType: 'card',
  pageConfig: { enableCSSSelector: true },
  lepusCode: { root: 'globalThis.__mts = 1;' },
  customSections: {
    data: { content: 'text' },
    CSS: {
      encoding: 'CSS',
      content: { ruleList: CSS.parse('.b{color:blue}').root },
    },
  },
  elementTemplates: {},
};
const bundle = encode(tasm);

let loads = 0;
let postMessageSpy: ReturnType<typeof spyOnPostMessage>;

function spyOnPostMessage() {
  return rstest.spyOn(globalThis, 'postMessage');
}

/** Starts a load. Messages are read from what the worker gives `postMessage`. */
function startLoad(
  body: string | Uint8Array,
  options: Partial<LoadTemplateMessage> = {},
) {
  const url = `http://example.com/raw-sections-${loads++}`;
  globalThis.fetch = rstest.fn(async () => new Response(body as BodyInit));
  const message: LoadTemplateMessage = {
    type: 'load',
    url,
    fetchUrl: url,
    transformVW: false,
    transformVH: false,
    transformREM: false,
    transformSP: false,
    ...options,
  };
  worker.postMessage(message, []);
  const calls = () =>
    (postMessageSpy.mock.calls as unknown as [
      Message,
      (Transferable[] | { transfer: Transferable[] })?,
    ][])
      .filter(([posted]) => 'url' in posted && posted.url === url);
  const messages = () => calls().map(([posted]) => posted);
  const finished = () =>
    rstest.waitFor(() => {
      expect(['done', 'error']).toContain(messages().at(-1)?.type);
    }, { timeout: 5000 });
  return { url, calls, messages, finished };
}

/** The type and label of each message, in order. */
function sequence(messages: Message[]) {
  return messages.map(message =>
    message.type === 'section' ? [message.type, message.label] : [message.type]
  );
}

function dataOf(messages: Message[], label: TemplateSectionLabel) {
  const message = messages.find(posted =>
    posted.type === 'section' && posted.label === label
  );
  return (message as Extract<Message, { type: 'section' }> | undefined)?.data;
}

function sectionBytes(source: Uint8Array, label: TemplateSectionLabel) {
  return new Uint8Array(readBundleSection(source, label)!);
}

beforeEach(() => {
  postMessageSpy = spyOnPostMessage();
});
afterEach(() => {
  postMessageSpy.mockRestore();
});

describe('raw sections of the decode worker, without init', () => {
  const styleSections = [StyleInfo, CustomSectionsStyleInfo];

  test('a load that does not list StyleInfo waits for init', async () => {
    const { messages } = startLoad(bundle);
    await rstest.waitFor(() => expect(messages()).toHaveLength(3));
    // Long enough for the rest of an in-memory bundle.
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(sequence(messages())).toEqual([
      ['section', Configurations],
      ['section', LepusCode],
      ['section', CustomSections],
    ]);
  });

  test('a load with the style sections raw finishes with their bytes', async () => {
    const { url, calls, messages, finished } = startLoad(bundle, {
      rawSections: styleSections,
      overrideConfig: { cardType: 'override' },
    });
    await finished();

    expect(sequence(messages())).toEqual([
      ['section', Configurations],
      ['section', LepusCode],
      ['section', CustomSections],
      ['section', StyleInfo],
      ['section', Manifest],
      ['section', CustomSectionsStyleInfo],
      ['done'],
    ]);
    const config = {
      cardType: 'override',
      isLazy: 'false',
      enableCSSSelector: 'true',
    };
    for (const label of styleSections) {
      const [message, transfer] = calls().find(([posted]) =>
        posted.type === 'section' && posted.label === label
      )!;
      const data = sectionBytes(bundle, label);
      expect(data.length).toBeGreaterThan(0);
      expect(message).toEqual({ type: 'section', label, url, data, config });
      expect(transfer).toEqual([(message as { data: Uint8Array }).data.buffer]);
    }
  });

  test('every section can be raw', async () => {
    const rawSections = [
      Configurations,
      LepusCode,
      CustomSections,
      StyleInfo,
      Manifest,
      CustomSectionsStyleInfo,
    ];
    const { messages, finished } = startLoad(bundle, { rawSections });
    await finished();

    expect(sequence(messages())).toEqual([
      ...rawSections.map(label => ['section', label]),
      ['done'],
    ]);
    for (const label of rawSections) {
      expect(dataOf(messages(), label)).toEqual(sectionBytes(bundle, label));
    }
    // The configuration is still read for the messages after it.
    expect(messages()[1]).toMatchObject({ config: { cardType: 'react' } });
  });

  test('sections that are not listed stay decoded', async () => {
    const { messages, finished } = startLoad(bundle, {
      rawSections: [StyleInfo],
    });
    await finished();

    expect(dataOf(messages(), LepusCode)).toEqual({
      root: expect.stringMatching(/^blob:/),
    });
    expect(dataOf(messages(), Manifest)).toEqual({
      '/app-service.js': expect.stringMatching(/^blob:/),
    });
    expect(dataOf(messages(), CustomSectionsStyleInfo)).toBeUndefined();
  });

  test('reaches the bundle compiled from Lynx XML', async () => {
    const source = '<!doctype lynx><lynx engine-version="4.2">'
      + '<style>.a{color:red}</style>'
      + '<script thread="main">globalThis.__mts = 1;</script></lynx>';
    const compiled = encodeLynxXML(source);
    if (!compiled.success) throw new Error(compiled.message);
    const { messages, finished } = startLoad(source, {
      rawSections: [StyleInfo],
    });
    await finished();

    expect(messages().at(-1)!.type).toBe('done');
    expect(dataOf(messages(), StyleInfo)).toEqual(
      sectionBytes(compiled.buffer, StyleInfo),
    );
  });

  test('a JSON artifact ends with an error', async () => {
    const { url, messages, finished } = startLoad(
      JSON.stringify({ styleInfo: {}, lepusCode: { root: '' } }),
      { rawSections: [StyleInfo] },
    );
    await finished();

    expect(messages()).toEqual([{
      type: 'error',
      url,
      error:
        `Cannot post raw sections of ${url}: it is a JSON artifact, which has no section bytes.`,
    }]);
  });
});

describe('a load without raw sections, after init', () => {
  test('posts the decoded sections in the order of the bundle', async () => {
    const { wasmModule } = await import('../ts/client/wasm.js');
    worker.postMessage({ type: 'init', wasmModule }, []);
    const { url, calls, messages, finished } = startLoad(bundle);
    await finished();

    const config = {
      cardType: 'react',
      isLazy: 'false',
      enableCSSSelector: 'true',
    };
    const customSections = sectionBytes(bundle, CustomSections).buffer;
    const blobUrl = expect.stringMatching(/^blob:/);
    expect(calls()).toEqual([
      [{ type: 'section', label: Configurations, url, data: config }],
      [{
        type: 'section',
        label: LepusCode,
        url,
        data: { root: blobUrl },
        config,
      }],
      [
        { type: 'section', label: CustomSections, url, data: customSections },
        { transfer: [customSections] },
      ],
      [
        {
          type: 'section',
          label: StyleInfo,
          url,
          data: expect.objectContaining({
            styleContent: expect.stringContaining('color'),
          }),
          config,
        },
        { transfer: [] },
      ],
      [{
        type: 'section',
        label: Manifest,
        url,
        data: { '/app-service.js': blobUrl },
      }],
      [{ type: 'done', url }],
    ]);
    expect(dataOf(messages(), CustomSectionsStyleInfo)).toBeUndefined();
  });
});

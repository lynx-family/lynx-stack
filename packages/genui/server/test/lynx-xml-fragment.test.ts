// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, expect, rstest, test } from '@rstest/core';

import { createLLMProvider } from '../agent/common/openai-provider.js';
import { GenerationPostprocessError } from '../service/common/result.js';
import LynxXmlAgentService from '../service/lynx-xml/lynx-xml-agent.js';

rstest.mock('../agent/common/openai-provider.js', { mock: true });

const FRAGMENT =
  '\n<view id="root"><text><raw-text text="Hello &amp; 你好"/></text></view>\n';
const PAGE_DOCUMENT =
  `<!doctype lynx>\n<lynx engine-version="4.2"><style>.page { display: flex; flex-direction: column; }</style><page class="page">${FRAGMENT}</page><script thread="main">LynxRuntime.onRenderPage(() => { const page = __GetPageElement(); });</script></lynx>`;
const DIRECT =
  '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">const page = __CreatePage("0", 0);</script></lynx>';
const USAGE = { inputTokens: 12, outputTokens: 8, totalTokens: 20 };
let calls: string[];
let budgets: (number | undefined)[];
let override: string | undefined;
let upstreamFailure: Error | undefined;
let queued: { text: string; finishReason: 'stop' | 'length' }[];

function response(options: {
  prompt: unknown;
  tools?: { name?: string }[];
  maxOutputTokens?: number;
}) {
  const prompt = JSON.stringify(options.prompt);
  calls.push(prompt);
  budgets.push(options.maxOutputTokens);
  expect(
    options.tools?.some(tool =>
      tool.name === 'html_fragment_to_main_thread_script'
    ) ?? false,
  ).toBe(false);
  return queued.shift() ?? {
    text: override ?? PAGE_DOCUMENT,
    finishReason: 'stop' as const,
  };
}

beforeEach(() => {
  calls = [];
  budgets = [];
  queued = [];
  override = undefined;
  upstreamFailure = undefined;
  rstest.mocked(createLLMProvider).mockReset();
  rstest.mocked(createLLMProvider).mockReturnValue({
    model: 'fragment-test',
    provider: {} as never,
    api: 'chat',
    baseURL: 'https://example.com',
    buildModel: () => ({
      specificationVersion: 'v2',
      provider: 'test',
      modelId: 'fragment-test',
      supportedUrls: {},
      doGenerate(options) {
        const { text, finishReason } = response(options);
        return Promise.resolve({
          content: [{ type: 'text' as const, text }],
          finishReason,
          usage: USAGE,
          warnings: [],
        });
      },
      doStream(options) {
        const { text, finishReason } = response(options);
        return Promise.resolve({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
              if (upstreamFailure) {
                controller.enqueue({ type: 'error', error: upstreamFailure });
                controller.enqueue({
                  type: 'finish',
                  finishReason: 'error',
                  usage: USAGE,
                });
                controller.close();
                return;
              }
              controller.enqueue({ type: 'text-start', id: 'answer' });
              for (let index = 0; index < text.length; index += 31) {
                controller.enqueue({
                  type: 'text-delta',
                  id: 'answer',
                  delta: text.slice(index, index + 31),
                });
              }
              controller.enqueue({ type: 'text-end', id: 'answer' });
              controller.enqueue({
                type: 'finish',
                finishReason,
                usage: USAGE,
              });
              controller.close();
            },
          }),
        });
      },
    }),
  });
});

test('real Mastra streaming returns truncated XML errors without continuation', async () => {
  const document = PAGE_DOCUMENT;
  const split = document.indexOf('const page') + 'const pa'.length;
  const prefix = document.slice(0, split);
  queued = [
    { text: prefix, finishReason: 'length' },
    {
      text: prefix.slice(-128) + document.slice(split),
      finishReason: 'stop',
    },
  ];
  const log = rstest.fn((
    _event: string,
    _details?: Record<string, unknown>,
  ) => undefined);
  const service = new LynxXmlAgentService();
  const stream = await service.streamAsAsyncIterable([
    { role: 'user', content: 'Make a weather card for Hangzhou.' },
  ], {
    enableWebSearch: false,
    enableImageGeneration: false,
    onPerformanceEvent: log,
  });
  let streamed = '';
  for await (const chunk of stream.textStream) streamed += chunk;
  expect(streamed).toBe(prefix);
  await expect(stream.finalize()).rejects.toMatchObject({
    result: { text: prefix, finishReason: 'length', usage: USAGE },
  });
  expect(calls).toHaveLength(1);
  expect(budgets).toEqual([32_768]);
  expect(createLLMProvider).toHaveBeenCalledTimes(1);
  expect(log.mock.calls.some(([event]) => event === 'agent.recovery.started'))
    .toBe(false);
});

test('real Mastra streaming returns empty token-limit errors without regeneration', async () => {
  queued = [{ text: '', finishReason: 'length' }];
  const service = new LynxXmlAgentService();
  const stream = await service.streamAsAsyncIterable([], {
    enableWebSearch: false,
    enableImageGeneration: false,
  });
  for await (const _chunk of stream.textStream) { /* drain */ }
  await expect(stream.finalize()).rejects.toMatchObject({
    result: { text: '', finishReason: 'length', usage: USAGE },
  });
  expect(calls).toHaveLength(1);
  expect(budgets).toEqual([32_768]);
});

test('real Mastra streaming retains the provider failure before compilation', async () => {
  upstreamFailure = Object.assign(new Error('Provider rejected input'), {
    statusCode: 400,
    responseHeaders: { 'x-request-id': 'real-mastra-request' },
  });
  const service = new LynxXmlAgentService();
  const stream = await service.streamAsAsyncIterable([], {
    enableWebSearch: false,
    enableImageGeneration: false,
  });
  for await (const _chunk of stream.textStream) {
    /* drain the failed stream */
  }
  await expect(stream.finalize()).rejects.toMatchObject({
    name: 'GenerationUpstreamError',
    message: 'Provider rejected input',
    statusCode: 400,
    upstreamRequestId: 'real-mastra-request',
    result: { finishReason: 'error' },
  });
  expect(calls).toHaveLength(1);
});

test.each(['generate', 'stream'] as const)(
  '%s uses one model request, converts only final output and keeps usage',
  async mode => {
    const service = new LynxXmlAgentService();
    const log = rstest.fn((
      _event: string,
      _details?: Record<string, unknown>,
    ) => undefined);
    const options = {
      enableWebSearch: false,
      enableImageGeneration: false,
      onPerformanceEvent: log,
    };
    let result;
    if (mode === 'generate') result = await service.generateRaw([], options);
    else {
      const stream = await service.streamAsAsyncIterable([], options);
      let streamed = '';
      for await (const chunk of stream.textStream) streamed += chunk;
      expect(streamed).toBe(PAGE_DOCUMENT);
      result = await stream.finalize();
    }
    expect(calls).toHaveLength(1);
    expect(result.text).not.toContain('<template>');
    expect(result.text).toContain(FRAGMENT);
    expect(result.text).toContain('var LynxRuntime');
    expect(result.metadata).toEqual({
      modelOutput: PAGE_DOCUMENT,
    });
    expect(result.usage).toMatchObject(USAGE);
    expect(log).toHaveBeenCalledWith(
      'agent.model.completed',
      expect.objectContaining({ stepCount: 1 }),
    );
  },
);

test('requires page markup by default', async () => {
  override = DIRECT;
  await expect(new LynxXmlAgentService().generateRaw([], {})).rejects.toThrow(
    'Expected one <page>',
  );
  expect(calls[0]).toContain('Declarative page requirements');
});

test.each(['generate', 'stream'] as const)(
  '%s conversion failures preserve model evidence and never silently request another round',
  async mode => {
    override = PAGE_DOCUMENT.replace(FRAGMENT, '<view><text></view>');
    const service = new LynxXmlAgentService();
    const options = {
      enableWebSearch: false,
      enableImageGeneration: false,
    };
    const run = async () => {
      if (mode === 'generate') return service.generateRaw([], options);
      const stream = await service.streamAsAsyncIterable([], options);
      for await (
        const _chunk of stream.textStream
      ) { /* consume before finalization */ }
      return stream.finalize();
    };
    await expect(run()).rejects.toMatchObject({
      name: 'GenerationPostprocessError',
      result: { text: override, usage: USAGE, finishReason: 'stop' },
    });
    expect(calls).toHaveLength(1);
  },
);

test('keeps token-limit failures actionable', () => {
  const error = new GenerationPostprocessError(new Error('Missing page'), {
    text: '',
    usage: USAGE,
    finishReason: 'length',
  });
  expect(error.message).toContain('token limit');
  expect(error.result.usage).toEqual(USAGE);
});

test('isolates the style preset in the agent cache and retains raw page source', async () => {
  const service = new LynxXmlAgentService();
  override = PAGE_DOCUMENT.replace('class="page"', 'class="flex flex-col p-4"');
  for (const stylePreset of [false, 'default', false, 'default'] as const) {
    const result = await service.generateRaw([], {
      stylePreset,
      enableWebSearch: false,
      enableImageGeneration: false,
    });
    expect(result.metadata.modelOutput).toBe(override);
    expect(result.text).toContain(FRAGMENT);
    expect(result.text.includes('.p-4 { padding: 16px; }')).toBe(
      stylePreset === 'default',
    );
    expect(calls.at(-1)?.includes('Lynx StylePreset')).toBe(
      stylePreset === 'default',
    );
    expect(result.text).toContain('var LynxRuntime');
    expect(calls.at(-1)).toContain('LynxRuntime.onRenderPage');
    expect(result.usage).toMatchObject(USAGE);
  }
  expect(createLLMProvider).toHaveBeenCalledTimes(2);
  expect(calls).toHaveLength(4);
});

test('LynxRuntime failure preserves usage without a hidden model retry', async () => {
  override = PAGE_DOCUMENT.replace('LynxRuntime.onRenderPage', 'definePage');
  await expect(new LynxXmlAgentService().generateRaw([], {
    enableWebSearch: false,
    enableImageGeneration: false,
  })).rejects.toMatchObject({
    name: 'GenerationPostprocessError',
    result: { text: override, usage: USAGE, finishReason: 'stop' },
  });
  expect(calls).toHaveLength(1);
});

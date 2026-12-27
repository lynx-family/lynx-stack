// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import { describe, expect, test } from '@rstest/core';
import * as client from '@lynx-js/web-core/decode-worker/client';
import type {
  LoadTemplateMessage,
  MainMessage,
} from '@lynx-js/web-core/decode-worker/client';
import * as sourceClient from '../ts/client/decodeWorker/client.js';
import { encodeLynxXML } from '../ts/encode/index.js';

const { TemplateSectionLabel } = client;

describe('decode worker entries', () => {
  test('./decode-worker/client has these values and no others', () => {
    const names = [
      'LynxFetchEvent',
      'TemplateSectionLabel',
      'dispatchFetchEvent',
      'templateAcceptHeader',
      'transferResponse',
    ];
    expect(Object.keys(client).sort()).toEqual(names);
    expect(Object.keys(sourceClient).sort()).toEqual(names);
    expect(TemplateSectionLabel).toEqual(sourceClient.TemplateSectionLabel);
  });

  test('./decode-worker loads the response of a fetch event listener', async () => {
    const rawSections = [TemplateSectionLabel.StyleInfo] as const;
    type Message = MainMessage<typeof rawSections[number]>;

    const worker = new Worker('decode.worker.js');
    const messages: Message[] = [];
    let onReady: () => void;
    let onEnd: () => void;
    const ready = new Promise<void>(resolve => onReady = resolve);
    const end = new Promise<void>(resolve => onEnd = resolve);
    worker.onmessage = ({ data }: MessageEvent<Message>) => {
      messages.push(data);
      if (data.type === 'ready') onReady();
      if (data.type === 'done' || data.type === 'error') onEnd();
    };
    await import('@lynx-js/web-core/decode-worker');
    await ready;

    const compiled = encodeLynxXML(
      '<!doctype lynx><lynx engine-version="4.2">'
        + '<style>.a{color:red}</style>'
        + '<script thread="main">globalThis.__mts = 1;</script></lynx>',
    );
    if (!compiled.success) throw new Error(compiled.message);
    const url = 'http://example.com/export.web.bundle';
    const view = document.createElement('div');
    view.addEventListener('fetch', event => {
      (event as client.LynxFetchEvent).respondWith(
        new Response(compiled.buffer as Uint8Array<ArrayBuffer>),
      );
    });
    const answered = await client.dispatchFetchEvent(
      view,
      new Request(url, { headers: { Accept: client.templateAcceptHeader } }),
    );
    const message: LoadTemplateMessage = {
      type: 'load',
      url,
      fetchUrl: url,
      transformVW: false,
      transformVH: false,
      transformREM: false,
      transformSP: false,
      rawSections,
      response: answered!.response,
    };
    worker.postMessage(message, answered!.transfer);
    await end;

    expect(messages.at(-1)).toEqual({ type: 'done', url });
    const styleInfo = messages.find(posted =>
      posted.type === 'section'
      && posted.label === TemplateSectionLabel.StyleInfo
    );
    expect(styleInfo).toMatchObject({ data: expect.any(Uint8Array) });
  });
});

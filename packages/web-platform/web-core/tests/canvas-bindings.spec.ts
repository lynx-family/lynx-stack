// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, expect, rstest, test } from '@rstest/core';
import { Rpc } from '@lynx-js/web-worker-rpc';
import { installCanvasBindings } from '../ts/client/background/background-apis/canvasBindings.js';
import type { createCanvasAudio } from '../ts/client/background/background-apis/createCanvasAudio.js';
import { registerCanvasAudio } from '../ts/client/mainthread/crossThreadHandlers/registerCanvasAudio.js';

let channel: MessageChannel;
let worker: Rpc;
beforeEach(() => {
  channel = new MessageChannel();
  worker = new Rpc(channel.port1, 'worker');
});
afterEach(() => {
  channel.port1.close();
  channel.port2.close();
  rstest.unstubAllGlobals();
});

function bindings(fetchResource: (url: string) => Promise<Response> = fetch) {
  const lynx: Parameters<typeof installCanvasBindings>[0] = { krypton: {} };
  installCanvasBindings(lynx, fetchResource, worker);
  return lynx;
}

test('leaves a card without CanvasNG and existing implementations alone', () => {
  const plain = {};
  installCanvasBindings(plain, fetch, worker);
  expect(plain).toEqual({});
  const existing = {
    krypton: { toString: () => 'host', _loadAsync: rstest.fn() },
    getAudioContext: rstest.fn(),
  };
  const before = { ...existing, krypton: { ...existing.krypton } };
  installCanvasBindings(existing, fetch, worker);
  expect(existing).toEqual(before);
});

test('reads text or binary and reports HTTP and network failures', async () => {
  const fetchResource = rstest.fn(async (url: string) => {
    if (url === 'offline') throw new Error('offline');
    return new Response('glTF', { status: url === 'missing' ? 404 : 200 });
  });
  const canvas = bindings(fetchResource).krypton!;
  const read = (url: string, format: number) =>
    new Promise(resolve => canvas._loadAsync!(url, format, resolve));
  expect(await read('text', 1)).toBe('glTF');
  expect(await read('model', 2)).toEqual(
    new TextEncoder().encode('glTF').buffer,
  );
  expect(await read('missing', 2)).toBe(false);
  expect(await read('offline', 1)).toBe(false);
});

test('decodes UTF-8 and encodes only the given slice of a large texture', () => {
  const canvas = bindings().krypton!;
  expect(canvas.toString!()).toBe('[object Object]');
  expect(canvas.toString!(new TextEncoder().encode('画布').buffer, 'utf8'))
    .toBe('画布');
  const bytes = new Uint8Array(200000).fill(255).subarray(1, 180000);
  expect(canvas.toString!(bytes, 'base64')).toBe(
    Buffer.from(bytes).toString('base64'),
  );
});

test('routes a scheduled tone across the card port and closes audio on disposal', async () => {
  const param = () => ({
    setValueAtTime: rstest.fn(),
    exponentialRampToValueAtTime: rstest.fn(),
  });
  const oscillator = {
    frequency: param(),
    disconnect: rstest.fn(),
    connect: rstest.fn(),
    start: rstest.fn(),
    stop: rstest.fn(),
    onended: null as (() => void) | null,
  };
  const gain = { gain: param(), connect: rstest.fn(), disconnect: rstest.fn() };
  const close = rstest.fn();
  const open = rstest.fn();
  rstest.stubGlobal(
    'AudioContext',
    class {
      constructor() {
        open();
      }
      currentTime = 3;
      state = 'suspended';
      destination = {};
      createGain = () => gain;
      createOscillator = () => oscillator;
      resume() {
        this.state = 'running';
      }
      suspend() {
        this.state = 'suspended';
      }
      close = close;
    },
  );
  const dispose = registerCanvasAudio(new Rpc(channel.port2, 'main'));
  const lynx = bindings();
  expect(open).not.toHaveBeenCalled();
  const audio = lynx.getAudioContext!() as ReturnType<typeof createCanvasAudio>;
  expect(lynx.getAudioContext!()).toBe(audio);
  await audio.resume();
  expect(audio.state).toBe('running');
  expect(open).toHaveBeenCalledTimes(1);
  const source = audio.createOscillator();
  const volume = audio.createGain();
  source.connect(volume).connect(audio.destination);
  source.frequency.setValueAtTime(880, 4);
  volume.gain.exponentialRampToValueAtTime(0.01, 5);
  const done = new Promise<void>(resolve => {
    source.onended = resolve;
  });
  source.start(4);
  source.disconnect();
  source.stop(5);
  await audio.suspend();
  expect(audio.currentTime).toBe(3);
  expect(oscillator.start).toHaveBeenCalledWith(4);
  expect(oscillator.stop).toHaveBeenCalledWith(5);
  expect(oscillator.connect).toHaveBeenCalledWith(gain);
  expect(oscillator.frequency.setValueAtTime).toHaveBeenCalledWith(880, 4);
  expect(gain.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(0.01, 5);
  oscillator.onended!();
  await done;
  volume.disconnect();
  await audio.resume();
  expect(gain.disconnect).toHaveBeenCalled();
  dispose();
  expect(close).toHaveBeenCalledTimes(1);
});

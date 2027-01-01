// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What an audio player (`ts/runtime/audio-player.ts`) tells of a source it can not
// play: one it can not read, and one whose download fails.
//
// The player pauses the sound before it, which jsdom has no method for. No element
// here ever has a sound, where that call does nothing in a browser either, so it
// does nothing here. All that plays is in
// `web-core-e2e/tests/web-core-wasm/audio.spec.ts`.

import { page } from '../support/jsdom.ts';

import { afterEach, beforeEach, expect, rstest, test } from '@rstest/core';

import { AudioPlayer } from '../../ts/runtime/audio-player.ts';

type Told = [name: string, detail: Record<string, unknown>, bubbles: boolean];

const { fetch } = globalThis;
let told: Told[];
let audio: HTMLAudioElement;
let player: AudioPlayer;
let rejections: unknown[];
const rejected = (reason: unknown): void => {
  rejections.push(reason);
};

beforeEach(() => {
  rstest.spyOn(page.HTMLMediaElement.prototype, 'pause')
    .mockImplementation(() => {});
  told = [];
  audio = document.createElement('audio');
  player = new AudioPlayer(
    audio,
    (...event) => {
      told.push(event);
    },
  );
  rejections = [];
  process.on('unhandledRejection', rejected);
});

afterEach(() => {
  process.off('unhandledRejection', rejected);
  rstest.restoreAllMocks();
  globalThis.fetch = fetch;
});

const errors = () =>
  told.filter(([name]) => name === 'error').map(([, detail]) => detail);

test('a new source is stopped', () => {
  player.parameterChanged('src', '{"id":"a","play_url":"short"}');
  expect(told).toEqual([[
    'playbackstatechanged',
    { code: 0, type: 'stopped', currentSrcID: 'a' },
    false,
  ]]);
});

test('a source that is no JSON, has no URL or is taken away is an error', () => {
  const logged = rstest.spyOn(console, 'error').mockImplementation(() => {});
  player.parameterChanged('src', '{');
  player.parameterChanged('src', '{"id":"x"}');
  player.parameterChanged('src', null);
  const error = { msg: '', from: 'res loader' };
  expect(errors()).toEqual([
    { ...error, code: -2, currentSrcID: undefined },
    // An error of a source is told with the `id` of the one before it.
    { ...error, code: -2, currentSrcID: undefined },
    { ...error, code: -1, currentSrcID: 'x' },
  ]);
  expect(logged).toHaveBeenCalledTimes(2);
});

const FAILURES: [
  what: string,
  answer: () => Promise<Response>,
  error: [code: number, from: string],
][] = [
  [
    'with another status than 200',
    async () => new Response('', { status: 404 }),
    [-3, 'res loader'],
  ],
  [
    'without an answer',
    () => Promise.reject(new TypeError('no network')),
    [-3, 'res loader'],
  ],
  [
    'of a page',
    async () =>
      new Response('<p>', { headers: { 'content-type': 'text/html' } }),
    [-6, 'player'],
  ],
];

for (const [what, answer, error] of FAILURES) {
  test(`a download ${what} is one error, and nothing is told after it`, async () => {
    globalThis.fetch = answer;
    player.parameterChanged('src', '{"id":"e","play_url":"sound"}');
    player.methods.play({});
    await expect.poll(() => errors().length).toBe(1);
    // All that follows the answer is microtasks, which are over by the next task.
    await new Promise((resolve) => setTimeout(resolve));
    expect(errors().map(({ code, from }) => [code, from])).toEqual([error]);
    expect(told.at(-1)![0]).toBe('error');
    expect(rejections).toEqual([]);
  });
}

/** An answer of status 200 whose body never comes and fails as the download is aborted, or at once. */
const withoutBody = (signal?: AbortSignal | null): Response =>
  new Response(
    new ReadableStream({
      start(body) {
        if (!signal) body.error(new TypeError('connection lost'));
        signal?.addEventListener('abort', () => {
          body.error(signal.reason);
        });
      },
    }),
  );

test('a download whose body can not be read is one error, and nothing is played', async () => {
  const play = rstest.spyOn(page.HTMLMediaElement.prototype, 'play');
  globalThis.fetch = async () => withoutBody();
  player.parameterChanged('src', '{"id":"e","play_url":"sound"}');
  told = [];
  player.methods.play({});
  await expect.poll(() => errors().length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve));
  const currentSrcID = 'e';
  expect(told.map(([name, detail]) => [name, detail])).toEqual([
    ['srcloadingstatechanged', { code: 0, type: 'loading', currentSrcID }],
    ['srcloadingstatechanged', { code: 1, type: 'success', currentSrcID }],
    ['error', { code: -3, msg: '', from: 'res loader', currentSrcID }],
  ]);
  expect(play).not.toHaveBeenCalled();
  expect(audio.hasAttribute('src')).toBe(false);
  expect(rejections).toEqual([]);
});

test('a body that a new source ends is no error', async () => {
  globalThis.fetch = async (_url, init) => withoutBody(init?.signal);
  player.parameterChanged('src', '{"id":"old","play_url":"sound"}');
  player.methods.play({});
  await expect.poll(() => told.at(-1)![1]['type']).toBe('success');
  player.parameterChanged('src', '{"id":"new","play_url":"sound"}');
  await new Promise((resolve) => setTimeout(resolve));
  expect(errors()).toEqual([]);
  expect(told.at(-1)![1]).toEqual({
    code: 0,
    type: 'stopped',
    currentSrcID: 'new',
  });
  expect(rejections).toEqual([]);
});

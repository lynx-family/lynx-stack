// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `<audio>` of an `x-audio-tt` (`ts/runtime/audio-player.ts` of
// `web-core-wasm`) with a tone the browser downloads and plays: the request, what
// is told from the play to the end and in a loop, every UI method, a file that is
// no sound, a source changed while it downloads, and the end of a player. The
// errors of a source and of its download are tested in Node
// (`tests/runtime/audio-player.test.ts` of `web-core-wasm`).
//
// A loaded machine lets the playback stall. So a test waits for what is told and
// never says how long a sound takes, and the tone of a test that has work to do
// while it plays is a minute long.

import type { Page } from '@playwright/test';

import type * as Players from '../../../web-core-wasm/ts/runtime/audio-player.ts';
import { test as base } from '../../fixtures.js';
import { DIST } from './support/applier-page.js';
import { expect } from './support/expect.js';
import { openModulePage, SETTLE_MS } from './support/module-page.js';

type Detail = Record<string, unknown>;

declare global {
  /* eslint-disable no-var */
  var player: Players.AudioPlayer;
  var playerElement: HTMLAudioElement;
  /** What the player has told, and when on the clock of the page. */
  var playerEvents: {
    name: string;
    detail: Detail;
    bubbles: boolean;
    at: number;
  }[];
  var rejections: string[];
  /* eslint-enable no-var */
}

/** The length of each tone, in seconds. The browser buffers all of `whole` at once, and `long` as it plays. */
const TONES: Record<string, number> = {
  'short': 0.3,
  'late': 0.3,
  'whole': 5,
  'long': 60,
};

/** A tone as a WAV file: 8 bits a sample, one channel. */
function wav(seconds: number): Buffer {
  const rate = 8000;
  const samples = rate * seconds;
  const file = Buffer.alloc(44 + samples);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + samples, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate, 28);
  file.writeUInt16LE(1, 32);
  file.writeUInt16LE(8, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples, 40);
  for (let sample = 0; sample < samples; sample += 1) {
    file[44 + sample] = 128 + (sample % 16 < 8 ? 2 : -2);
  }
  return file;
}

class Player {
  readonly page: Page;
  /** The requests for a sound: its name and its header `x-token`. */
  readonly requests: [name: string, token: string | undefined][] = [];
  /** Lets the server answer for `late`. */
  answerLate: () => void = () => undefined;

  constructor(page: Page) {
    this.page = page;
  }

  async open(): Promise<void> {
    const { page } = this;
    const late = new Promise<void>((resolve) => {
      this.answerLate = resolve;
    });
    await page.route('**/sounds/*', async (route) => {
      const request = route.request();
      const name = request.url().split('/').at(-1)!;
      this.requests.push([name, request.headers()['x-token']]);
      if (name === 'late') await late;
      const tone = TONES[name];
      await route.fulfill({
        contentType: 'audio/wav',
        body: tone === undefined ? Buffer.alloc(100) : wav(tone),
      });
    });
    await page.addInitScript(() => {
      globalThis.rejections = [];
      addEventListener('unhandledrejection', ({ reason }) => {
        rejections.push(String(reason));
      });
    });
    await openModulePage(page);
    // A page may play sound once its user has acted on it.
    await page.mouse.click(10, 10);
    await page.evaluate(async (dist) => {
      const { AudioPlayer }: typeof Players = await import(
        `${dist}/runtime/audio-player.js`
      );
      globalThis.playerEvents = [];
      globalThis.playerElement = document.createElement('audio');
      globalThis.player = new AudioPlayer(
        playerElement,
        (name, detail, bubbles) =>
          playerEvents.push({ name, detail, bubbles, at: performance.now() }),
      );
    }, DIST);
  }

  /** Sets the attributes of the element, in their order. */
  async set(attributes: Record<string, string | null>): Promise<void> {
    await this.page.evaluate((attributes) => {
      for (const [name, value] of Object.entries(attributes)) {
        player.parameterChanged(name, value);
      }
    }, attributes);
  }

  source(id: string, sound: string): Promise<void> {
    return this.set({
      src: JSON.stringify({ id, play_url: `/sounds/${sound}` }),
    });
  }

  /** The answer of the UI method `name`. */
  call(
    name: keyof Players.AudioPlayer['methods'],
    params: Detail = {},
  ): Promise<unknown> {
    return this.page.evaluate(
      ([name, params]) => player.methods[name](params),
      [name, params] as const,
    );
  }

  info(): Promise<Record<string, number>> {
    return this.call('playerInfo') as Promise<Record<string, number>>;
  }

  /** The details of the events `name`. */
  told(name: string): Promise<Detail[]> {
    return this.page.evaluate(
      (name) =>
        playerEvents.filter((event) => event.name === name)
          .map(({ detail }) => detail),
      name,
    );
  }

  /** Each state of the playback that was told. */
  async states(): Promise<unknown[]> {
    return (await this.told('playbackstatechanged')).map(({ type }) => type);
  }

  /** Waits until the state told last is `state`. */
  async becomes(state: 'playing' | 'paused'): Promise<void> {
    await expect.poll(async () => (await this.states()).at(-1)).toBe(state);
  }

  /** Waits until the browser can play the sound. */
  async playable(): Promise<void> {
    await expect.poll(async () =>
      (await this.told('loadingstatechanged')).map(({ type }) => type)
    ).toContain('playable');
  }

  /** Waits until the sound has ended `times` times. */
  async finishes(times = 1): Promise<void> {
    await expect.poll(async () => (await this.told('finished')).length)
      .toBe(times);
  }

  /** The names of the events told while nothing is expected to be. */
  async more(): Promise<string[]> {
    const { page } = this;
    const count = await page.evaluate(() => playerEvents.length);
    await page.waitForTimeout(SETTLE_MS);
    return page.evaluate(
      (count) => playerEvents.slice(count).map(({ name }) => name),
      count,
    );
  }
}

const test = base.extend<{ audio: Player }>({
  audio: async ({ page }, use) => {
    const audio = new Player(page);
    await audio.open();
    await use(audio);
    expect(await page.evaluate(() => rejections)).toEqual([]);
  },
});

test('a sound is downloaded once it is played, and its states are told to the end', async ({ audio }) => {
  await audio.set({ headers: '{"x-token":"1"}', interval: '50' });
  await audio.source('a', 'short');
  expect(audio.requests).toEqual([]);
  expect(await audio.call('play'))
    .toEqual({ currentSrcID: 'a', loadingSrcID: '' });
  await audio.finishes();
  expect(audio.requests).toEqual([['short', '1']]);
  expect(await audio.told('srcloadingstatechanged')).toEqual([
    { code: 0, type: 'loading', currentSrcID: 'a' },
    { code: 1, type: 'success', currentSrcID: 'a' },
  ]);
  expect(await audio.states()).toEqual(['stopped', 'playing', 'paused']);
  expect(await audio.told('finished'))
    .toEqual([{ loop: false, currentSrcID: 'a' }]);
  // The browser tells a stall of its own when a loaded machine is slow to load it.
  expect(
    (await audio.told('loadingstatechanged'))
      .map(({ code, type }) => [code, type])
      .filter(([, type]) => type !== 'stalled'),
  ).toEqual([[0, 'init'], [1, 'playable']]);

  // The duration is in ms and the other two in seconds.
  const info = await audio.info();
  expect(info['playbackState']).toBe(0);
  expect(info['duration']).toBeCloseTo(300, 0);
  expect(info['cacheTime']).toBeCloseTo(0.3, 2);
  expect(info['currentTime']).toBeCloseTo(0.3, 2);
  // No `timeupdate` comes after the end either.
  expect(await audio.more()).toEqual([]);
});

test('timeupdate comes at the interval of the card while the sound plays', async ({ page, audio }) => {
  const INTERVAL = 50;
  await audio.set({ interval: String(INTERVAL) });
  await audio.source('a', 'long');
  await audio.call('play');
  await expect.poll(async () => (await audio.told('timeupdate')).length)
    .toBeGreaterThanOrEqual(4);
  await audio.call('pause');
  await audio.becomes('paused');
  const { ticks, start, end } = await page.evaluate(() => ({
    ticks: playerEvents.filter(({ name }) => name === 'timeupdate'),
    start: playerEvents.find(({ detail }) => detail['type'] === 'playing')!.at,
    end: playerElement.currentTime,
  }));
  ticks.forEach(({ detail, bubbles, at }, index) => {
    expect([detail['currentSrcID'], bubbles]).toEqual(['a', false]);
    // A timer is late on a loaded machine and never early, but for the rounding
    // of the clock.
    expect(at - start).toBeGreaterThan((index + 1) * (INTERVAL - 1));
  });
  // The time does not go back, and the pause is at the last.
  const times = [...ticks.map(({ detail }) => Number(detail['currentTime']))];
  expect([...times, end]).toEqual([...times, end].toSorted((a, b) => a - b));
  expect(await audio.more()).not.toContain('timeupdate');
});

test('playerInfo throws while nothing is buffered, as web-elements does', async ({ page, audio }) => {
  await audio.source('b', 'long');
  expect(
    await page.evaluate(() => {
      try {
        return player.methods.playerInfo({});
      } catch (error) {
        return (error as Error).name;
      }
    }),
  ).toBe('IndexSizeError');
});

test('prepare downloads and does not play, and play uses its file', async ({ audio }) => {
  await audio.source('b', 'long');
  expect(await audio.call('prepare')).toBeUndefined();
  await audio.playable();
  expect(await audio.states()).toEqual(['stopped']);
  expect(audio.requests).toHaveLength(1);
  await audio.call('play');
  await audio.becomes('playing');
  expect(audio.requests).toHaveLength(1);
});

/** A minute of sound that plays. */
async function playing(audio: Player): Promise<void> {
  await audio.source('b', 'long');
  await audio.call('play');
  await audio.becomes('playing');
}

test('seek, mute and setVolume while a sound plays', async ({ page, audio }) => {
  await playing(audio);
  expect(await audio.call('seek', { currentTime: 2000 }))
    .toEqual({ currentSrcID: 'b' });
  expect(await audio.call('mute', { mute: true }))
    .toEqual({ currentSrcID: 'b' });
  expect(await audio.call('setVolume', { volume: 0.5 })).toEqual({ code: 1 });
  expect(
    await page.evaluate(() => [playerElement.muted, playerElement.volume]),
  ).toEqual([true, 0.5]);
  expect(await audio.told('seek'))
    .toEqual([{ seekresult: 1, currentSrcID: 'b' }]);
  await expect.poll(async () => (await audio.info())['currentTime'])
    .toBeGreaterThan(2);
  expect((await audio.info())['playbackState']).toBe(1);
});

test('pause, resume and stop while a sound plays', async ({ page, audio }) => {
  await playing(audio);
  expect(await audio.call('pause')).toEqual({ currentSrcID: 'b' });
  await audio.becomes('paused');
  expect((await audio.info())['playbackState']).toBe(2);
  expect(await audio.call('resume'))
    .toEqual({ currentSrcID: 'b', loadingSrcID: '' });
  await audio.becomes('playing');

  // It is told in the call, before the pause it makes.
  expect(
    await page.evaluate(() => [
      player.methods.stop({}),
      playerEvents.at(-1)!.detail['type'],
    ]),
  ).toEqual([{ currentSrcID: 'b' }, 'stopped']);
  await audio.becomes('paused');
  expect((await audio.states()).slice(-2)).toEqual(['stopped', 'paused']);
  expect((await audio.info())['currentTime']).toBe(0);
});

test('a hidden page pauses the sound where pause-on-hide says so', async ({ page, audio }) => {
  const hide = () =>
    page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        configurable: true,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  await playing(audio);
  await audio.set({ 'pause-on-hide': '' });
  await hide();
  await audio.becomes('paused');

  await audio.call('resume');
  await audio.becomes('playing');
  // The text is no attribute.
  await audio.set({ 'pause-on-hide': 'false' });
  await hide();
  expect(await audio.more()).not.toContain('playbackstatechanged');
  expect(await page.evaluate(() => playerElement.paused)).toBe(false);
});

test('a loop does not finish until it is no loop any more', async ({ page, audio }) => {
  await audio.set({ loop: '' });
  await audio.source('c', 'short');
  await audio.call('play');
  await audio.becomes('playing');
  // Until the sound has begun again twice.
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      let times = 0;
      let before = playerElement.currentTime;
      const timer = setInterval(() => {
        const now = playerElement.currentTime;
        if (now < before) times += 1;
        before = now;
        if (times < 2) return;
        clearInterval(timer);
        resolve();
      }, 5);
    })
  );
  expect(await audio.told('finished')).toEqual([]);
  expect((await audio.states()).at(-1)).toBe('playing');
  await audio.set({ loop: null });
  await audio.finishes();
});

test('a file that is no sound is an error of the player, and nothing is told after it', async ({ audio }) => {
  await audio.source('e', 'noise');
  await audio.call('play');
  const errors = async () =>
    (await audio.told('error')).map(({ code, from }) => [code, from]);
  // One of the element and one of the play it refuses.
  const both = [[-6, 'player'], [-6, 'player']];
  await expect.poll(errors).toEqual(both);
  expect(await audio.more()).toEqual([]);
  expect(await errors()).toEqual(both);
});

test('a source changed while the old one downloads is the only one played', async ({ audio }) => {
  await audio.source('old', 'late');
  await audio.call('play');
  await expect.poll(() => audio.requests.length).toBe(1);
  await audio.source('new', 'short');
  await audio.call('play');
  await audio.finishes();
  audio.answerLate();
  expect(await audio.more()).toEqual([]);
  expect(
    (await audio.told('srcloadingstatechanged'))
      .map(({ type, currentSrcID }) => [type, currentSrcID]),
  ).toEqual([['loading', 'old'], ['loading', 'new'], ['success', 'new']]);
  expect(await audio.told('error')).toEqual([]);
  expect(await audio.told('finished')).toHaveLength(1);
});

test('a disposed player tells nothing', async ({ page, audio }) => {
  await audio.source('f', 'whole');
  await audio.call('play');
  await audio.becomes('playing');
  // The browser's events of the load are over by then: the element tells one that
  // is under way when the player ends.
  await audio.playable();
  // The end of the player pauses the sound, which is told in a later task.
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      playerElement.addEventListener('pause', () => resolve(), { once: true });
      if (playerElement.paused) resolve();
      player.dispose();
    })
  );
  expect(await audio.more()).toEqual([]);
});

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Checks `ts/runtime/audio-player.ts` in headless Chrome over a short WAV
// tone the page makes: the download with its headers and events, playing to
// the end and in a loop, every UI method's answer, the errors, a source
// changed while it downloads, and that a disposed player is silent.
//
// Run after `pnpm turbo build --filter @lynx-js/web-core-wasm`:
//   node scripts/audio-check.ts [--chrome <path>]

import {
  check,
  evaluate,
  runCheckPage,
  same,
  session,
  waitFor,
  wav,
} from './chrome-check.ts';

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import { AudioPlayer } from '/dist/runtime/audio-player.js'
${wav.toString()}
window.fetched = []
window.fetch = async (url, { headers, signal }) => {
  fetched.push([url, headers])
  if (url === 'offline') throw new TypeError('no network')
  if (url === 'gone') return new Response('', { status: 404 })
  if (url === 'page') return new Response('<p>', { headers: { 'content-type': 'text/html' } })
  if (url === 'noise') return new Response(new Uint8Array(100), { headers: { 'content-type': 'audio/wav' } })
  if (url === 'slow') await new Promise((resolve, reject) => { setTimeout(resolve, 200); signal.addEventListener('abort', () => reject(signal.reason)) })
  return new Response(wav(url === 'long' ? 5 : 0.3), { headers: { 'content-type': 'audio/wav' } })
}
window.rejections = []
addEventListener('unhandledrejection', (event) => rejections.push(String(event.reason)))
window.events = []
window.make = () => { events.length = 0; window.player = new AudioPlayer(document.createElement('audio'), (name, detail, bubbles) => events.push([name, detail, bubbles])) }
window.source = (id, play_url) => player.parameterChanged('src', JSON.stringify({ id, play_url }))
window.call = (name, params = {}) => player.methods[name](params)
window.told = (name) => events.filter(([told]) => told === name).map(([, detail]) => detail)
window.played = () => told('playbackstatechanged').map((detail) => detail.type)
window.settle = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms))
window.ready = true
</script>`;

async function run(): Promise<void> {
  // A page may play sound once its user has acted on it.
  await session.send('Runtime.evaluate', {
    expression: 'void 0',
    userGesture: true,
  });

  await evaluate(
    `(make(), player.parameterChanged('headers', '{"x-token":"1"}'), player.parameterChanged('interval', '50'), source('a', 'short'))`,
  );
  same(await evaluate(`events`), [['playbackstatechanged', {
    code: 0,
    type: 'stopped',
    currentSrcID: 'a',
  }, false]], 'a new source is stopped');
  same(await evaluate(`[fetched.length, call('play')]`), [0, {
    currentSrcID: 'a',
    loadingSrcID: '',
  }], 'nothing is downloaded before it is played, and the answer of play');
  await waitFor(`told('finished').length === 1`, 'the end of the sound');
  same(
    await evaluate(`fetched`),
    [['short', { 'x-token': '1' }]],
    'one download with the headers of the card',
  );
  same(await evaluate(`told('srcloadingstatechanged')`), [{
    code: 0,
    type: 'loading',
    currentSrcID: 'a',
  }, { code: 1, type: 'success', currentSrcID: 'a' }], 'the download is told');
  same(
    await evaluate(`played()`),
    ['stopped', 'playing', 'paused'],
    'what playing to the end tells',
  );
  same(
    await evaluate(`told('finished')`),
    [{ loop: false, currentSrcID: 'a' }],
    'the end is told',
  );
  same(
    await evaluate(`told('loadingstatechanged').map((d) => [d.code, d.type])`),
    [[0, 'init'], [1, 'playable']],
    'the loading of the player',
  );
  const ticks = await evaluate<{ currentTime: number; currentSrcID: string }[]>(
    `told('timeupdate')`,
  );
  check(
    ticks.length >= 2 && ticks.length <= 20
      && ticks.every((tick) => tick.currentSrcID === 'a'),
    `timeupdate comes at the interval: ${JSON.stringify(ticks)}`,
  );
  same(
    await evaluate(`settle(200).then(() => told('timeupdate').length)`),
    ticks.length,
    'and stops with the sound',
  );
  const over = await evaluate<Record<string, number>>(`call('playerInfo')`);
  check(
    over['playbackState'] === 0 && Math.abs((over['duration'] ?? 0) - 300) < 1
      && Math.abs((over['cacheTime'] ?? 0) - 0.3) < 0.01,
    `playerInfo at the end: ${JSON.stringify(over)}`,
  );

  // The methods while a longer sound plays.
  await evaluate(`(make(), source('b', 'long'))`);
  same(
    await evaluate(
      `(() => { try { return call('playerInfo') } catch (error) { return error.name } })()`,
    ),
    'IndexSizeError',
    'playerInfo throws while nothing is buffered, as web-elements does',
  );
  same(
    await evaluate(`call('prepare') ?? null`),
    null,
    'prepare answers nothing',
  );
  await waitFor(
    `told('loadingstatechanged').some((d) => d.type === 'playable')`,
    'the prepared sound',
  );
  same(
    await evaluate(`[played(), fetched.length]`),
    [['stopped'], 2],
    'prepare downloads and does not play',
  );
  await evaluate(`void call('play')`);
  await waitFor(`played().includes('playing')`, 'the prepared sound to play');
  same(await evaluate(`fetched.length`), 2, 'play uses the prepared file');
  same(
    await evaluate(
      `[call('seek', { currentTime: 2000 }), call('mute', { mute: true }), call('setVolume', { volume: 0.5 })]`,
    ),
    [{ currentSrcID: 'b' }, { currentSrcID: 'b' }, { code: 1 }],
    'the answers of seek, mute and setVolume',
  );
  same(
    await evaluate(`told('seek')`),
    [{ seekresult: 1, currentSrcID: 'b' }],
    'seek is told',
  );
  await waitFor(
    `call('playerInfo').currentTime > 2`,
    'the sound to go on from there',
  );
  same(
    await evaluate(`call('playerInfo').playbackState`),
    1,
    'the state while it plays',
  );
  same(
    await evaluate(`call('pause')`),
    { currentSrcID: 'b' },
    'the answer of pause',
  );
  await waitFor(`played().at(-1) === 'paused'`, 'the pause');
  same(
    await evaluate(`call('playerInfo').playbackState`),
    2,
    'the state while it is paused',
  );
  same(await evaluate(`call('resume')`), {
    currentSrcID: 'b',
    loadingSrcID: '',
  }, 'the answer of resume');
  await waitFor(`played().at(-1) === 'playing'`, 'the resume');
  await evaluate(`player.parameterChanged('pause-on-hide', '')`);
  const hide =
    `(Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }), void document.dispatchEvent(new Event('visibilitychange')))`;
  await evaluate(hide);
  await waitFor(`played().at(-1) === 'paused'`, 'the pause of a hidden page');
  await evaluate(
    `(player.parameterChanged('pause-on-hide', 'false'), void call('resume'))`,
  );
  await waitFor(`played().at(-1) === 'playing'`, 'the resume');
  await evaluate(hide);
  same(
    await evaluate(`settle().then(() => played().at(-1))`),
    'playing',
    'the text false is no pause-on-hide',
  );
  same(
    await evaluate(`[call('stop'), told('playbackstatechanged').at(-1).type]`),
    [{ currentSrcID: 'b' }, 'stopped'],
    'stop is told at once',
  );
  await waitFor(`played().at(-1) === 'paused'`, 'the pause that stop makes');
  same(
    await evaluate(`call('playerInfo').currentTime`),
    0,
    'and goes back to the start',
  );

  // A loop.
  await evaluate(
    `(make(), player.parameterChanged('loop', ''), source('c', 'short'), void call('play'))`,
  );
  await waitFor(`played().includes('playing')`, 'the loop');
  same(
    await evaluate(
      `settle(700).then(() => [told('finished').length, played().at(-1)])`,
    ),
    [0, 'playing'],
    'a loop does not finish',
  );
  await evaluate(`player.parameterChanged('loop', null)`);
  await waitFor(
    `told('finished').length === 1`,
    'the end once it no longer loops',
  );

  // Errors.
  await evaluate(
    `(make(), player.parameterChanged('src', '{'), player.parameterChanged('src', '{"id":"x"}'), player.parameterChanged('src', null))`,
  );
  same(await evaluate(`told('error')`), [
    { code: -2, msg: '', from: 'res loader' },
    { code: -2, msg: '', from: 'res loader' },
    { code: -1, msg: '', from: 'res loader', currentSrcID: 'x' },
  ], 'the errors of a source');
  for (
    const [url, wanted] of [
      ['gone', [[-3, 'res loader']]],
      ['offline', [[-3, 'res loader']]],
      ['page', [[-6, 'player']]],
      ['noise', [[-6, 'player'], [-6, 'player']]],
    ] as const
  ) {
    await evaluate(
      `(make(), source('e', ${JSON.stringify(url)}), void call('play'))`,
    );
    await waitFor(
      `told('error').length >= ${String(wanted.length)}`,
      `the error of ${url}`,
    );
    same(
      await evaluate(
        `settle().then(() => told('error').map((d) => [d.code, d.from]))`,
      ),
      wanted,
      `the errors of ${url}`,
    );
    same(
      await evaluate(
        `(() => { const n = events.length; return settle().then(() => events.length - n) })()`,
      ),
      0,
      `nothing is told after the error of ${url}`,
    );
  }

  // A source changed while the old one downloads.
  await evaluate(
    `(make(), source('old', 'slow'), void call('play'), source('new', 'short'), void call('play'))`,
  );
  await waitFor(`told('finished').length === 1`, 'the new sound to end');
  same(
    await evaluate(
      `settle(300).then(() => [told('srcloadingstatechanged').map((d) => d.type + ' ' + d.currentSrcID), told('error'), told('finished').length])`,
    ),
    [['loading old', 'loading new', 'success new'], [], 1],
    'only the new source is played',
  );

  await evaluate(`(make(), source('f', 'long'), void call('play'))`);
  await waitFor(`played().includes('playing')`, 'a sound to dispose of');
  await evaluate(`player.dispose()`);
  same(
    await evaluate(
      `settle().then(() => { const n = events.length; return settle(200).then(() => events.slice(n, n + 3)) })`,
    ),
    [],
    'a disposed player tells nothing',
  );
  same(await evaluate(`rejections`), [], 'no promise is left rejected');
}

await runCheckPage({
  name: 'audio check',
  needs: ['runtime/audio-player.js'],
  html,
  run,
});

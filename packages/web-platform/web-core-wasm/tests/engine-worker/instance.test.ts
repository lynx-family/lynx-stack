// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The WebAssembly instance the cards of the engine's Worker share: when it is
// made, when it is given up, and what it keeps of a card that ended.
//
// Two mistakes of the engine leave it in use, a message it cannot read and an
// error it throws. A trap retires it: the cards on it go on and the next card
// gets another. A card of its own stands beside the failing one in each case.

import { afterEach, expect, rstest, test } from '@rstest/core';

import type { MainToEngine } from '../../ts/runtime/protocol.ts';
import {
  engineModule,
  type EngineWorkerProgram,
  eventually,
  type Network,
  type PageCard,
  scriptCard,
  startProgram,
  turn,
  VIEWPORT,
} from '../support/engine-worker.ts';

const PLAIN = scriptCard(`
globalThis.renderPage = () => {
  const box = __CreateView(0)
  __SetID(box, 'drawn')
  __SetInlineStyles(box, 'width: 30px; height: 20px')
  __AppendElement(__CreatePage('0', 0), box)
}`);
const RESIZE: MainToEngine = {
  type: 'resize',
  viewport: { ...VIEWPORT, width: 10, height: 10 },
};

let program: EngineWorkerProgram;
let requests = 0;

/** Starts the program with `answer` for the requests of the engine's module. */
async function start(
  answer: (url: URL, request: number) => ReturnType<Network> = engineModule,
): Promise<void> {
  requests = 0;
  program = await startProgram((url) =>
    url.pathname.endsWith('.wasm') ? answer(url, requests += 1) : undefined
  );
}

const instances = (): number[] => tap.engines.map(({ instance }) => instance);
const paint = `__AddInlineStyle(__GetPageElement(), 'background-color', 'red')`;

/** Whether a card's script still has its engine: what it changes is flushed. */
async function goesOn(card: PageCard): Promise<void> {
  const before = card.ops.length;
  card.run(`(${paint}, __FlushElementTree(), void 0)`);
  await eventually(() => card.ops.slice(before).join('\n'))
    .toContain('"background-color"');
}

afterEach(() => program.end());

test('two cards wait for one request of the module, each reports its failure, and the next asks again', async () => {
  const answer = Promise.withResolvers<Response>();
  await start((url, request) =>
    request === 1 ? answer.promise : engineModule(url)
  );
  const cards = [program.open(), program.open()];
  for (const card of cards) card.start(PLAIN);
  await turn();
  await turn();
  expect([requests, ...cards.map(({ received }) => received)])
    .toEqual([1, [], []]);
  answer.resolve(
    new Response('', { headers: { 'Content-Type': 'text/plain' } }),
  );
  await eventually(() => cards.map(({ errors }) => errors.length))
    .toEqual([1, 1]);
  expect(cards[0]!.errors[0]).toContain('MIME type');
  expect(cards[1]!.errors).toEqual(cards[0]!.errors);
  const next = await program.show(PLAIN);
  expect([requests, next.sizeOf('drawn'), next.errors])
    .toEqual([2, [30, 20], []]);
});

test('a card closed while the module is awaited gets no engine and says nothing but that it ended', async () => {
  const answer = Promise.withResolvers<void>();
  await start(async (url) => {
    await answer.promise;
    return engineModule(url);
  });
  const [gone, stays] = [program.open(), program.open()];
  gone.start(PLAIN);
  stays.start(PLAIN);
  gone.close();
  await turn();
  answer.resolve();
  await stays.drawn();
  expect([gone.received, stays.errors, tap.engines.length])
    .toEqual([[{ type: 'backgroundEnded' }], [], 1]);
});

test('a bundle with a section that cannot be read fails a card that had an engine', async () => {
  await start();
  const card = program.open();
  card.start(PLAIN, { bundle: { lepusCode: Uint8Array.of(7) } });
  await eventually(() => card.errors.length).toBe(1);
  expect(tap.engines.length).toBe(1);
});

for (
  const [what, cause] of [
    ['a message the engine cannot read', (card: PageCard) => {
      card.post({ type: 'resize' } as MainToEngine);
    }],
    ['an error the engine throws', (card: PageCard) => {
      const { exports } = card.engine;
      const resize = exports['engine_resize']!;
      // The glue throws for a pointer of nothing, as it does for a borrowed one.
      exports['engine_resize'] = (_, ...rest) => resize(0, ...rest);
      card.post(RESIZE);
    }],
  ] as const
) {
  test(`${what} is reported once by its own card and does not retire the instance`, async () => {
    await start();
    const broken = await program.show(PLAIN);
    const whole = await program.show(PLAIN);
    cause(broken);
    await eventually(() => broken.errors.length).toBe(1);
    await goesOn(whole);
    const next = await program.show(PLAIN);
    expect([broken.errors.length, whole.errors, next.errors])
      .toEqual([1, [], []]);
    expect(instances()).toEqual([0, 0, 0]);
  });
}

/**
 * Makes one function of a card's engine trap while it holds the engine:
 * `loadBundle` with a string past the end of the memory, which only a test can
 * write, since the glue copies what it is given into the memory first.
 */
function trap({ engine }: PageCard, name: string): void {
  engine.exports[name] = () =>
    tap.instances[engine.instance]!['engine_loadBundle']!(
      engine.pointer,
      0xfffffff0,
      8,
      0xfffffff0,
      8,
    );
}

for (
  const [what, cause] of [
    ['in a message', async (card: PageCard) => {
      trap(card, 'engine_resize');
      card.post(RESIZE);
      await eventually(() => card.errors.length).toBe(1);
      expect(card.errors[0]).toContain('RuntimeError');
    }],
    ['a script catches', (card: PageCard) => {
      trap(card, 'engine_flush');
      expect(card.run(
        `(() => { try { __FlushElementTree() } catch (error) { return [error.name, error instanceof Error] } })()`,
      )).toEqual(['RuntimeError', true]);
    }],
  ] as const
) {
  test(`after a trap ${what} the running card goes on and the next ones share a new instance`, async () => {
    // Freeing an engine a call trapped in says so on the console.
    const said = rstest.spyOn(console, 'error').mockImplementation(() => {});
    await start();
    const broken = await program.show(PLAIN);
    const whole = await program.show(PLAIN);
    await cause(broken);
    await goesOn(whole);
    const next = await program.show(PLAIN);
    const other = await program.show(PLAIN);
    expect(instances()).toEqual([0, 0, 1, 1]);
    expect([whole, next, other].map(({ errors }) => errors))
      .toEqual([[], [], []]);
    expect(next.sizeOf('drawn')).toEqual([30, 20]);
    said.mockRestore();
  });
}

test('the memory is no larger after the twentieth card than after the third', async () => {
  await start();
  const sizes: number[] = [];
  for (let count = 0; count < 20; count += 1) {
    const card = await program.show(PLAIN);
    card.close();
    await eventually(() => card.engine.freed).toBe(1);
    const memory = tap.instances[0]!['memory'] as unknown as WebAssembly.Memory;
    sizes.push(memory.buffer.byteLength);
  }
  expect(instances()).toEqual(sizes.map(() => 0));
  expect(sizes[19]).toBeLessThanOrEqual(sizes[2]!);
});

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What `event-target.ts` adds to the `EventTarget` of the realm, here Node's: the
// plain event, the report of an exception, and whether a listener was there. In
// which order it runs a capturing listener and another is the browser's.

import { beforeEach, expect, it } from '@rstest/core';
import { createContext } from '../../ts/builtins/event-target.ts';

const reports: unknown[] = [];
const make = () =>
  createContext(globalThis, (error) => {
    reports.push(error);
  });
let context: ReturnType<typeof make>;

beforeEach(() => {
  reports.length = 0;
  context = make();
});

it('gives each listener the event, in order, and reports one that throws', () => {
  const { source, dispatch } = context;
  const heard: unknown[] = [];
  const failure = Error('listener failed');
  const first = (event: unknown) => {
    heard.push(['first', event]);
    throw failure;
  };
  const last = (event: unknown) => {
    heard.push(['last', event]);
  };
  source.addEventListener('x', first);
  source.addEventListener('x', last);
  source.addEventListener('x', first);
  const event = { type: 'x', data: [1], origin: 'ENGINECONTEXT' };
  expect(dispatch(event)).toBe(true);
  expect(heard).toEqual([['first', event], ['last', event]]);
  expect(reports).toEqual([failure]);
  source.removeEventListener('x', first);
  dispatch(event);
  expect(heard).toHaveLength(3);
  source.removeEventListener('x', last);
  expect(dispatch(event)).toBe(false);
});

it('has capture in the identity of a listener', () => {
  const { source, dispatch } = context;
  let runs = 0;
  const both = () => runs += 1;
  source.addEventListener('x', both, true);
  source.addEventListener('x', both, { capture: true });
  source.addEventListener('x', both, false);
  dispatch({ type: 'x' });
  expect(runs).toBe(2);
  source.removeEventListener('x', both, { capture: true });
  dispatch({ type: 'x' });
  expect(runs).toBe(3);
});

it('removes a once listener before it runs, so it can add itself again', () => {
  const { source, dispatch } = context;
  let runs = 0;
  const again = () => {
    runs += 1;
    if (runs === 1) source.addEventListener('x', again, { once: true });
  };
  source.addEventListener('x', again, { once: true });
  expect([1, 2, 3].map(() => dispatch({ type: 'x' })))
    .toEqual([true, true, false]);
  expect(runs).toBe(2);
});

it('removes a listener when its signal aborts, and adds none for an aborted one', () => {
  const { source, dispatch } = context;
  const controller = new AbortController();
  const { signal } = controller;
  let runs = 0;
  source.addEventListener('x', () => runs += 1, { signal });
  dispatch({ type: 'x' });
  controller.abort();
  source.addEventListener('x', () => runs += 1, { signal });
  expect(dispatch({ type: 'x' })).toBe(false);
  expect(runs).toBe(1);
});

it('honors a removal in the current walk and defers new listeners', () => {
  const { source, dispatch } = context;
  const calls: string[] = [];
  const removed = () => calls.push('removed');
  const added = () => calls.push('added');
  source.addEventListener('x', () => {
    calls.push('first');
    source.removeEventListener('x', removed);
    source.addEventListener('x', added);
  });
  source.addEventListener('x', removed);
  dispatch({ type: 'x' });
  dispatch({ type: 'x' });
  expect(calls).toEqual(['first', 'first', 'added']);
});

it('ignores a listener that is no function', () => {
  Reflect.apply(context.source.addEventListener, undefined, ['x', null]);
  expect(context.dispatch({ type: 'x' })).toBe(false);
});

import './jsdom.js';
import { expect, rstest, test } from '@rstest/core';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { DispatchEventResult } from '../ts/client/LynxCrossThreadContext.js';
import { createBackgroundLynx } from '../ts/client/background/background-apis/createBackgroundLynx.js';
import type { NativeApp } from '../ts/types/index.js';

test('background getJSContext dispatches synchronously within one card without RPC', () => {
  const invoke = rstest.fn();
  const rpc = { createCall: () => rstest.fn(), invoke } as unknown as Rpc;
  const createCard = () => createBackgroundLynx({}, {}, {} as NativeApp, rpc);
  const { nativeLynx, dispose } = createCard();
  const otherCard = createCard();
  const local = nativeLynx.getJSContext();
  const listener = rstest.fn((event: Event) => event.currentTarget);
  const unrelated = rstest.fn();
  expect(nativeLynx.getJSContext()).toBe(local);
  expect(local).toBeInstanceOf(EventTarget);
  local.addEventListener('ping', listener);
  nativeLynx.getCoreContext().addEventListener('ping', unrelated);
  otherCard.nativeLynx.getJSContext().addEventListener('ping', unrelated);

  const event = { type: 'ping', data: { id: 7 } };
  expect(local.dispatchEvent(event)).toBe(DispatchEventResult.NotCanceled);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.results[0]?.value).toBe(local);
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ ...event, origin: 'JSContext' }),
  );
  expect(unrelated).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  local.removeEventListener('ping', listener);
  local.dispatchEvent(event);
  expect(listener).toHaveBeenCalledTimes(1);
  local.addEventListener('ping', listener);
  local.onTriggerEvent = dispose;
  local.dispatchEvent(event);
  local.dispatchEvent(event);
  expect(listener).toHaveBeenCalledTimes(1);
  otherCard.nativeLynx.getJSContext().dispatchEvent(event);
  expect(unrelated).toHaveBeenCalledTimes(1);
  otherCard.dispose();
});

test('background postMessage calls the trigger hook before message listeners', () => {
  const rpc = { createCall: () => rstest.fn() } as unknown as Rpc;
  const { nativeLynx } = createBackgroundLynx({}, {}, {} as NativeApp, rpc);
  const local = nativeLynx.getJSContext();
  const calls: string[] = [];
  local.onTriggerEvent = event => calls.push(`before:${event.type}`);
  local.addEventListener('message', event => {
    calls.push((event as MessageEvent<string>).data);
  });
  local.postMessage('hello');
  expect(calls).toEqual(['before:message', 'hello']);
});

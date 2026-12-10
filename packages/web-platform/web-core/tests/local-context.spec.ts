import './jsdom.js';
import { afterEach, expect, rstest, test } from '@rstest/core';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { DispatchEventResult } from '../ts/client/LynxCrossThreadContext.js';
import { createBackgroundLynx } from '../ts/client/background/background-apis/createBackgroundLynx.js';
import { createMainThreadGlobalAPIs } from '../ts/client/mainthread/createMainThreadGlobalAPIs.js';
import { LynxViewElement } from '../ts/client/mainthread/LynxView.js';
import { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { createServerLynx } from '../ts/server/createServerLynx.js';
import type { JSRealm, NativeApp } from '../ts/types/index.js';

afterEach(() => rstest.unstubAllGlobals());

test('background getJSContext dispatches synchronously within one card without RPC', () => {
  const invoke = rstest.fn();
  const rpc = { createCall: () => rstest.fn(), invoke } as unknown as Rpc;
  const createCard = () => createBackgroundLynx({}, {}, {} as NativeApp, rpc);
  const { nativeLynx, dispose } = createCard();
  const otherCard = createCard();
  const local = nativeLynx.getJSContext();
  const listener = rstest.fn();
  const unrelated = rstest.fn();
  expect(nativeLynx.getJSContext()).toBe(local);
  local.addEventListener('ping', listener);
  nativeLynx.getCoreContext().addEventListener('ping', unrelated);
  otherCard.nativeLynx.getJSContext().addEventListener('ping', unrelated);

  const event = { type: 'ping', data: { id: 7 } };
  expect(local.dispatchEvent(event)).toBe(DispatchEventResult.NotCanceled);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({ ...event, origin: 'JSContext' }),
  );
  expect(unrelated).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  local.removeEventListener('ping', listener);
  local.dispatchEvent(event);
  local.addEventListener('ping', listener);
  dispose();
  local.dispatchEvent(event);
  expect(listener).toHaveBeenCalledTimes(1);
  otherCard.nativeLynx.getJSContext().dispatchEvent(event);
  expect(unrelated).toHaveBeenCalledTimes(1);
  otherCard.dispose();
});

test('main-thread getCoreContext is local to the view and independent of getJSContext', async () => {
  rstest.stubGlobal('cancelAnimationFrame', rstest.fn());
  const view = new LynxViewElement();
  const instance = new LynxViewInstance(
    view,
    {},
    {},
    'http://localhost/main.web.bundle',
    view.attachShadow({ mode: 'open' }),
    { globalWindow: {} } as JSRealm,
    false,
    undefined,
  );
  const { lynx } = createMainThreadGlobalAPIs(instance);
  const local = lynx.getCoreContext();
  const listener = rstest.fn();
  const remote = rstest.fn();
  try {
    expect(lynx.getCoreContext()).toBe(local);
    local.addEventListener('message', listener);
    lynx.getJSContext().addEventListener('message', remote);
    local.postMessage('hello');
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        data: 'hello',
        origin: 'CoreContext',
      }),
    );
    expect(remote).not.toHaveBeenCalled();
  } finally {
    await instance[Symbol.asyncDispose]();
  }
  local.postMessage('after teardown');
  expect(listener).toHaveBeenCalledTimes(1);
});

test('SSR main-thread contexts do not share listeners between renders', () => {
  const first = createServerLynx({}, {}).getCoreContext();
  const second = createServerLynx({}, {}).getCoreContext();
  const calls: string[] = [];
  first.onTriggerEvent = () => calls.push('before');
  first.addEventListener('ping', () => calls.push('listener'));
  const event = { type: 'ping', data: {} };
  second.dispatchEvent(event);
  first.dispatchEvent(event);
  expect(calls).toEqual(['before', 'listener']);
});

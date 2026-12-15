import './jsdom.js';
import { afterEach, expect, rstest, test } from '@rstest/core';
import { DispatchEventResult } from '../ts/client/LynxCrossThreadContext.js';
import { LynxViewElement } from '../ts/client/mainthread/LynxView.js';
import { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { createMainThreadGlobalAPIs } from '../ts/client/mainthread/createMainThreadGlobalAPIs.js';
import { createServerLynx } from '../ts/server/createServerLynx.js';
import type { JSRealm } from '../ts/types/index.js';

afterEach(() => rstest.unstubAllGlobals());

function createViewInstance() {
  const view = new LynxViewElement();
  return new LynxViewInstance(
    view,
    {},
    {},
    'http://localhost/main.web.bundle',
    view.attachShadow({ mode: 'open' }),
    { globalWindow: {} } as JSRealm,
    false,
    undefined,
  );
}

test('getCoreContext dispatches synchronously only within its main-thread view', async () => {
  rstest.stubGlobal('cancelAnimationFrame', rstest.fn());
  const first = createViewInstance();
  const second = createViewInstance();
  const { lynx } = createMainThreadGlobalAPIs(first);
  const local = lynx.getCoreContext();
  const other = createMainThreadGlobalAPIs(second).lynx.getCoreContext();
  const listener = rstest.fn();
  const unrelated = rstest.fn();
  const event = { type: 'ping', data: { id: 1 } };
  try {
    expect(lynx.getCoreContext()).toBe(local);
    local.addEventListener('ping', listener);
    other.addEventListener('ping', unrelated);
    lynx.getJSContext().addEventListener('ping', unrelated);

    expect(local.dispatchEvent(event)).toBe(DispatchEventResult.NotCanceled);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ ...event, origin: 'CoreContext' }),
    );
    expect(unrelated).not.toHaveBeenCalled();
    local.removeEventListener('ping', listener);
    local.dispatchEvent(event);
    expect(listener).toHaveBeenCalledTimes(1);
    local.addEventListener('ping', listener);
  } finally {
    await first[Symbol.asyncDispose]();
    await second[Symbol.asyncDispose]();
  }
  local.dispatchEvent(event);
  expect(listener).toHaveBeenCalledTimes(1);
});

test('SSR returns empty placeholders for both script contexts', () => {
  const lynx = createServerLynx({}, {});
  expect(lynx.getCoreContext()).toStrictEqual({});
  expect(lynx.getJSContext()).toStrictEqual({});
});

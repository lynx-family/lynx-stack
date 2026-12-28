// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import { beforeEach, describe, expect, test } from '@rstest/core';
import type { Rpc, RpcCallType } from '@lynx-js/web-worker-rpc';
import { createElement } from '../ts/client/background/background-apis/createElement.js';
import { triggerElementMethodEndpoint } from '../ts/client/endpoints.js';
import { registerTriggerElementMethodEndpointHandler } from '../ts/client/mainthread/crossThreadHandlers/registerTriggerElementMethodEndpointHandler.js';
import { createElementAPI } from '../ts/client/mainthread/elementAPIs/createElementAPI.js';
import { WASMJSBinding } from '../ts/client/mainthread/elementAPIs/WASMJSBinding.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { createTestLynxViewInstance } from './createTestLynxViewInstance.js';

type TriggerElementMethodHandler = (
  ...args: Parameters<RpcCallType<typeof triggerElementMethodEndpoint>>
) => void;

describe('createElement.setProperty', () => {
  let handler: TriggerElementMethodHandler;
  let target: HTMLElement;
  let rpc: Rpc;

  beforeEach(() => {
    const rootDom = document.createElement('div').attachShadow({
      mode: 'open',
    });
    const binding = new WASMJSBinding(createTestLynxViewInstance(rootDom));
    const apis = createElementAPI(rootDom, binding, true, true, true);
    const root = apis.__CreatePage('page', 0);
    target = apis.__CreateElement('view', 0);
    apis.__SetID(target, 'playlist-page');
    apis.__AppendElement(root, target);
    apis.__FlushElementTree();

    registerTriggerElementMethodEndpointHandler(
      {
        registerHandler: (
          endpoint: unknown,
          callback: TriggerElementMethodHandler,
        ) => {
          expect(endpoint).toBe(triggerElementMethodEndpoint);
          handler = callback;
        },
      } as Rpc,
      {
        rootDom,
        mainThreadGlobalThis: apis,
      } as unknown as LynxViewInstance,
    );

    rpc = {
      createCall: (endpoint: unknown) => {
        expect(endpoint).toBe(triggerElementMethodEndpoint);
        return (...args: Parameters<TriggerElementMethodHandler>) =>
          handler(...args);
      },
    } as Rpc;
  });

  test('sets CSS custom properties on the target element', () => {
    const el = createElement('#playlist-page', rpc);
    el.setProperty({
      '--title-opacity': '0.5',
      '--fade-opacity': '0.5',
    });

    expect(target.style.getPropertyValue('--title-opacity')).toBe('0.5');
    expect(target.style.getPropertyValue('--fade-opacity')).toBe('0.5');
  });

  test('updates existing properties and removes nullish properties', () => {
    const el = createElement('#playlist-page', rpc);
    el.setProperty({
      '--title-opacity': '1',
      'background-color': 'red',
    });
    expect(target.style.getPropertyValue('--title-opacity')).toBe('1');
    expect(target.style.getPropertyValue('background-color')).toBe('red');

    el.setProperty({
      '--title-opacity': null,
    });
    expect(target.style.getPropertyValue('--title-opacity')).toBe('');
    expect(target.style.getPropertyValue('background-color')).toBe('red');
  });

  test('is a no-op when the target element does not exist', () => {
    const el = createElement('#missing-element', rpc);
    expect(() =>
      el.setProperty({
        '--title-opacity': '1',
      })
    ).not.toThrow();
  });
});

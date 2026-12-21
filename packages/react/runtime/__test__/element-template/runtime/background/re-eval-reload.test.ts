// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, render } from 'preact';
import { Component } from 'preact/compat';

import { setupSharedLynxEnv } from '../../../../src/core/lynx/env.js';
import { pageElementTemplateRoot } from '../../../../src/element-template/background/instance.js';
import {
  installElementTemplateCommitHook,
  uninstallElementTemplateCommitHookForTesting,
} from '../../../../src/element-template/background/commit-hook.js';
import { callDestroyLifetimeFun } from '../../../../src/element-template/native/callDestroyLifetimeFun.js';
import { reloadBackground } from '../../../../src/element-template/native/reload-background.js';
import { __root } from '../../../../src/element-template/runtime/page/root-instance.js';
import { ElementTemplateEnvManager } from '../../test-utils/debug/envManager.js';

describe('ElementTemplate entry reload', () => {
  const env = new ElementTemplateEnvManager();

  beforeEach(() => {
    env.resetEnv('background');
    vi.stubGlobal('__EXPERIMENTAL_RE_EVAL_JS_ON_RELOAD__', true);
    lynx[Symbol.for('__LYNX_ENTRY_SUPPORTS_RE_EVAL__')] = true;
    installElementTemplateCommitHook();
  });

  afterEach(() => {
    uninstallElementTemplateCommitHookForTesting();
    delete lynx[Symbol.for('__LYNX_ENTRY_SUPPORTS_RE_EVAL__')];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('runs old component cleanup without sending removals to the new native tree', () => {
    const cleanup = vi.fn();
    class Probe extends Component {
      componentWillUnmount() {
        cleanup();
      }
      render() {
        return createElement('view', null, 'old page');
      }
    }
    __root.__jsx = createElement(Probe);
    render(__root.__jsx, __root as never);
    pageElementTemplateRoot.hydrated = true;
    const dispatch = vi.spyOn(lynx.getCoreContext(), 'dispatchEvent');
    dispatch.mockClear();
    const oldRoot = __root;
    lynx.__initData = { retained: 'initial', count: 1 };
    const reloadCard = vi.fn(() => {
      expect(cleanup).toHaveBeenCalledOnce();
      expect(oldRoot.__jsx).toBeUndefined();
      expect(dispatch).not.toHaveBeenCalled();
      return true;
    });
    vi.spyOn(lynx, 'getApp').mockReturnValue({ callDestroyLifetimeFun, reloadCard } as never);
    const options = { processorName: 'reload' };

    reloadBackground({ count: 2 }, options);

    expect(reloadCard).toHaveBeenCalledWith({ retained: 'initial', count: 2 }, options);
    // An already queued old globalProps rerender cannot remount its page.
    render(oldRoot.__jsx, oldRoot as never);
    expect(dispatch).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('drops prior initData when reload requests resetPageData', () => {
    lynx.__initData = { retained: 'initial', count: 1 };
    const reloadCard = vi.fn(() => true);
    vi.spyOn(lynx, 'getApp').mockReturnValue({ callDestroyLifetimeFun, reloadCard } as never);
    const options = { resetPageData: true };

    reloadBackground({ count: 2 }, options);
    expect(reloadCard).toHaveBeenCalledWith({ count: 2 }, options);

    lynx.__initData = { retained: 'initial', count: 2 };
    reloadCard.mockClear();
    reloadBackground({}, options);
    expect(reloadCard).toHaveBeenCalledWith({}, options);
  });

  it('retires the bound BTS page scope before reloadCard rebinds lynx.getApp() to a fresh card', () => {
    type ReloadableApp = {
      _params: { initData: Record<string, unknown>; updateData: Record<string, unknown> };
      callDestroyLifetimeFun?: () => void;
      onAppReload?: (data: Record<string, unknown>, options?: Record<string, unknown>) => void;
      updateCardData?: (data: Record<string, unknown>) => void;
      reloadCard?: (data: Record<string, unknown>, options?: Record<string, unknown>) => boolean;
    };

    let reloadedPage: ReturnType<typeof bindPage> | undefined;
    const oldApp: ReloadableApp = {
      _params: {
        initData: { retained: 'initial', count: 1 },
        updateData: {},
      },
      reloadCard: vi.fn((data: Record<string, unknown>) => {
        expect(oldPage.isDestroyed()).toBe(true);
        currentApp = {
          _params: {
            initData: data,
            updateData: {},
          },
        };
        setupSharedLynxEnv();
        reloadedPage = bindPage();
        expect(reloadedPage).not.toBe(oldPage);
        expect(reloadedPage.isDestroyed()).toBe(false);
        expect(reloadedPage.getInitData()).toEqual({ retained: 'initial', count: 2 });
        expect(lynx.__initData).toEqual({ retained: 'initial', count: 2 });
        return true;
      }),
    };
    let currentApp: ReloadableApp = oldApp;
    vi.spyOn(lynx, 'getApp').mockImplementation(() => currentApp as never);

    setupSharedLynxEnv();
    const oldPage = bindPage();
    const oldUpdateSpy = vi.fn();
    oldPage.onDestroy(callDestroyLifetimeFun);
    oldPage.onReload(reloadBackground);
    oldPage.onUpdateData(oldUpdateSpy);

    const options = { processorName: 'reload' };
    oldApp.onAppReload!({ count: 2 }, options);

    expect(oldApp.reloadCard).toHaveBeenCalledExactlyOnceWith({ retained: 'initial', count: 2 }, options);
    expect(oldPage.isDestroyed()).toBe(true);
    oldApp.updateCardData!({ count: 99 });
    oldApp.onAppReload!({ count: 100 });
    expect(oldUpdateSpy).not.toHaveBeenCalled();
    expect(oldApp.reloadCard).toHaveBeenCalledTimes(1);
    expect(reloadedPage?.isDestroyed()).toBe(false);
  });
});

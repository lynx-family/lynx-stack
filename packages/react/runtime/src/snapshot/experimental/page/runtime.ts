// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createElement, render } from 'preact';
import type { ComponentType, ContainerNode } from 'preact';

import type { WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';
import { getExecutingWorkletRoot, withWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';

import type { NativePageEvents, PageMessages, PageProps, PageRegistration } from './protocol.js';
import { createPageScope } from './scope.js';
import { installLazyStyleHooks } from '../../../core/lynx/lazyStyles.js';
import type { LazyPage } from '../../../core/lynx/lazyStyles.js';
import { registerDestroyTask } from '../../../core/runtime-destroy.js';
import {
  attachMainThreadSnapshotRoot,
  createMainThreadSnapshotRoot,
  destroyMainThreadSnapshotRoot,
} from '../../lifecycle/mainThreadRoot.js';
import { replaceCommitHook } from '../../lifecycle/patch/commit.js';
import { updateSnapshotRoot } from '../../lifecycle/patch/updateMainThread.js';
import {
  createBackgroundSnapshotRoot,
  destroyBackgroundSnapshotRoot,
  hydrateBackgroundSnapshotRoot,
} from '../../lifecycle/root.js';
import { getExecutingSnapshotDocument } from '../../lifecycle/rootScope.js';
import type { BackgroundSnapshotInstance } from '../../snapshot/backgroundSnapshot.js';
import type { SnapshotInstance } from '../../snapshot/snapshot.js';
import type { SerializedSnapshotInstance } from '../../snapshot/types.js';

interface EventTarget {
  addEventListener(type: string, listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data: unknown }) => void): void;
}
interface MainInstance {
  pageId: string;
  Component: ComponentType<PageProps>;
  root: SnapshotInstance;
  scope: WorkletRootScope;
  host: FiberElement;
  componentName: string;
  sheets: StyleSheet[];
  version: number;
}
interface BackgroundInstance {
  Component: ComponentType<PageProps>;
  root: BackgroundSnapshotInstance;
}

function releaseAll<T>(pages: Map<string, T>, release: (page: T) => void): void {
  for (const page of pages.values()) {
    try {
      release(page);
    } catch (error) {
      lynx.reportError(error as Error);
    }
  }
  pages.clear();
}

/** A host can load its entry with zero documents. Each page owns its own first screen. */
export function createPageRuntime(
  components: ReadonlyMap<string, PageRegistration>,
  onDispose: () => void,
): () => void {
  const main = __MAIN_THREAD__;
  const channel = main ? lynx.getJSContext() : lynx.getCoreContext();
  const removers: (() => void)[] = [];
  const retired = new Set<string>();
  let disposed = false;
  let releaseInstances: () => void;

  function send<K extends keyof PageMessages>(type: K, data: PageMessages[K]): void {
    channel.dispatchEvent({ type, data: JSON.stringify(data) });
  }
  function listen<T>(target: EventTarget, type: string, json: boolean, callback: (data: T) => void): void {
    const listener = (event: { data: unknown }) => {
      if (disposed) return;
      try {
        callback((json ? JSON.parse(event.data as string) : event.data) as T);
      } catch (error) {
        lynx.reportError(error as Error);
      }
    };
    target.addEventListener(type, listener);
    removers.push(() => target.removeEventListener(type, listener));
  }

  function native<K extends keyof NativePageEvents>(type: K, callback: (data: NativePageEvents[K]) => void): void {
    listen(lynx.getNative(), type, false, callback);
  }
  function receive<K extends keyof PageMessages>(type: K, callback: (data: PageMessages[K]) => void): void {
    listen(channel, type, true, callback);
  }
  function component(componentName: string, pageId: string) {
    const registration = components.get(componentName);
    if (!registration) throw new Error('Unknown page component: ' + componentName);
    const Component = registration.provider({ pageId });
    if (typeof Component !== 'function') throw new Error('Invalid page provider: ' + componentName);
    return Component;
  }
  if (main) {
    const instances = new Map<string, MainInstance>();
    const loadedSheets = new Map<string, StyleSheet>();
    function loadSheet(key: string): StyleSheet {
      let sheet = loadedSheets.get(key);
      if (!sheet) {
        sheet = __LoadStyleSheet(key, '__Card__') ?? undefined;
        if (!sheet) throw new Error(`Cannot load page stylesheet: ${key}`);
        loadedSheets.set(key, sheet);
      }
      return sheet;
    }

    // The first render runs before attachment. Collect its sheets until
    // attach, then direct subsequent imports to the same native document.
    const lazyPages = new WeakMap<WorkletRootScope, { sheets: Map<string, StyleSheet>; host?: FiberElement }>();
    function adopt(scope: WorkletRootScope, source: string, sheet: StyleSheet): boolean {
      const page = lazyPages.get(scope);
      if (!page) return false;
      if (!scope.disposed && !page.sheets.has(source)) {
        page.sheets.set(source, sheet);
        const host = page.host;
        if (host) withWorkletRoot(scope, () => __AdoptStyleSheet(host, sheet));
      }
      return true;
    }
    removers.push(installLazyStyleHooks({
      sync(source, sheet) {
        const scope = getExecutingWorkletRoot();
        return !!scope && adopt(scope, source, sheet);
      },
      adopt({ id, version }, source, sheet) {
        const instance = instances.get(id);
        if (instance?.version === version) adopt(instance.scope, source, sheet);
      },
    }));

    function prepare(pageId: string, Component: ComponentType<PageProps>, props: PageProps) {
      const scope = createPageScope(pageId);
      lazyPages.set(scope, { sheets: new Map() });
      return createMainThreadSnapshotRoot(createElement(Component, props) as unknown as React.ReactNode, scope);
    }

    function mount(pageId: string, page: MainInstance, props: PageProps, viewport?: PageViewport): void {
      const { root, scope, host, componentName, version } = page;
      withWorkletRoot(scope, () => {
        const lazy = lazyPages.get(scope)!;
        lazy.host = host;
        const sheets = [...page.sheets, ...lazy.sheets.values()];
        if (version || sheets.length) {
          const changed = __ReplaceStyleSheets(host, sheets);
          if (!version && !changed) throw new Error('Native page stylesheet installation failed.');
        }
        // Reload keeps the most recent measurement on the existing native document.
        attachMainThreadSnapshotRoot(root, scope, host, viewport ? { lynxViewport: viewport } : {});
      });
      send('__PageFrame', { pageId, componentName, version, props, snapshot: JSON.stringify(root) });
    }

    function release(page: MainInstance): void {
      try {
        withWorkletRoot(page.scope, () => {
          try {
            destroyMainThreadSnapshotRoot(page.root, page.scope);
          } finally {
            __FlushElementTree(page.host, {});
          }
        });
      } finally {
        __ReleasePage(page.pageId);
      }
    }

    function destroy({ pageId }: { pageId: string }): void {
      if (retired.has(pageId)) return;
      retired.add(pageId);
      const page = instances.get(pageId);
      instances.delete(pageId);
      try {
        if (page) release(page);
      } finally {
        send('__PageDestroy', { pageId });
      }
    }

    native('__PageCreate', ({ pageId, componentName, initialProps, viewport }) => {
      if (retired.has(pageId) || instances.has(pageId)) return;
      if (
        typeof __EnterPage !== 'function' || typeof __LeavePage !== 'function'
        || typeof __ReleasePage !== 'function'
      ) {
        throw new Error('PageRegistry requires a Lynx SDK with independent page support.');
      }
      const Component = component(componentName, pageId);
      const sheets = components.get(componentName)!.styleSheets.map(key => loadSheet(key));
      const host = __CreatePage('surface:' + pageId, 0, { lynxSurfaceId: pageId });
      if (!host) throw new Error('Native page creation failed.');
      try {
        const prepared = prepare(pageId, Component, initialProps);
        const page = { ...prepared, pageId, host, Component, componentName, sheets, version: 0 };
        instances.set(pageId, page);
        mount(pageId, page, initialProps, viewport);
      } catch (error) {
        if (instances.has(pageId)) destroy({ pageId });
        else __ReleasePage(pageId);
        throw error;
      }
    });
    native('__PageResize', ({ pageId, viewport }) => {
      const page = instances.get(pageId);
      if (page) withWorkletRoot(page.scope, () => __FlushElementTree(page.host, { lynxViewport: viewport }));
    });
    native('__PageUpdate', ({ pageId, props }) => {
      const page = instances.get(pageId);
      if (page) send('__PageUpdate', { pageId, props, version: page.version });
    });
    native('__PageReload', ({ pageId, props }) => {
      const page = instances.get(pageId);
      if (!page) return;
      const prepared = prepare(pageId, page.Component, props);
      try {
        destroyMainThreadSnapshotRoot(page.root, page.scope);
        Object.assign(page, prepared);
        page.version++;
        mount(pageId, page, props);
      } catch (error) {
        try {
          if (page.root !== prepared.root) destroyMainThreadSnapshotRoot(prepared.root, prepared.scope);
        } finally {
          destroy({ pageId });
        }
        throw error;
      }
    });
    native('__PageDestroy', destroy);
    receive('__PagePatch', ({ pageId, patchList, patchOptions }) => {
      const page = instances.get(pageId);
      if (page) {
        updateSnapshotRoot({ data: JSON.stringify(patchList), patchOptions }, page.version, page.scope, page.host);
      }
    });
    releaseInstances = () => releaseAll(instances, release);
  } else {
    replaceCommitHook();
    const pageOwners = new WeakMap<object, LazyPage>();
    removers.push(installLazyStyleHooks({
      request() {
        const document = getExecutingSnapshotDocument();
        return document && pageOwners.get(document);
      },
    }));
    const instances = new Map<string, BackgroundInstance>();
    receive('__PageFrame', ({ pageId, componentName, props, snapshot, version }) => {
      if (retired.has(pageId)) return;
      const previous = instances.get(pageId);
      if (previous && previous.root.ownerDocument.reloadVersion >= version) return;
      const Component = previous?.Component ?? component(componentName, pageId);
      const root = createBackgroundSnapshotRoot({
        commitMode: 'ordered',
        dispatchPatch: ({ patchList, patchOptions }) => send('__PagePatch', { pageId, patchList, patchOptions }),
      });
      root.ownerDocument.reloadVersion = version;
      pageOwners.set(root.ownerDocument, { id: pageId, version });
      instances.set(pageId, { Component, root });
      try {
        if (previous) destroyBackgroundSnapshotRoot(previous.root);
        render(createElement(Component, props), root as unknown as ContainerNode);
        hydrateBackgroundSnapshotRoot(root, JSON.parse(snapshot) as SerializedSnapshotInstance, {
          reloadVersion: version,
        });
      } catch (error) {
        destroyBackgroundSnapshotRoot(root);
        throw error;
      }
    });
    receive('__PageUpdate', ({ pageId, version, props }) => {
      const page = instances.get(pageId);
      if (!page || page.root.ownerDocument.disposed || page.root.ownerDocument.reloadVersion !== version) return;
      render(createElement(page.Component, props), page.root as unknown as ContainerNode);
    });
    receive('__PageDestroy', ({ pageId }) => {
      retired.add(pageId);
      const page = instances.get(pageId);
      instances.delete(pageId);
      if (page) destroyBackgroundSnapshotRoot(page.root);
    });
    releaseInstances = () => releaseAll(instances, page => destroyBackgroundSnapshotRoot(page.root));
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    try {
      releaseInstances();
    } finally {
      removers.splice(0).forEach(remove => remove());
      onDispose();
    }
  }
  listen(lynx.getNative(), '__DestroyLifetime', false, dispose);
  removers.push(registerDestroyTask(dispose));
  return dispose;
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createElement, render } from 'preact';
import type { ComponentType, ContainerNode } from 'preact';

import { WorkletRootScope, withWorkletRoot } from '@lynx-js/react/worklet-runtime/bindings';

import { RELOAD_VERSION } from './protocol.js';
import type {
  ComponentProvider,
  CreateTransfer,
  SyncFirstScreen,
  TransferInstance,
  TransferProps,
  UpdateMainThread,
  UpdateTransfer,
} from './protocol.js';
import { registerDestroyTask } from '../../../core/runtime-destroy.js';
import { destroyMainThreadSnapshotRoot } from '../../lifecycle/mainThreadRoot.js';
import { hydrateBackgroundSnapshotRoot, replaceCommitHook } from '../../lifecycle/patch/commit.js';
import { updateSnapshotRoot } from '../../lifecycle/patch/updateMainThread.js';
import { destroyBackgroundSnapshotRoot } from '../../lifecycle/root.js';
import { __pendingListUpdates } from '../../list/pendingListUpdates.js';
import { render as renderFirstScreen } from '../../renderToOpcodes/index.js';
import { createBackgroundSnapshotRoot } from '../../snapshot/backgroundSnapshot.js';
import type { BackgroundSnapshotInstance } from '../../snapshot/backgroundSnapshot.js';
import { __page, __pageId } from '../../snapshot/definition.js';
import { SnapshotInstance } from '../../snapshot/snapshot.js';
import type { SerializedSnapshotInstance } from '../../snapshot/types.js';
import { applyRefQueue } from '../../snapshot/workletRef.js';

interface EventTarget {
  addEventListener(type: string, listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data: unknown }) => void): void;
}
interface MainInstance {
  Component: ComponentType<TransferProps>;
  root: SnapshotInstance;
  scope: WorkletRootScope;
  host: FiberElement;
  version: number;
}
interface BackgroundInstance {
  Component: ComponentType<TransferProps>;
  root: BackgroundSnapshotInstance;
}

/** Installs the opt-in host protocol; ordinary Snapshot rendering stays untouched. */
export function createTransferRuntime(providers: Map<string, ComponentProvider>, onDispose?: () => void): () => void {
  const main = __MAIN_THREAD__;
  const channel = main ? lynx.getJSContext() : lynx.getCoreContext();
  const removers: (() => void)[] = [];
  const retired = new Set<string>();
  let disposed = false;
  let releaseInstances: () => void;

  function send(type: string, data: unknown): void {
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
  function component(init: CreateTransfer): ComponentType<TransferProps> {
    const provider = providers.get(init.componentName);
    if (!provider) throw new Error(`Unknown transfer component: ${init.componentName}`);
    const Component = provider({ transferId: init.transferId });
    if (typeof Component !== 'function') {
      throw new Error(`Transfer provider must return a component: ${init.componentName}`);
    }
    return Component;
  }
  function releaseAll<T>(instances: Map<string, T>, release: (instance: T) => void): void {
    let failed = false;
    let firstError: unknown;
    for (const instance of instances.values()) {
      try {
        release(instance);
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
      }
    }
    instances.clear();
    if (failed) throw firstError;
  }

  if (main) {
    const instances = new Map<string, MainInstance>();
    const pending = new Map<string, CreateTransfer>();
    let reloadingPage = false;

    function prepare(Component: ComponentType<TransferProps>, props: TransferProps, version: number) {
      const scope = new WorkletRootScope();
      const root = withWorkletRoot(scope, () => new SnapshotInstance('root'));
      root.setAttribute(RELOAD_VERSION, version);
      try {
        withWorkletRoot(scope, () => {
          renderFirstScreen(createElement(Component, props), undefined, root);
        });
      } catch (error) {
        destroyMainThreadSnapshotRoot(root, scope);
        throw error;
      }
      return { root, scope };
    }
    function attach(instance: MainInstance): void {
      const { root, scope, host } = instance;
      root.__elements = [host];
      root.__element_root = host;
      withWorkletRoot(scope, () => {
        for (const child of root.childNodes) {
          root.__removeChild(child);
          root.insertBefore(child);
        }
        __pendingListUpdates.flush();
        applyRefQueue();
      });
      __FlushElementTree(__page, {});
    }
    function sync(transferId: string, instance: MainInstance): void {
      send(
        '__TransferSyncFirstScreen',
        { transferId, snapshot: JSON.stringify(instance.root) } satisfies SyncFirstScreen,
      );
    }
    function release(instance: MainInstance): void {
      try {
        destroyMainThreadSnapshotRoot(instance.root, instance.scope);
      } finally {
        __RemoveElement(__page, instance.host);
      }
    }
    function create(init: CreateTransfer): void {
      if (retired.has(init.transferId) || instances.has(init.transferId)) return;
      if (!__page || reloadingPage) {
        pending.set(init.transferId, init);
        return;
      }
      const Component = component(init);
      const prepared = prepare(Component, init.initialProps, 0);
      let host: FiberElement | undefined;
      let appended = false;
      let instance: MainInstance;
      try {
        host = __CreateElement('transfer-view', __pageId);
        __SetAttribute(host, 'transfer-id', init.transferId);
        __AppendElement(__page, host);
        appended = true;
        instance = { ...prepared, Component, host, version: 0 };
        attach(instance);
      } catch (error) {
        try {
          destroyMainThreadSnapshotRoot(prepared.root, prepared.scope);
        } finally {
          if (appended) __RemoveElement(__page, host!);
        }
        throw error;
      }
      instances.set(init.transferId, instance);
      send('__CreateTransfer', init);
      sync(init.transferId, instance);
    }
    function update(data: UpdateTransfer, reload: boolean): void {
      const queued = pending.get(data.transferId);
      if (queued) {
        pending.set(data.transferId, { ...queued, initialProps: data.props });
        return;
      }
      const instance = instances.get(data.transferId);
      if (!instance) return;
      if (reload) {
        const prepared = prepare(instance.Component, data.props, instance.version + 1);
        try {
          destroyMainThreadSnapshotRoot(instance.root, instance.scope);
          Object.assign(instance, prepared);
          instance.version++;
          attach(instance);
        } catch (error) {
          try {
            if (instance.root !== prepared.root) destroyMainThreadSnapshotRoot(prepared.root, prepared.scope);
          } finally {
            destroy(data);
          }
          throw error;
        }
        send('__ReloadTransfer', data);
        sync(data.transferId, instance);
      } else send('__UpdateTransfer', data);
    }
    function destroy({ transferId }: TransferInstance): void {
      if (retired.has(transferId)) return;
      retired.add(transferId);
      pending.delete(transferId);
      const instance = instances.get(transferId);
      instances.delete(transferId);
      try {
        if (instance) release(instance);
        __FlushElementTree(__page, {});
      } finally {
        send('__DestroyTransfer', { transferId });
      }
    }
    function drainCreates(): void {
      const queuedIds = [...pending.keys()];
      queuedIds.forEach(transferId => {
        const init = pending.get(transferId);
        if (!init) return;
        pending.delete(transferId);
        try {
          create(init);
        } catch (error) {
          lynx.reportError(error as Error);
        }
      });
    }

    // Engine listeners replace the native global-entrypoint fallback. Delegate
    // to the existing renderer, rather than suppressing the ordinary page root.
    listen<[Record<string, unknown>?]>(lynx.getEngine(), '__RenderPage', false, ([data]) => {
      (globalThis as unknown as LynxCallByNative).renderPage(data);
      drainCreates();
    });
    listen<[Record<string, unknown> | undefined, UpdatePageOption | undefined]>(
      lynx.getEngine(),
      '__UpdatePage',
      false,
      ([data, options]) => {
        reloadingPage = options?.reloadTemplate === true;
        let cleanupError: { value: unknown } | undefined;
        try {
          if (reloadingPage) {
            const ids = new Map([...new Set([...instances.keys(), ...pending.keys()])].map(id => [id, id]));
            try {
              releaseAll(ids, transferId => destroy({ transferId }));
            } catch (error) {
              cleanupError = { value: error };
            }
          }
          (globalThis as unknown as LynxCallByNative).updatePage(data, options);
        } finally {
          reloadingPage = false;
          drainCreates();
          if (cleanupError) lynx.reportError(cleanupError.value as Error);
        }
      },
    );
    listen(lynx.getNative(), '__CreateTransfer', false, create);
    listen<UpdateTransfer>(lynx.getNative(), '__UpdateTransfer', false, data => update(data, false));
    listen<UpdateTransfer>(lynx.getNative(), '__ReloadTransfer', false, data => update(data, true));
    listen(lynx.getNative(), '__DestroyTransfer', false, destroy);
    listen<UpdateMainThread>(channel, '__TransferUpdateMainThread', true, packet => {
      const instance = instances.get(packet.transferId);
      if (!instance || packet.reloadVersion !== instance.version) return;
      if (
        (packet.kind !== 'hydrate' && packet.kind !== 'update')
        || packet.patchOptions.reloadVersion !== packet.reloadVersion
        || (packet.kind === 'hydrate') !== !!packet.patchOptions.isHydration
      ) {
        throw new Error('Inconsistent Transfer patch lifetime or kind.');
      }
      updateSnapshotRoot(
        { data: JSON.stringify(packet.patchList), patchOptions: packet.patchOptions },
        instance.version,
        instance.scope,
      );
    });
    releaseInstances = () => {
      pending.clear();
      releaseAll(instances, release);
    };
  } else {
    replaceCommitHook();
    const instances = new Map<string, BackgroundInstance>();
    const frames = new Map<string, { frame: SerializedSnapshotInstance; version: number }>();

    function accept(transferId: string): void {
      const instance = instances.get(transferId);
      const pending = frames.get(transferId);
      if (!instance || !pending || pending.version > instance.root.ownerDocument.reloadVersion) return;
      frames.delete(transferId);
      hydrateBackgroundSnapshotRoot(instance.root, pending.frame, pending.version);
    }
    listen<CreateTransfer>(channel, '__CreateTransfer', true, init => {
      if (retired.has(init.transferId) || instances.has(init.transferId)) return;
      const Component = component(init);
      const root = createBackgroundSnapshotRoot((patchList, patchOptions) =>
        send(
          '__TransferUpdateMainThread',
          {
            transferId: init.transferId,
            reloadVersion: patchOptions.reloadVersion,
            kind: patchOptions.isHydration ? 'hydrate' : 'update',
            patchList,
            patchOptions,
          } satisfies UpdateMainThread,
        ), 'ordered');
      instances.set(init.transferId, { Component, root });
      try {
        render(createElement(Component, init.initialProps), root as unknown as ContainerNode);
        accept(init.transferId);
      } catch (error) {
        destroyBackgroundSnapshotRoot(root);
        throw error;
      }
    });
    listen<SyncFirstScreen>(channel, '__TransferSyncFirstScreen', true, data => {
      if (retired.has(data.transferId)) return;
      const frame = JSON.parse(data.snapshot) as SerializedSnapshotInstance;
      const version = frame.extraProps?.[RELOAD_VERSION];
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
        throw new Error('Transfer first screen is missing a valid root lifetime.');
      }
      const pending = frames.get(data.transferId);
      if (!pending || version >= pending.version) frames.set(data.transferId, { frame, version });
      accept(data.transferId);
    });
    listen<UpdateTransfer>(channel, '__UpdateTransfer', true, data => {
      const instance = instances.get(data.transferId);
      if (instance && !instance.root.ownerDocument.disposed) {
        render(createElement(instance.Component, data.props), instance.root as unknown as ContainerNode);
      }
    });
    listen<UpdateTransfer>(channel, '__ReloadTransfer', true, data => {
      const instance = instances.get(data.transferId);
      if (!instance) return;
      const previous = instance.root;
      const document = previous.ownerDocument;
      const replacement = createBackgroundSnapshotRoot(document.onCommit!, document.commitMode);
      replacement.ownerDocument.reloadVersion = document.reloadVersion + 1;
      // Native has already consumed this lifetime, even if cleanup or rendering fails.
      instance.root = replacement;
      try {
        destroyBackgroundSnapshotRoot(previous);
        render(createElement(instance.Component, data.props), replacement as unknown as ContainerNode);
      } catch (error) {
        destroyBackgroundSnapshotRoot(replacement);
        throw error;
      }
      accept(data.transferId);
    });
    listen<TransferInstance>(channel, '__DestroyTransfer', true, ({ transferId }) => {
      retired.add(transferId);
      frames.delete(transferId);
      const instance = instances.get(transferId);
      instances.delete(transferId);
      if (instance) destroyBackgroundSnapshotRoot(instance.root);
    });
    releaseInstances = () => {
      frames.clear();
      releaseAll(instances, instance => destroyBackgroundSnapshotRoot(instance.root));
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    try {
      releaseInstances();
    } finally {
      removers.splice(0).forEach(remove => remove());
      onDispose?.();
    }
  }
  listen(lynx.getNative(), '__DestroyLifetime', false, dispose);
  removers.push(registerDestroyTask(dispose));
  return dispose;
}

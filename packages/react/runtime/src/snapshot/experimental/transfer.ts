// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import '../../runtime-marker.js';
import '../../lynx.js';

import { createElement, options, render } from 'preact';
import type { ComponentType, ContainerNode, VNode } from 'preact';

import { addReloadScopedEventListener } from '../../core/reload-scoped-event.js';
import { getReloadVersion } from '../../core/reload-version.js';
import { prepareMainThreadFunctionCtx } from '../../core/thread-function-call/main-thread.js';
import type { PendingMainThreadCall } from '../../core/thread-function-call/main-thread.js';
import { __root, setRootRenderGuard } from '../../root.js';
import {
  CHILDREN,
  COMMIT,
  COMPONENT,
  DIFFED,
  HOOKS,
  PARENT,
  PENDING_EFFECTS,
  RENDER_COMPONENT,
  VALUE,
} from '../../shared/render-constants.js';
import { WorkletEvents } from '../../worklet-runtime/bindings/events.js';
import type { RunWorkletCtxRetData } from '../../worklet-runtime/bindings/events.js';
import { delayedEvents, delayedPublishEvent } from '../lifecycle/event/delayEvents.js';
import { isRendering } from '../lifecycle/isRendering.js';
import { genCommitTaskId, replaceCommitHook } from '../lifecycle/patch/commit.js';
import type { PatchList, PatchOptions } from '../lifecycle/patch/commit.js';
import { updateMainThread } from '../lifecycle/patch/updateMainThread.js';
import { RefProxy } from '../lifecycle/ref/delay.js';
import { __pendingListUpdates } from '../list/pendingListUpdates.js';
import { enablePublishEvent, publishEvent } from '../lynx/tt.js';
import { hydrate as hydrateMainThread } from '../renderToOpcodes/hydrate.js';
import { render as renderFirstFrame } from '../renderToOpcodes/index.js';
import {
  BackgroundSnapshotInstance,
  backgroundSnapshotInstanceManager,
  hydrate,
} from '../snapshot/backgroundSnapshot.js';
import { __page, __pageId, setupPage } from '../snapshot/definition.js';
import { setSnapshotRefProxy } from '../snapshot/ref.js';
import { SnapshotInstance } from '../snapshot/snapshot.js';
import { hydrationMap } from '../snapshot/snapshotInstanceHydrationMap.js';
import { snapshotInstanceManager } from '../snapshot/snapshotInstanceManager.js';
import type { SerializedSnapshotInstance } from '../snapshot/types.js';
import { setMainThreadWorkletScheduler } from '../worklet/call/runOnMainThread.js';

type TransferProps = Record<string, unknown>;
interface Scope {
  transferId: string;
}
type CreateTransferEvent = Scope & { componentName: string; initialProps: TransferProps };
type TransferPropsEvent = Scope & { props: TransferProps };
type TransferFirstFrame = Scope & { snapshot: string };
type TransferCommit = Scope & {
  version: number;
  seq: number;
  kind: 'hydrate' | 'update';
  patchList: PatchList;
  patchOptions: PatchOptions;
};
type TransferCommitResult = Scope & { version: number; seq: number; status: 'applied' | 'disposed' | 'failed' };
type ComponentProvider = (scope: Scope) => ComponentType<TransferProps>;

interface Pending {
  packet: TransferCommit;
  finish: () => void;
}
interface Instance {
  init: CreateTransferEvent;
  Component: ComponentType<TransferProps>;
  props: TransferProps;
  phase: 'waiting' | 'hydrating' | 'live' | 'disposed';
  /** Counts reloads; each one re-syncs the first frame and restarts `seq`. */
  version: number;
  seq: number;
  main?: SnapshotInstance;
  element?: FiberElement;
  detached?: boolean;
  background?: BackgroundSnapshotInstance;
  firstFrameWorklets?: PendingMainThreadCall[] | undefined;
  firstFrameIds?: Set<number> | undefined;
  refTasks?: Map<number, (() => void)[]> | undefined;
  queue: Pending[];
  inFlight: Map<number, Pending>;
}
interface EventTarget {
  addEventListener(type: string, listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data: unknown }) => void): void;
}

function forgetIds(node: SnapshotInstance): void {
  snapshotInstanceManager.values.delete(node.__id);
  node.childNodes.forEach(child => forgetIds(child));
}

function warnRootRenderOnTransferPage(): void {
  if (__DEV__) {
    console.warn(
      '[ReactLynx] `root.render` is ignored on transfer pages. '
        + 'Render components through `TransferRegistry.registerComponent` instead of mixing both.',
    );
  }
}

function eventSnapshotId(handlerName: string): number {
  return Number(handlerName.split(':', 1)[0]);
}

function frameSnapshotIds(root: SerializedSnapshotInstance): Set<number> {
  const ids = new Set<number>();
  function collect(node: SerializedSnapshotInstance): void {
    ids.add(node.id);
    node.children?.forEach(child => collect(child));
  }
  collect(root);
  return ids;
}

function discardFrameEvents(frame: TransferFirstFrame): void {
  if (!delayedEvents?.length) return;
  const ids = frameSnapshotIds(JSON.parse(frame.snapshot) as SerializedSnapshotInstance);
  let kept = 0;
  for (const event of delayedEvents) {
    if (!ids.has(eventSnapshotId(event[0]))) delayedEvents[kept++] = event;
  }
  delayedEvents.length = kept;
}

const providers = new Map<string, ComponentProvider>();
let initialized = false;

function initialize(): void {
  const mts = typeof __MAIN_THREAD__ !== 'undefined' && __MAIN_THREAD__;
  const instances = new Map<string, Instance>();
  const frames = new Map<string, TransferFirstFrame>();
  const disposed = new Set<string>();
  const owners = new WeakMap<object, Instance>();
  const backgroundOwners = new WeakMap<BackgroundSnapshotInstance, Instance>();
  const workletReturns = new Map<number, { instance: Instance; resolve: (value: unknown) => void }>();
  let nextWorkletReturnId = 0;
  const removers: (() => void)[] = [];
  const patchedDelays = new WeakSet<object>();
  const pendingCreates: CreateTransferEvent[] = [];
  let pageReady = !mts;
  let active: Instance | undefined;
  let activeVersion: number | undefined;

  function snapshotOwner(node: BackgroundSnapshotInstance | undefined): Instance | undefined {
    if (!node) return undefined;
    while (node.parentNode) node = node.parentNode;
    return backgroundOwners.get(node);
  }

  function publishTransferEvent(handlerName: string, data: EventDataType): void {
    const id = eventSnapshotId(handlerName);
    const node = backgroundSnapshotInstanceManager.values.get(id);
    if (snapshotOwner(node)) {
      publishEvent(handlerName, data);
    } else if (!node && id < 0) {
      for (const instance of instances.values()) {
        if (instance.firstFrameIds?.has(id)) return;
      }
      delayedPublishEvent(handlerName, data);
    }
  }

  function send(type: string, data: unknown) {
    const target = mts ? lynx.getJSContext() : lynx.getCoreContext();
    target.dispatchEvent({ type, data: JSON.stringify(data) });
  }
  function listen<T>(target: EventTarget, type: string, listener: (data: T) => void) {
    const callback = (event: { data: unknown }) => {
      try {
        listener((typeof event.data === 'string' ? JSON.parse(event.data) : event.data) as T);
      } catch (error) {
        lynx.reportError(error as Error);
      }
    };
    target.addEventListener(type, callback);
    removers.push(() => target.removeEventListener(type, callback));
  }
  function withInstance<T>(instance: Instance | undefined, fn: () => T, version = instance?.version): T {
    const previous = active;
    const previousVersion = activeVersion;
    active = instance;
    activeVersion = version;
    try {
      return fn();
    } finally {
      active = previous;
      activeVersion = previousVersion;
    }
  }
  function findOwner(vnode: VNode): Instance | undefined {
    if (active) return active;
    for (let node: VNode | undefined = vnode; node; node = (node as unknown as Record<string, VNode>)[PARENT]) {
      const owner = owners.get(node);
      if (owner) return owner;
    }
    return undefined;
  }

  function renderBackground(instance: Instance) {
    const container = instance.background as unknown as ContainerNode;
    withInstance(instance, () => render(createElement(instance.Component, instance.props), container));
    // Each `render` call creates a new root vnode.
    const vnode = (container as unknown as Record<string, object | undefined>)[CHILDREN];
    if (vnode) owners.set(vnode, instance);
  }
  /** Renders the first frame; later frames take over the elements of the previous one, like a template reload. */
  function renderMain(instance: Instance) {
    const previous = instance.main;
    const root = new SnapshotInstance('root');
    if (!previous) {
      root.__elements = [instance.element!];
      root.__element_root = instance.element;
      instance.main = root;
    }
    try {
      withInstance(instance, () => {
        renderFirstFrame(createElement(instance.Component, instance.props), undefined, root);
      });
    } catch (error) {
      if (previous) forgetIds(root);
      dispose(instance.init);
      throw error;
    }
    if (previous) {
      hydrateMainThread(previous, root, { skipUnRef: true });
      forgetIds(previous);
      instance.main = root;
    }
    __pendingListUpdates.flush();
    __FlushElementTree(__page, {});
    send('__TransferFirstFrame', { transferId: instance.init.transferId, snapshot: JSON.stringify(root) });
  }
  /** Releases the commits of an instance that will never be applied. */
  function release(instance: Instance) {
    instance.firstFrameIds = undefined;
    instance.refTasks = undefined;
    instance.firstFrameWorklets = undefined;
    for (const [id, call] of workletReturns) {
      if (call.instance === instance) workletReturns.delete(id);
    }
    instance.inFlight.forEach(item => item.finish());
    instance.inFlight.clear();
    instance.queue.forEach(item => item.finish());
    instance.queue.length = 0;
  }
  function pump(instance: Instance) {
    while (instance.phase !== 'disposed' && instance.queue.length) {
      const item = instance.queue[0]!;
      // Keep hydration and queued ref queries ahead of patches that may remove their target.
      if (item.packet.kind !== 'hydrate' && instance.phase !== 'live') return;
      if (instance.refTasks?.has(item.packet.seq - 1)) return;
      instance.queue.shift();
      instance.inFlight.set(item.packet.seq, item);
      send('__TransferCommit', item.packet);
    }
  }
  function enqueue(
    instance: Instance,
    kind: TransferCommit['kind'],
    patchList: PatchList,
    patchOptions: PatchOptions,
    finish: () => void,
  ) {
    const packet = {
      transferId: instance.init.transferId,
      version: instance.version,
      seq: ++instance.seq,
      kind,
      patchList,
      patchOptions,
    };
    instance.queue.push({ packet, finish });
    pump(instance);
  }
  function acceptFrame(frame: TransferFirstFrame) {
    if (disposed.has(frame.transferId)) {
      discardFrameEvents(frame);
      return;
    }
    const instance = instances.get(frame.transferId);
    if (!instance) {
      frames.set(frame.transferId, frame);
      return;
    }
    if (instance.phase !== 'waiting') return;
    instance.phase = 'hydrating';
    const serialized = JSON.parse(frame.snapshot) as SerializedSnapshotInstance;
    const frameIds = instance.firstFrameIds = frameSnapshotIds(serialized);
    const snapshotPatch = withInstance(instance, () => hydrate(serialized, instance.background!));
    const patchList: PatchList = { patchList: [{ id: genCommitTaskId(), snapshotPatch }] };
    if (instance.firstFrameWorklets?.length) {
      patchList.delayedRunOnMainThreadData = instance.firstFrameWorklets.map(({ worklet, params, resolve }) => {
        const callWorklet = { ...worklet };
        prepareMainThreadFunctionCtx(callWorklet);
        const resolveId = --nextWorkletReturnId;
        workletReturns.set(resolveId, { instance, resolve });
        return { worklet: callWorklet, params, resolveId };
      });
    }
    instance.firstFrameWorklets = undefined;
    enqueue(
      instance,
      'hydrate',
      patchList,
      { reloadVersion: getReloadVersion(), isHydration: true },
      () => {
        if (instance.phase === 'hydrating') instance.phase = 'live';
      },
    );
    if (delayedEvents?.length) {
      const claimed = delayedEvents.splice(0).filter(event => {
        const id = eventSnapshotId(event[0]);
        const node = backgroundSnapshotInstanceManager.values.get(id);
        if (snapshotOwner(node) === instance) return true;
        if (!frameIds.has(id)) delayedPublishEvent(...event);
        return false;
      });
      for (const event of claimed) {
        try {
          publishEvent(...event);
        } catch (error) {
          lynx.reportError(error as Error);
        }
      }
    }
  }

  function create(init: CreateTransferEvent) {
    if (disposed.has(init.transferId) || instances.has(init.transferId)) return;
    if (!pageReady) {
      pendingCreates.push(init);
      return;
    }
    const provider = providers.get(init.componentName);
    if (!provider) throw new Error(`Unknown transfer component: ${init.componentName}`);
    const instance: Instance = {
      init,
      Component: provider({ transferId: init.transferId }),
      props: init.initialProps,
      phase: 'waiting',
      version: 0,
      seq: 0,
      queue: [],
      inFlight: new Map(),
    };
    instances.set(init.transferId, instance);
    if (mts) {
      const element = instance.element = __CreateElement('transfer-view', __pageId);
      __SetAttribute(element, 'transfer-id', init.transferId);
      __SetAttribute(element, 'cacheable', true);
      __AppendElement(__page, element);
      send('__CreateTransfer', init);
      renderMain(instance);
    } else {
      instance.background = new BackgroundSnapshotInstance('root');
      backgroundOwners.set(instance.background, instance);
      instance.firstFrameWorklets = [];
      renderBackground(instance);
      const frame = frames.get(init.transferId);
      if (frame) {
        frames.delete(init.transferId);
        acceptFrame(frame);
      }
    }
  }
  /** Replaces the props of an instance; returns the instance to re-render, if it has been created. */
  function replaceProps(update: TransferPropsEvent): Instance | undefined {
    const pending = pendingCreates.find(init => init.transferId === update.transferId);
    if (pending) {
      pending.initialProps = update.props;
      return undefined;
    }
    const instance = instances.get(update.transferId);
    if (instance) instance.props = update.props;
    return instance;
  }
  /** Re-renders the background with the new props and keeps component state, like `updateGlobalProps`. */
  function updateProps(update: TransferPropsEvent) {
    const instance = replaceProps(update);
    if (!instance) return;
    // The main thread keeps its elements; background commits bring them up to date.
    if (mts) {
      send('__UpdateTransfer', update);
      return;
    }
    renderBackground(instance);
  }
  /** Re-renders both threads with the new props and re-syncs the first frame, like a template reload. */
  function reloadProps(update: TransferPropsEvent) {
    const instance = replaceProps(update);
    if (!instance) return;
    instance.version++;
    instance.seq = 0;
    if (mts) {
      send('__ReloadTransfer', update);
      renderMain(instance);
      return;
    }
    // Remount like a template reload: state resets and commits wait for the new first frame.
    instance.phase = 'waiting';
    release(instance);
    withInstance(instance, () => render(null, instance.background as unknown as ContainerNode));
    instance.firstFrameWorklets = [];
    renderBackground(instance);
  }
  function dispose(scope: Scope, notify = true) {
    if (disposed.has(scope.transferId)) return;
    disposed.add(scope.transferId);
    const frame = frames.get(scope.transferId);
    if (frame) discardFrameEvents(frame);
    frames.delete(scope.transferId);
    const instance = instances.get(scope.transferId);
    if (instance) {
      instance.phase = 'disposed';
      release(instance);
      if (instance.main) {
        forgetIds(instance.main);
        instance.main.removeChildren();
        if (!instance.detached) {
          __RemoveElement(__page, instance.element!);
          __FlushElementTree(__page, {});
        }
      } else if (instance.background) {
        withInstance(instance, () => render(null, instance.background as unknown as ContainerNode));
        instance.background.tearDown();
      }
      instances.delete(scope.transferId);
    }
    if (notify) send(mts ? '__DestroyTransfer' : '__TransferDisposed', { transferId: scope.transferId });
  }

  // Business code may call `root.render` before registering; the page root never renders on transfer pages.
  if (__root.__jsx !== undefined) {
    warnRootRenderOnTransferPage();
    __root.__jsx = undefined;
    if (!mts) render(null, __root as unknown as ContainerNode);
  }
  const previousRootRenderGuard = setRootRenderGuard(() => {
    warnRootRenderOnTransferPage();
    return true;
  });
  removers.push(() => {
    setRootRenderGuard(previousRootRenderGuard);
  });

  /**
   * The worklet runtime flushes its pre-hydration `runOnBackground` queue once per page, dropping calls whose
   * first-screen handles are not bound yet. Each transfer instance hydrates separately, so a hydration only runs
   * the calls already bound to the background and keeps the rest in place for the instances still waiting.
   */
  function keepDelayedBackgroundCalls() {
    const delay = globalThis.lynxWorkletImpl?._runOnBackgroundDelayImpl;
    if (!delay || patchedDelays.has(delay)) return;
    patchedDelays.add(delay);
    /* eslint-disable-next-line @typescript-eslint/unbound-method */
    const run = delay.runDelayedBackgroundFunctions;
    delay.runDelayedBackgroundFunctions = () => {
      const queue = delay.delayedBackgroundFunctionArray;
      if (queue.every(details => !details || details.jsFnHandle)) {
        run();
        // Later instances still queue their first-screen calls.
        delay.hasHydrated = false;
        return;
      }
      // Pending handles keep indices into the queue, so bound calls are cleared in place.
      queue.forEach((details, index) => {
        if (!details?.jsFnHandle) return;
        queue[index] = undefined;
        details.task(details.jsFnHandle._jsFnId!, details.jsFnHandle._execId!);
      });
    };
    removers.push(() => {
      delay.runDelayedBackgroundFunctions = run;
      patchedDelays.delete(delay);
    });
  }

  if (mts) {
    listen<[Record<string, unknown>?]>(lynx.getEngine(), '__RenderPage', ([initData]) => {
      lynx.__initData = initData ?? {};
      setupPage(__CreatePage('0', 0));
      (__root as SnapshotInstance).ensureElements();
      __FlushElementTree(__page, {});
      pageReady = true;
      pendingCreates.splice(0).forEach(init => {
        try {
          create(init);
        } catch (error) {
          lynx.reportError(error as Error);
        }
      });
    });
    const native = lynx.getNative();
    listen(native, '__CreateTransfer', create);
    listen(native, '__UpdateTransfer', updateProps);
    listen(native, '__ReloadTransfer', reloadProps);
    listen<Scope>(native, '__DetachTransfer', ({ transferId }) => {
      const instance = instances.get(transferId);
      if (!instance?.element || instance.detached) return;
      instance.detached = true;
      __RemoveElement(__page, instance.element);
      __FlushElementTree(__page, {});
    });
    listen<Scope>(native, '__AttachTransfer', ({ transferId }) => {
      const instance = instances.get(transferId);
      if (!instance?.element || !instance.detached) return;
      instance.detached = false;
      __AppendElement(__page, instance.element);
      __FlushElementTree(__page, {});
    });
    listen<Scope>(native, '__DestroyTransfer', scope => dispose(scope));
    listen<TransferCommit>(lynx.getJSContext(), '__TransferCommit', packet => {
      const instance = instances.get(packet.transferId);
      // Commits rendered before a props update belong to a replaced first frame.
      if (instance && packet.version !== instance.version) return;
      let status: TransferCommitResult['status'] = 'disposed';
      if (instance && instance.phase !== 'disposed') {
        try {
          if (packet.seq !== instance.seq + 1) throw new Error('Transfer commit sequence mismatch');
          if (packet.patchOptions.isHydration) keepDelayedBackgroundCalls();
          updateMainThread({ data: JSON.stringify(packet.patchList), patchOptions: packet.patchOptions });
          instance.seq = packet.seq;
          status = 'applied';
        } catch (error) {
          status = 'failed';
          lynx.reportError(error as Error);
        }
      }
      const { transferId, version, seq } = packet;
      send('__TransferCommitResult', { transferId, version, seq, status });
    });
    listen<Scope>(lynx.getJSContext(), '__TransferDisposed', scope => dispose(scope, false));
  } else {
    // Background commits belong to transfer instances and travel through scoped events.
    replaceCommitHook((vnode, patchList, patchOptions, finish) => {
      const instance = findOwner(vnode);
      if (!instance) {
        finish();
        lynx.reportError(new Error('Commit rendered outside a transfer instance'));
        return;
      }
      if (instance.phase === 'waiting' || instance.phase === 'disposed') {
        finish();
        return;
      }
      enqueue(instance, 'update', patchList, { ...patchOptions, reloadVersion: getReloadVersion() }, finish);
    });
    let rendering: Instance | undefined;
    /* eslint-disable @typescript-eslint/unbound-method */
    const renderComponent = options[RENDER_COMPONENT];
    const commit = options[COMMIT];
    const diffed = options[DIFFED];
    /* eslint-enable @typescript-eslint/unbound-method */
    options[RENDER_COMPONENT] = (vnode, component) => {
      rendering = findOwner(vnode);
      renderComponent?.(vnode, component);
    };
    options[DIFFED] = vnode => {
      const effects = vnode[COMPONENT]?.[HOOKS]?.[PENDING_EFFECTS] as
        | { [VALUE]: () => void | (() => void) }[]
        | undefined;
      if (effects?.length) {
        const instance = findOwner(vnode);
        if (instance?.phase === 'waiting') {
          const version = instance.version;
          for (const effect of effects) {
            const callback = effect[VALUE];
            effect[VALUE] = () => {
              const cleanup = withInstance(instance, () => callback.call(effect), version);
              return typeof cleanup === 'function' ? () => withInstance(instance, cleanup, version) : cleanup;
            };
          }
        }
      }
      diffed?.(vnode);
    };
    options[COMMIT] = (vnode, queue) => {
      rendering = undefined;
      withInstance(findOwner(vnode), () => commit?.(vnode, queue));
    };
    function scheduleTransferWorklet(call: PendingMainThreadCall): boolean {
      if (active && active.version !== activeVersion) return true;
      const instance = active ?? (isRendering.value ? rendering : undefined);
      if (!instance || (instance.phase !== 'waiting' && instance.phase !== 'disposed')) {
        return false;
      }
      instance.firstFrameWorklets?.push(call);
      return true;
    }
    const previousWorkletScheduler = setMainThreadWorkletScheduler(scheduleTransferWorklet);
    removers.push(() => {
      setMainThreadWorkletScheduler(previousWorkletScheduler);
      Object.assign(options, {
        [RENDER_COMPONENT]: renderComponent,
        [COMMIT]: commit,
        [DIFFED]: diffed,
      });
    });
    // First-frame events use main-thread IDs that are only bound by background hydration.
    const app = lynx.getApp();
    app.publishEvent = publishTransferEvent;
    app.publicComponentEvent = (_componentId, handlerName, data) => publishTransferEvent(handlerName, data);
    removers.push(enablePublishEvent);
    function scheduleRefTask(id: number, task: () => void): void {
      const node = backgroundSnapshotInstanceManager.values.get(hydrationMap.get(id) ?? id);
      const instance = snapshotOwner(node);
      if (!instance || instance.phase === 'disposed') return;
      if (instance.phase === 'live' && !instance.inFlight.size && !instance.queue.length) {
        task();
        return;
      }
      const seq = Math.max(1, instance.seq);
      const pending = instance.refTasks ??= new Map<number, (() => void)[]>();
      const tasks = pending.get(seq) ?? [];
      tasks.push(task);
      pending.set(seq, tasks);
    }
    class TransferRefProxy extends RefProxy {
      constructor(private readonly attr: [number, number], snapshotType?: string) {
        super(attr, snapshotType);
      }

      protected override createProxyTarget(): RefProxy {
        return new TransferRefProxy(this.attr);
      }

      protected override runOrDelay(task: () => void): void {
        scheduleRefTask(this.attr[0], task);
      }
    }
    setSnapshotRefProxy(TransferRefProxy);
    removers.push(() => setSnapshotRefProxy());
    const core = lynx.getCoreContext();
    removers.push(addReloadScopedEventListener<RunWorkletCtxRetData>(core, WorkletEvents.FunctionCallRet, data => {
      const call = workletReturns.get(data.resolveId);
      if (!call) return;
      workletReturns.delete(data.resolveId);
      call.resolve(data.returnValue);
    }));
    listen(core, '__CreateTransfer', create);
    listen(core, '__TransferFirstFrame', acceptFrame);
    listen(core, '__UpdateTransfer', updateProps);
    listen(core, '__ReloadTransfer', reloadProps);
    listen<Scope>(core, '__DestroyTransfer', scope => dispose(scope, false));
    listen<TransferCommitResult>(core, '__TransferCommitResult', result => {
      const instance = instances.get(result.transferId);
      const item = instance?.inFlight.get(result.seq);
      if (!instance || !item || item.packet.version !== result.version) return;
      instance.inFlight.delete(result.seq);
      item.finish();
      if (result.status !== 'applied') {
        dispose(instance.init);
        return;
      }
      const tasks = instance.refTasks?.get(result.seq);
      instance.refTasks?.delete(result.seq);
      if (tasks) {
        for (const task of tasks) {
          if (instance.phase !== 'live' || instance.version !== result.version) break;
          try {
            task();
          } catch (error) {
            lynx.reportError(error as Error);
          }
        }
      }
      pump(instance);
    });
  }

  listen(lynx.getNative(), '__DestroyLifetime', () => {
    instances.forEach(instance => dispose(instance.init, false));
    removers.splice(0).forEach(remove => remove());
    if (!mts) {
      if (delayedEvents) delayedEvents.length = 0;
      replaceCommitHook();
    }
  });
}

/**
 * Registers components that native hosts render as independent transfer instances.
 * Registering the first component turns the page into a transfer page, where `root.render` is ignored.
 *
 * Scoped to Snapshot main-page entries; standalone lazy bundles, external ReactLynx presets,
 * and ElementTemplate are outside the experimental contract.
 * @experimental
 */
export const TransferRegistry = {
  registerComponent(componentName: string, provider: ComponentProvider): void {
    providers.set(componentName, provider);
    if (!initialized) {
      initialized = true;
      initialize();
    }
  },
};

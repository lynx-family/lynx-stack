// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { Component, options, render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  root as pageRoot,
  createRef,
  useEffect,
  useImperativeHandle,
  useMainThreadRef,
  useState,
} from '../../../src/index';
import {
  disposeWorkletRoot,
  onHydrationFinished,
  withWorkletRoot,
  WorkletRootScope,
} from '../../../src/worklet-runtime/bindings';
import { clearConfigCacheForTesting } from '../../../src/snapshot/worklet/functionality';
import { resetFunctionCallReturnListener } from '../../../src/core/thread-function-call/return-value';
import {
  resetBackgroundFunctionRuntime,
  runBackgroundFunction,
  runOnBackground,
} from '../../../src/core/background-function/run-on-background';
import { runOnMainThread } from '../../../src/snapshot/worklet/call/runOnMainThread';
import { getExecutingSnapshotDocument } from '../../../src/snapshot/lifecycle/rootScope';
import { replaceCommitHook, removeCommitHookForTesting } from '../../../src/snapshot/lifecycle/patch/commit';
import { destroyBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { initWorklet } from '../../../src/worklet-runtime/workletRuntime';
import { initEventListeners } from '../../../src/worklet-runtime/listeners';
import { injectUpdateMainThread, updateSnapshotRoot } from '../../../src/snapshot/lifecycle/patch/updateMainThread';
import { render as renderFirstScreen } from '../../../src/snapshot/renderToOpcodes';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { WorkletEvents } from '../../../src/worklet-runtime/bindings/events';
import { LifecycleConstant } from '../../../src/snapshot/lifecycle/constant';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

beforeEach(() => {
  globalEnvManager.resetEnv();
  globalThis.SystemInfo.lynxSdkVersion = '2.16';
  clearConfigCacheForTesting();
  initWorklet();
  initEventListeners();
  injectUpdateMainThread();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
});
afterEach(() => {
  globalEnvManager.switchToBackground();
  resetBackgroundFunctionRuntime();
  resetFunctionCallReturnListener();
  removeCommitHookForTesting();
  vi.restoreAllMocks();
  globalEnvManager.resetEnv();
});

function mount(ui) {
  const commits = [];
  const root = createBackgroundSnapshotRoot({
    dispatchPatch: ({ patchList: patch, patchOptions: options }, finish) => commits.push({ patch, options, finish }),
  });
  render(ui, root);
  return { root, commits };
}
function apply(commit, scope) {
  globalEnvManager.switchToMainThread();
  updateSnapshotRoot(
    { data: JSON.stringify(commit.patch), patchOptions: commit.options },
    commit.options.reloadVersion,
    scope,
  );
  globalEnvManager.switchToBackground();
  commit.finish();
}

it.each(['constructor', 'derived-state', 'will-mount'])(
  'preserves errors thrown before ownership in %s',
  async stage => {
    const error = new Error(stage);
    const caught = vi.fn();
    class Boundary extends Component {
      state = { failed: false };
      componentDidCatch(value) {
        caught(value);
        this.setState({ failed: true });
      }
      render() {
        return this.state.failed ? null : this.props.children;
      }
    }
    class Broken extends Component {
      constructor(props) {
        super(props);
        if (stage === 'constructor') throw error;
      }
      componentWillMount() {
        if (stage === 'will-mount') throw error;
      }
      render() {
        return null;
      }
    }
    if (stage === 'derived-state') {
      Broken.getDerivedStateFromProps = () => {
        throw error;
      };
    }
    const a = mount(
      <Boundary>
        <Broken />
      </Boundary>,
    );
    await waitSchedule();
    expect(caught).toHaveBeenCalledExactlyOnceWith(error);
    destroyBackgroundSnapshotRoot(a.root);
  },
);

it('restores the outer worklet owner after a nested render throws', () => {
  const b = createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() });
  const error = new Error('nested render');
  let call;
  function Inner() {
    expect(getExecutingSnapshotDocument()).toBe(b.ownerDocument);
    throw error;
  }
  function Outer() {
    expect(() => render(<Inner />, b)).toThrow(error);
    call = runOnMainThread({ _wkltId: 'outer' });
    return null;
  }
  const a = mount(<Outer />);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
  void call();
  expect(a.root.ownerDocument.mainThreadCalls).toHaveLength(1);
  expect(b.ownerDocument.mainThreadCalls).toEqual([]);
  destroyBackgroundSnapshotRoot(a.root);
  destroyBackgroundSnapshotRoot(b);
});

it('owns imperative-handle factories and retires worklets retained from them', () => {
  const ref = createRef();
  const observed = [];
  function App() {
    useImperativeHandle(ref, () => {
      observed.push(getExecutingSnapshotDocument());
      return { call: runOnMainThread({ _wkltId: 'imperative' }) };
    }, []);
    return null;
  }
  const a = mount(<App />);
  const call = ref.current.call;
  expect(observed).toEqual([a.root.ownerDocument]);
  void call();
  expect(a.root.ownerDocument.mainThreadCalls).toHaveLength(1);
  destroyBackgroundSnapshotRoot(a.root);
  void call();
  expect(ref.current).toBeNull();
  expect(a.root.ownerDocument.mainThreadCalls).toEqual([]);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
});

it('owns error-boundary worklets and drops retained calls when only that root retires', async () => {
  const error = new Error('child failed');
  const caught = vi.fn();
  const observed = [];
  const calls = {};
  const worklet = { _wkltId: 'error-boundary-call' };
  registerWorklet('main-thread', 'error-boundary-call', value => value);
  class Boundary extends Component {
    state = { failed: false };
    componentDidCatch(value) {
      caught(value);
      observed.push(getExecutingSnapshotDocument());
      calls[this.props.name] = runOnMainThread(worklet);
      this.setState({ failed: true });
    }
    render() {
      return this.state.failed ? null : this.props.children;
    }
  }
  function Broken() {
    throw error;
  }
  const a = mount(
    <Boundary name='A'>
      <Broken />
    </Boundary>,
  );
  const b = mount(
    <Boundary name='B'>
      <Broken />
    </Boundary>,
  );
  await waitSchedule();
  expect(caught.mock.calls).toEqual([[error], [error]]);
  expect(observed).toEqual([a.root.ownerDocument, b.root.ownerDocument]);
  const aDone = vi.fn();
  void calls.A('A').then(aDone);
  const bDone = calls.B('B');
  expect(a.root.ownerDocument.mainThreadCalls).toHaveLength(1);
  expect(b.root.ownerDocument.mainThreadCalls).toHaveLength(1);
  destroyBackgroundSnapshotRoot(a.root);
  void calls.A('retired').then(aDone);
  hydrateBackgroundSnapshotRoot(b.root, { id: -200, type: 'root' });
  apply(b.commits.shift());
  await expect(bDone).resolves.toBe('B');
  expect(aDone).not.toHaveBeenCalled();
  expect(a.root.ownerDocument.mainThreadCalls).toEqual([]);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
  destroyBackgroundSnapshotRoot(b.root);
});

it('captures render ownership for later calls and hydrates only B queued work', async () => {
  const calls = {};
  const worklet = { _wkltId: 'root-call' };
  globalEnvManager.switchToMainThread();
  registerWorklet('main-thread', 'root-call', value => value);
  globalEnvManager.switchToBackground();
  function App({ name }) {
    calls[name] = runOnMainThread(worklet);
    return null;
  }
  const a = mount(<App name='A' />);
  const b = mount(<App name='B' />);
  const aDone = vi.fn();
  const bDone = vi.fn();
  void calls.A('A').then(aDone);
  void calls.B('B').then(bDone);
  expect(a.commits).toEqual([]);
  expect(b.commits).toEqual([]);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
  hydrateBackgroundSnapshotRoot(b.root, { id: -200, type: 'root' });
  expect(b.commits[0].patch.delayedRunOnMainThreadData).toHaveLength(1);
  apply(b.commits.shift());
  await waitSchedule();
  expect(bDone).toHaveBeenCalledExactlyOnceWith('B');
  expect(aDone).not.toHaveBeenCalled();
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  apply(a.commits.shift());
  await waitSchedule();
  expect(aDone).toHaveBeenCalledExactlyOnceWith('A');
  void calls.B('B again').then(bDone);
  expect(b.commits).toHaveLength(1);
  apply(b.commits.shift());
  await waitSchedule();
  expect(bDone).toHaveBeenLastCalledWith('B again');
});

it('keeps a pending page worklet for page hydration while an independent root commits', async () => {
  globalEnvManager.switchToMainThread();
  registerWorklet('main-thread', 'queued-call', name => name);
  pageRoot.render(null);
  renderPage({});
  const frame = __OnLifecycleEvent.mock.lastCall;
  globalEnvManager.switchToBackground();
  pageRoot.render(null);
  const pageResult = runOnMainThread({ _wkltId: 'queued-call' })('page');

  let siblingResult;
  function Sibling() {
    siblingResult = runOnMainThread({ _wkltId: 'queued-call' })('sibling');
    return null;
  }
  const sibling = mount(<Sibling />);
  hydrateBackgroundSnapshotRoot(sibling.root, { id: -200, type: 'root' });
  const commit = sibling.commits.shift();
  expect(commit.patch.delayedRunOnMainThreadData.map(call => call.params)).toEqual([['sibling']]);
  apply(commit);
  await expect(siblingResult).resolves.toBe('sibling');
  destroyBackgroundSnapshotRoot(sibling.root);

  lynx.getApp().OnLifecycleEvent(...frame);
  const [method, payload, complete] = lynx.getNativeApp().callLepusMethod.mock.lastCall;
  expect(JSON.parse(payload.data).delayedRunOnMainThreadData.map(call => call.params)).toEqual([['page']]);
  globalEnvManager.switchToMainThread();
  globalThis[method](payload);
  globalEnvManager.switchToBackground();
  complete();
  await expect(pageResult).resolves.toBe('page');
});

it('binds effect and cleanup calls and ignores a late return for a destroyed root', async () => {
  const worklet = { _wkltId: 'effect-call' };
  const complete = vi.fn();
  let call;
  function App() {
    useEffect(() => {
      call = runOnMainThread(worklet);
      void call().then(complete);
      return () => {
        void runOnMainThread(worklet)();
      };
    }, []);
    return null;
  }
  const a = mount(<App />);
  await waitSchedule();
  expect(a.root.ownerDocument.mainThreadCalls).toHaveLength(1);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  const id = a.commits[0].patch.delayedRunOnMainThreadData[0].resolveId;
  destroyBackgroundSnapshotRoot(a.root);
  globalEnvManager.switchToMainThread();
  lynx.getJSContext().dispatchEvent({
    type: WorkletEvents.FunctionCallRet,
    data: JSON.stringify({ resolveId: id, returnValue: 'stale', reloadVersion: 0 }),
  });
  globalEnvManager.switchToBackground();
  void call();
  await waitSchedule();
  expect(complete).not.toHaveBeenCalled();
  expect(a.root.ownerDocument.functionReturnIds.size).toBe(0);
  expect(a.root.ownerDocument.mainThreadCalls).toEqual([]);
});

it('scopes class lifecycle callbacks without retaining a global root between callbacks', () => {
  const observed = [];
  class App extends Component {
    componentDidMount() {
      observed.push(getExecutingSnapshotDocument());
    }
    componentWillUnmount() {
      observed.push(getExecutingSnapshotDocument());
    }
    render() {
      return null;
    }
  }
  const a = mount(<App />);
  destroyBackgroundSnapshotRoot(a.root);
  expect(observed).toEqual([a.root.ownerDocument, a.root.ownerDocument]);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
});

it('scopes repeated effect hooks and copies worklet attributes to their owner', async () => {
  const documentSeen = [];
  const worklet = { _wkltId: 'event-call', _jsFn: { cb: { _jsFnId: 1, _fn: vi.fn() } } };
  function App() {
    useEffect(() => {
      documentSeen.push(getExecutingSnapshotDocument());
    }, []);
    return <view main-thread:bindtap={worklet} />;
  }
  const a = mount(<App />);
  const vnode = a.root.__k.__k[0];
  options.diffed(vnode);
  await waitSchedule();
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  expect(a.root.ownerDocument.backgroundContextIds.size).toBeGreaterThan(0);
  expect(documentSeen).toEqual([a.root.ownerDocument]);
  expect(worklet._execId).toBeUndefined();
  destroyBackgroundSnapshotRoot(a.root);
});

it('keeps sdk 2.14 calls scoped without a background-function exec id and rejects stale main-thread patches', () => {
  globalThis.SystemInfo.lynxSdkVersion = '2.14';
  clearConfigCacheForTesting();
  function App() {
    void runOnMainThread({ _wkltId: 'old-sdk' })();
    return <view main-thread:bindtap={{ _wkltId: 'old-sdk' }} />;
  }
  const a = mount(<App />);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  expect(a.root.ownerDocument.backgroundContextIds.size).toBe(0);
  globalEnvManager.switchToMainThread();
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  updateSnapshotRoot({ data: '{}', patchOptions: { reloadVersion: 1 } }, 2);
  expect(flush).not.toHaveBeenCalled();
  globalEnvManager.switchToBackground();
  destroyBackgroundSnapshotRoot(a.root);
});

it('runs background functions in their root scope and ignores contexts after that root is destroyed', () => {
  const callback = vi.fn(() => getExecutingSnapshotDocument());
  const worklet = { _wkltId: 'background-call', _jsFn: { cb: { _jsFnId: 7, _fn: callback } } };
  function App() {
    return <view main-thread:bindtap={worklet} />;
  }
  const a = mount(<App />);
  hydrateBackgroundSnapshotRoot(a.root, { id: -100, type: 'root' });
  const [execId] = a.root.ownerDocument.backgroundContextIds;
  const obj = { _execId: execId, _jsFnId: 7, _rootScoped: true };
  runBackgroundFunction({ obj, params: [], resolveId: 1 });
  expect(callback).toHaveReturnedWith(a.root.ownerDocument);
  expect(getExecutingSnapshotDocument()).toBeUndefined();
  destroyBackgroundSnapshotRoot(a.root);
  expect(() => runBackgroundFunction({ obj, params: [], resolveId: 2 })).not.toThrow();
  expect(callback).toHaveBeenCalledTimes(1);
});

it('delivers scoped background requests and releases only their contexts on native GC', async () => {
  const callback = vi.fn(() => 'B');
  const worklet = { _wkltId: 'gc-call', _jsFn: { cb: { _jsFnId: 8, _fn: callback } } };
  function App() {
    return <view main-thread:bindtap={worklet} />;
  }
  const b = mount(<App />);
  hydrateBackgroundSnapshotRoot(b.root, { id: -200, type: 'root' });
  const [execId] = b.root.ownerDocument.backgroundContextIds;
  const obj = { _execId: execId, _jsFnId: 8, _rootScoped: true };
  b.root.ownerDocument.disposed = true;
  runBackgroundFunction({ obj, params: [], resolveId: 99 });
  expect(callback).not.toHaveBeenCalled();
  b.root.ownerDocument.disposed = false;
  globalEnvManager.switchToMainThread();
  const promise = runOnBackground(obj)();
  await expect(promise).resolves.toBe('B');
  lynx.getJSContext().dispatchEvent({ type: WorkletEvents.releaseBackgroundWorkletCtx, data: [execId] });
  globalEnvManager.switchToBackground();
  expect(b.root.ownerDocument.backgroundContextIds.size).toBe(0);
  destroyBackgroundSnapshotRoot(b.root);
});

it('does not wrap the same queued component callback twice', () => {
  class App extends Component {
    render() {
      return null;
    }
  }
  const a = mount(<App />);
  const vnode = a.root.__k.__k[0];
  const callback = vi.fn(() => getExecutingSnapshotDocument());
  vnode.__c.__h.push(callback);
  options.diffed(vnode);
  const scoped = vnode.__c.__h[0];
  options.diffed(vnode);
  expect(vnode.__c.__h[0]).toBe(scoped);
  scoped.call(vnode.__c);
  expect(callback).toHaveReturnedWith(a.root.ownerDocument);
});

it('replays B native events after page hydration while A waits, preserving each main-thread ref', async () => {
  function App({ name }) {
    const [count, setCount] = useState(0);
    const ref = useMainThreadRef(0);
    const event = {
      _wkltId: 'root-counter',
      _c: { ref },
      _jsFn: {
        update: __MAIN_THREAD__ ? { _isFirstScreen: true } : { _jsFnId: 1, _fn: setCount },
      },
    };
    return <view id={`${name}-${count}`} main-thread:bindtap={event} />;
  }
  globalEnvManager.switchToMainThread();
  registerWorklet('main-thread', 'root-counter', function() {
    this._c.ref.current++;
    void runOnBackground(this._jsFn.update)(this._c.ref.current);
  });
  function firstScreen(name) {
    const scope = new WorkletRootScope();
    const host = __CreateView(0);
    const main = new SnapshotInstance('root');
    main.__elements = [host];
    main.__element_root = host;
    withWorkletRoot(scope, () => renderFirstScreen(<App name={name} />, undefined, main));
    const frame = JSON.parse(JSON.stringify(main));
    const event = host.children[0].props.event['bindEvent:tap'].value;
    runWorklet(event, []);
    return { scope, host, main, frame, event };
  }
  const aScreen = firstScreen('A');
  const bScreen = firstScreen('B');
  onHydrationFinished();
  globalEnvManager.switchToBackground();
  const a = mount(<App name='A' />);
  const b = mount(<App name='B' />);
  hydrateBackgroundSnapshotRoot(b.root, bScreen.frame);
  apply(b.commits.shift(), bScreen.scope);
  await waitSchedule();
  apply(b.commits.shift(), bScreen.scope);
  expect(__QuerySelector(bScreen.host, '[id="B-1"]', {})).toBeDefined();
  expect(__QuerySelector(aScreen.host, '[id="A-0"]', {})).toBeDefined();
  expect(a.commits).toEqual([]);
  globalEnvManager.switchToMainThread();
  // The retained first-screen handler keeps its hydrated cell and background handle.
  runWorklet(bScreen.event, []);
  globalEnvManager.switchToBackground();
  await waitSchedule();
  apply(b.commits.shift(), bScreen.scope);
  expect(__QuerySelector(bScreen.host, '[id="B-2"]', {})).toBeDefined();
  destroyBackgroundSnapshotRoot(b.root);
  globalEnvManager.switchToMainThread();
  bScreen.main.removeChildren();
  disposeWorkletRoot(bScreen.scope);
  const flush = vi.spyOn(globalThis, '__FlushElementTree');
  updateSnapshotRoot({ data: '{}', patchOptions: { reloadVersion: 0 } }, 0, bScreen.scope);
  expect(flush).not.toHaveBeenCalled();
  runWorklet(bScreen.event, []);
  globalEnvManager.switchToBackground();
  hydrateBackgroundSnapshotRoot(a.root, aScreen.frame);
  apply(a.commits.shift(), aScreen.scope);
  await waitSchedule();
  apply(a.commits.shift(), aScreen.scope);
  expect(__QuerySelector(aScreen.host, '[id="A-1"]', {})).toBeDefined();
  expect(b.commits).toEqual([]);
  destroyBackgroundSnapshotRoot(a.root);
  globalEnvManager.switchToMainThread();
  aScreen.main.removeChildren();
  disposeWorkletRoot(aScreen.scope);
});

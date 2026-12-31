import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, createRef, process, render } from 'preact';
import type { ContainerNode } from 'preact';
import { useReducer, useRef, useState } from 'preact/hooks';
import { BackgroundElementTemplateRoot } from '../../../src/element-template/background/instance.js';

import { root } from '../../../src/element-template/index.js';
import { initProfileHook } from '../../../src/element-template/debug/profile.js';
import { globalCommitContext } from '../../../src/core/commit-context.js';
import { ElementTemplateEnvManager } from '../test-utils/debug/envManager.js';
import { commitPage } from '../test-utils/debug/commit.js';

describe('element-template initProfileHook', () => {
  const envManager = new ElementTemplateEnvManager();

  beforeAll(() => {
    envManager.resetEnv('background');
    initProfileHook();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    envManager.resetEnv('background');
  });

  it('profiles diff and render using displayName', () => {
    class ClassComponent {
      render() {
        return null;
      }

      static displayName = 'Clazz';
    }

    function Bar() {
      return <ClassComponent />;
    }
    Bar.displayName = 'Baz';

    function Foo() {
      return <Bar />;
    }

    root.render(<Foo />);

    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::render::Foo');
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::render::Bar');
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::render::Baz');
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::render::ClassComponent');
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::render::Clazz');

    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::Foo', {});
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::diff::Bar');
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::Baz', {});
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::diff::ClassComponent');
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::Clazz', {});
  });

  function updateMarks() {
    return vi.mocked(lynx.performance.profileMark).mock.calls.filter(([name]) =>
      name === 'ReactLynx::hooks::setState' || name === 'ReactLynx::enqueueRender'
    );
  }

  class StatefulCounter extends Component<object, { count: number }> {
    override state = { count: 0 };
    override render() {
      return null;
    }
  }

  it('skips mount updates and marks each batch of class updates once', () => {
    class MountCounter extends StatefulCounter {
      override componentWillMount() {
        this.setState({ count: 1 });
      }
    }

    const ref = createRef<MountCounter>();
    root.render(<MountCounter ref={ref} />);
    expect(ref.current!.state.count).toBe(1);
    expect(lynx.performance.profileFlowId).not.toHaveBeenCalled();
    expect(updateMarks()).toHaveLength(0);

    ref.current!.setState({ count: 2 });
    ref.current!.setState({ count: 3 });
    process();
    expect(ref.current!.state.count).toBe(3);
    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::MountCounter', { flowId: 666 });
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', { flowId: 666, flowIds: [666] });

    vi.mocked(lynx.performance.profileFlowId).mockReturnValueOnce(667);
    ref.current!.setState({ count: 4 });
    process();
    expect(updateMarks()).toStrictEqual([
      ['ReactLynx::enqueueRender', { flowId: 666, args: { componentName: 'MountCounter' } }],
      ['ReactLynx::enqueueRender', { flowId: 667, args: { componentName: 'MountCounter' } }],
    ]);
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::MountCounter', { flowId: 667 });
  });

  it('does not read state properties to trace a queued update', () => {
    const ref = createRef<StatefulCounter>();
    root.render(<StatefulCounter ref={ref} />);
    // Preact skips this getter when cloning state. A shallow diff would read it.
    const readCount = vi.fn(() => 0);
    Object.defineProperty(ref.current!.state, 'count', { enumerable: false, get: readCount });

    ref.current!.setState({ count: 1 });
    process();
    expect(readCount).not.toHaveBeenCalled();
    expect(ref.current!.state.count).toBe(1);
    expect(lynx.performance.profileMark).toHaveBeenCalledWith('ReactLynx::enqueueRender', {
      args: { componentName: 'StatefulCounter' },
      flowId: 666,
    });
  });

  it('traces each stateful Hook at its original index and shares a flow per batch', () => {
    let setCount!: (count: number) => void;
    let increment!: () => void;
    const rendered: number[][] = [];
    function App() {
      const [count, set] = useState(0);
      useRef(null);
      const [value, dispatch] = useReducer((previous: number, delta: number) => previous + delta, 0);
      setCount = set;
      increment = () => dispatch(1);
      rendered.push([count, value]);
      return null;
    }

    root.render(<App />);
    vi.mocked(lynx.performance.profileFlowId).mockReturnValueOnce(701).mockReturnValueOnce(702);

    setCount(1);
    increment();
    expect(updateMarks()).toStrictEqual([
      ['ReactLynx::hooks::setState', { flowId: 701, args: { componentName: 'App', hookIdx: '0' } }],
      ['ReactLynx::hooks::setState', { flowId: 701, args: { componentName: 'App', hookIdx: '2' } }],
    ]);
    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    process();
    expect(rendered).toEqual([[0, 0], [1, 1]]);
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::App', { flowId: 701 });
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', { flowId: 701, flowIds: [701] });

    vi.mocked(lynx.performance.profileMark).mockClear();
    setCount(1);
    increment();
    expect(updateMarks()).toStrictEqual([
      ['ReactLynx::hooks::setState', { flowId: 702, args: { componentName: 'App', hookIdx: '2' } }],
    ]);
    process();
    expect(rendered).toEqual([[0, 0], [1, 1], [1, 2]]);
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::App', { flowId: 702 });
  });

  it('uses the enqueue mark if the first Hook mark fails', () => {
    let update!: (value: number) => void;
    function App() {
      const [, setValue] = useState(0);
      update = setValue;
      return null;
    }

    root.render(<App />);
    vi.mocked(lynx.performance.profileFlowId).mockReturnValueOnce(701).mockReturnValueOnce(702);
    vi.mocked(lynx.performance.profileMark).mockImplementationOnce(() => {
      throw new Error('profiling failed');
    });
    update(1);
    update(2);
    expect(updateMarks()).toStrictEqual([
      ['ReactLynx::hooks::setState', { flowId: 701, args: { componentName: 'App', hookIdx: '0' } }],
      ['ReactLynx::enqueueRender', { flowId: 702, args: { componentName: 'App' } }],
      ['ReactLynx::hooks::setState', { flowId: 702, args: { componentName: 'App', hookIdx: '0' } }],
    ]);
    process();
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::App', { flowId: 702 });
  });

  it('tracks one flow from forceUpdate through commit after repeated profile setup', () => {
    initProfileHook();
    const ref = createRef<StatefulCounter>();
    root.render(<StatefulCounter ref={ref} />);
    const getter = vi.fn(() => 0);
    Object.defineProperty(ref.current!.state, 'count', { enumerable: true, get: getter });
    ref.current!.forceUpdate();
    process();

    expect(getter).not.toHaveBeenCalled();
    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    expect(lynx.performance.profileMark).toHaveBeenCalledWith(
      'ReactLynx::enqueueRender',
      expect.objectContaining({ flowId: 666 }),
    );
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::StatefulCounter', { flowId: 666 });
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', { flowId: 666, flowIds: [666] });
  });

  it('still schedules the update when the enqueue mark throws', async () => {
    const ref = createRef<StatefulCounter>();
    root.render(<StatefulCounter ref={ref} />);
    vi.mocked(lynx.performance.profileMark).mockImplementationOnce(() => {
      throw new Error('profiling failed');
    });
    await new Promise<void>(resolve => ref.current!.setState({ count: 1 }, resolve));
    expect(ref.current!.state.count).toBe(1);
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::diff::StatefulCounter', { flowId: 666 });
  });

  it('drops the flow when a props update consumes setState without rendering', () => {
    class Child extends Component<{ count: number }, { count: number }> {
      override componentWillReceiveProps({ count }: { count: number }) {
        if (count === 1) this.setState({ count });
      }
      override shouldComponentUpdate() {
        return false;
      }
      override render() {
        return null;
      }
    }

    const ref = createRef<Child>();
    root.render(<Child ref={ref} count={0} />);
    root.render(<Child ref={ref} count={1} />);
    process();
    expect(ref.current!.state.count).toBe(1);
    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    root.render(<Child ref={ref} count={2} />);
    expect(lynx.performance.profileStart).not.toHaveBeenCalledWith('ReactLynx::diff::Child', { flowId: 666 });
  });

  it('profiles commit with flowIds from commit context', () => {
    const flowIds = [101, 202];
    globalCommitContext.flowIds = flowIds;
    commitPage();

    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', {
      flowId: 101,
      flowIds,
    });
    expect(lynx.performance.profileEnd).toHaveBeenCalled();
    expect(globalCommitContext.flowIds).toBeUndefined();
  });

  it('detects changes on the component root even when the page is idle', () => {
    const doc = new BackgroundElementTemplateRoot(vi.fn());
    const container = doc.createElement('view');
    doc.hydrated = true;
    container.markMaterializedByHydration();
    function Counter({ count }: { count: number }) {
      return <text>{count}</text>;
    }
    function renderCounter(count: number) {
      vi.mocked(lynx.performance.profileMark).mockClear();
      render(<Counter count={count} />, container as unknown as ContainerNode);
      return vi.mocked(lynx.performance.profileMark).mock.calls.some(([name, opts]) =>
        name === 'ReactLynx::diffFinishNoPatch' && opts?.args?.componentName === 'Counter'
      );
    }
    expect(renderCounter(1)).toBe(false);
    expect(renderCounter(1)).toBe(true);
    expect(renderCounter(2)).toBe(false);
  });
});

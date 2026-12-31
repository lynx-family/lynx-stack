import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, createRef, render } from 'preact';
import type { ContainerNode } from 'preact';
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

  it('marks componentWillMount state changes and starts a flow only on the next update', async () => {
    class Counter extends Component<object, { count: number }> {
      override state = { count: 0 };
      override componentWillMount() {
        this.setState({ count: 1 });
      }
      override render() {
        return null;
      }
    }

    const ref = createRef<Counter>();
    root.render(<Counter ref={ref} />);
    expect(ref.current!.state.count).toBe(1);
    expect(lynx.performance.profileFlowId).not.toHaveBeenCalled();
    const marks = vi.mocked(lynx.performance.profileMark).mock.calls.filter(([name]) => name === 'ReactLynx::setState');
    expect(marks).toStrictEqual([
      ['ReactLynx::setState', {
        args: {
          'current state keys': '["count"]',
          'next state keys': '["count"]',
          'changed (shallow diff) state keys': '["count"]',
        },
      }],
    ]);

    await new Promise<void>(resolve => ref.current!.setState({ count: 2 }, resolve));
    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::Counter', { flowId: 666 });
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', { flowId: 666, flowIds: [666] });
  });

  it('tracks one flow from setState through commit after repeated profile setup', async () => {
    initProfileHook();
    class Counter extends Component<object, { count: number }> {
      override state = { count: 0 };
      override render() {
        return null;
      }
    }

    const ref = createRef<Counter>();
    root.render(<Counter ref={ref} />);
    await new Promise<void>(resolve => ref.current!.setState({ count: 1 }, resolve));

    expect(lynx.performance.profileFlowId).toHaveBeenCalledTimes(1);
    expect(lynx.performance.profileMark).toHaveBeenCalledWith(
      'ReactLynx::setState',
      expect.objectContaining({ flowId: 666 }),
    );
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::diff::Counter', { flowId: 666 });
    expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::commit', { flowId: 666, flowIds: [666] });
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

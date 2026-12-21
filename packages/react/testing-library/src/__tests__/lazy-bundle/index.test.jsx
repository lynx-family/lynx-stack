import '@testing-library/jest-dom';
import { expect, it, vi } from 'vitest';
import { render, screen, waitForElementToBeRemoved, act } from '@lynx-js/react/testing-library';
import { Suspense, lazy, useState } from '@lynx-js/react';
import { BackgroundSnapshotInstance } from '@lynx-js/react/internal';
import { Suspense as PreactSuspense } from 'preact/compat';
import { createRequire } from 'node:module';
import { describe } from 'node:test';
import { prettyFormatSnapshotPatch } from '../../../../runtime/lib/snapshot/debug/formatPatch';

const SuspenseMap = {
  LynxSuspense: Suspense,
  PreactSuspense,
};

const require = createRequire(import.meta.url);

function LazyComponentLoader({ url }) {
  const ExternalComponent = lazy(() => import(url));
  const InternalComponent = lazy(() => import('./LazyComponent'));

  return (
    <Suspense fallback={<text>loading...</text>}>
      <InternalComponent />
      {process.env.RSTEST ? null : <ExternalComponent />}
    </Suspense>
  );
}

export function App({ url }) {
  return (
    <view>
      <LazyComponentLoader url={url}></LazyComponentLoader>
    </view>
  );
}

describe('lazy bundle', () => {
  it('should render lazy component', async () => {
    const { container } = render(
      <App url={require.resolve('./LazyComponent.jsx')} />,
    );

    expect(container.firstChild).toMatchInlineSnapshot(`
      <view>
        <wrapper>
          <text>
            loading...
          </text>
        </wrapper>
      </view>
    `);

    await waitForElementToBeRemoved(() => screen.getByText('loading...'), {
      timeout: 50_000,
    });

    if (process.env.RSTEST) {
      expect(container.firstChild).toMatchInlineSnapshot(`
        <view>
          <wrapper>
            <text>
              Hello from LazyComponent
            </text>
          </wrapper>
        </view>
      `);
    } else {
      expect(container.firstChild).toMatchInlineSnapshot(`
      <view>
        <wrapper>
          <text>
            Hello from LazyComponent
          </text>
          <text>
            Hello from LazyComponent
          </text>
        </wrapper>
      </view>
    `);
    }
  });

  it('should render multi-slots lazy component', async () => {
    const InternalComponent = lazy(() => import('./LazyComponent'));

    const App = () => {
      return (
        <view>
          <Suspense fallback={<text>loading 1...</text>}>
            <InternalComponent />
          </Suspense>
          <text>---</text>
          <Suspense fallback={<text>loading 2...</text>}>
            <InternalComponent />
          </Suspense>
        </view>
      );
    };

    const { container } = render(
      <App url={require.resolve('./LazyComponent.jsx')} />,
    );

    expect(container).toMatchInlineSnapshot(`
      <page>
        <view>
          <wrapper>
            <wrapper>
              <text>
                loading 1...
              </text>
            </wrapper>
          </wrapper>
          <text>
            ---
          </text>
          <wrapper>
            <wrapper>
              <text>
                loading 2...
              </text>
            </wrapper>
          </wrapper>
        </view>
      </page>
    `);

    await waitForElementToBeRemoved(() => screen.getByText('loading 1...'), {
      timeout: 50_000,
    });

    expect(container).toMatchInlineSnapshot(`
      <page>
        <view>
          <wrapper>
            <wrapper>
              <text>
                Hello from LazyComponent
              </text>
            </wrapper>
          </wrapper>
          <text>
            ---
          </text>
          <wrapper>
            <wrapper>
              <text>
                Hello from LazyComponent
              </text>
            </wrapper>
          </wrapper>
        </view>
      </page>
    `);
  });
});

describe('Suspense', () => {
  beforeEach(() => {
    vi.clearAllTimers();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
  });

  Object.entries(SuspenseMap).forEach(([name, Suspense]) => {
    it(`${name} with host element child`, async () => {
      const { lynx } = lynxTestingEnv.backgroundThread;
      const reportError = vi.spyOn(lynx, 'reportError');
      const callLepusMethod = vi.spyOn(lynx.getNativeApp(), 'callLepusMethod');

      const LazyComponent = lazy(() => import('./LazyComponent'));

      const tearDown = vi.spyOn(BackgroundSnapshotInstance.prototype, 'tearDown').mockClear();

      let setShowLazyComponent;
      const Comp = () => {
        const [showLazyComponent, _setShowLazyComponent] = useState(true);
        setShowLazyComponent = _setShowLazyComponent;

        return (
          <view className='root'>
            {showLazyComponent
              ? (
                <Suspense fallback={<text className='loading'>loading...</text>}>
                  <view className='lazy-wrapper'>
                    <LazyComponent />
                    <text>Hello, ReactLynx</text>
                    <LazyComponent />
                  </view>
                </Suspense>
              )
              : null}
          </view>
        );
      };

      const { container } = render(
        <Comp />,
      );

      if (name === 'PreactSuspense') {
        expect(container).toMatchInlineSnapshot(`
          <page>
            <view
              class="root"
            >
              <text
                class="loading"
              >
                loading...
              </text>
            </view>
          </page>
        `);
      } else {
        expect(container).toMatchInlineSnapshot(`
          <page>
            <view
              class="root"
            >
              <wrapper>
                <text
                  class="loading"
                >
                  loading...
                </text>
              </wrapper>
            </view>
          </page>
        `);
      }

      {
        const snapshotPatch = JSON.parse(callLepusMethod.mock.calls[0][1]['data']).patchList[0].snapshotPatch;
        const formattedSnapshotPatch = prettyFormatSnapshotPatch(snapshotPatch);
        if (name === 'PreactSuspense') {
          expect(formattedSnapshotPatch).toMatchInlineSnapshot(`
            [
              {
                "id": 2,
                "op": "CreateElement",
                "type": "__snapshot_50869_test_6",
              },
              {
                "id": 5,
                "op": "CreateElement",
                "type": "__snapshot_50869_test_7",
              },
              {
                "beforeId": null,
                "childId": 5,
                "op": "InsertBefore",
                "parentId": 2,
                "slotIndex": 0,
              },
              {
                "beforeId": null,
                "childId": 2,
                "op": "InsertBefore",
                "parentId": -1,
                "slotIndex": 0,
              },
            ]
          `);
        } else {
          expect(formattedSnapshotPatch).toMatchInlineSnapshot(`
            [
              {
                "id": 2,
                "op": "CreateElement",
                "type": "__snapshot_50869_test_6",
              },
              {
                "id": 6,
                "op": "CreateElement",
                "type": "wrapper",
              },
              {
                "id": 7,
                "op": "CreateElement",
                "type": "__snapshot_50869_test_7",
              },
              {
                "beforeId": null,
                "childId": 7,
                "op": "InsertBefore",
                "parentId": 6,
                "slotIndex": 0,
              },
              {
                "beforeId": null,
                "childId": 6,
                "op": "InsertBefore",
                "parentId": 2,
                "slotIndex": 0,
              },
              {
                "beforeId": null,
                "childId": 2,
                "op": "InsertBefore",
                "parentId": -1,
                "slotIndex": 0,
              },
            ]
          `);
        }
      }

      await waitForElementToBeRemoved(() => screen.getByText('loading...'), {
        timeout: 50_000,
      });

      expect(reportError).not.toHaveBeenCalled();

      if (name === 'PreactSuspense') {
        expect(container).toMatchInlineSnapshot(`
        <page>
          <view
            class="root"
          >
            <view
              class="lazy-wrapper"
            >
              <wrapper>
                <text>
                  Hello from LazyComponent
                </text>
              </wrapper>
              <text>
                Hello, ReactLynx
              </text>
              <wrapper>
                <text>
                  Hello from LazyComponent
                </text>
              </wrapper>
            </view>
          </view>
        </page>
      `);
      } else {
        expect(container).toMatchInlineSnapshot(`
          <page>
            <view
              class="root"
            >
              <wrapper>
                <view
                  class="lazy-wrapper"
                >
                  <wrapper>
                    <text>
                      Hello from LazyComponent
                    </text>
                  </wrapper>
                  <text>
                    Hello, ReactLynx
                  </text>
                  <wrapper>
                    <text>
                      Hello from LazyComponent
                    </text>
                  </wrapper>
                </view>
              </wrapper>
            </view>
          </page>
        `);
      }

      vi.runAllTimers();
      // Only the fallback should be torn down. The resolved subtree has been reattached.
      expect(tearDown.mock.contexts.map(node => node.__id)).toEqual([name === 'PreactSuspense' ? 5 : 6]);

      act(() => {
        setShowLazyComponent(false);
      });
      const snapshotPatch = JSON.parse(callLepusMethod.mock.calls[2][1]['data']).patchList[0].snapshotPatch;
      expect(prettyFormatSnapshotPatch(snapshotPatch)).toEqual([
        { childId: 3, op: 'RemoveChild', parentId: 2 },
      ]);
      expect(container.firstChild.children).toHaveLength(0);

      act(() => {
        setShowLazyComponent(true);
      });
      expect(container.firstChild.children).toHaveLength(1);
      expect(screen.getAllByText('Hello, ReactLynx')).toHaveLength(1);
      expect(screen.getAllByText('Hello from LazyComponent')).toHaveLength(2);
      expect(reportError).not.toHaveBeenCalled();
    });
  });
});

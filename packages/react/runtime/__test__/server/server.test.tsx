// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { describe, expect, it, vi } from 'vitest';

import { parseLynxXML, parseLynxXMLResources, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';
import { useId, useSyncExternalStore } from '@lynx-js/react/hooks';
import {
  renderToLynxXML,
  renderToLynxXMLAsync,
  renderToStaticMarkup,
  renderToString,
  renderToStringAsync,
  runWithServerContext,
  transformToWorklet,
} from '@lynx-js/react/server';
import { jsx as serverJsx } from '@lynx-js/react/server/jsx-runtime';
import { jsxDEV as serverJsxDev } from '@lynx-js/react/server/jsx-dev-runtime';
import ReactLynxServer, {
  Component,
  GlobalPropsConsumer,
  GlobalPropsProvider,
  InitDataConsumer,
  InitDataProvider,
  MainThreadObjectHandle,
  MainThreadRef,
  Suspense,
  defineMainThreadObjectType,
  markFirstScreenSyncReady,
  root,
  runOnBackground,
  runOnMainThread,
  useGlobalProps,
  useGlobalPropsChanged,
  useInitData,
  useInitDataChanged,
  useLynxGlobalEventListener,
  useMainThreadObject,
  useMainThreadRef,
  useState,
  withInitDataInState,
} from '@lynx-js/react/server/runtime';

function makeSignal<T>(value: T) {
  return {
    value,
    peek() {
      return value;
    },
  };
}

describe('@lynx-js/react/server', () => {
  it('serializes only opted-in compiled bindings with render-local ref identities', async () => {
    function Card({ seed }: { seed: number }) {
      const element = useMainThreadRef(null);
      const count = useMainThreadRef(seed);
      const handler = {
        _wkltId: 'tap',
        _c: { element, count, name: '"<&' },
        _jsFn: { notify: transformToWorklet(() => {}) },
      };
      return (
        <view main-thread:ref={element} main-thread:bindtap={handler as any} bindtap={() => {}}>
          <view main-thread:gesture={{ __isGesture: true, type: 3, id: 1, callbacks: { tap: handler } } as any} />
        </view>
      );
    }
    const page = () => (
      <view>
        <Card seed={7} />
        <Card seed={8} />
      </view>
    );
    expect(renderToString(page())).not.toContain('data-lynx-mts');
    const options = { enableMainThread: true };
    const xml = renderToLynxXML(page(), options);
    expect(compileLynxXMLPage(xml).success).toBe(true);
    expect(await renderToLynxXMLAsync(page(), options)).toEqual(xml);
    const bindings = [...xml.matchAll(/data-lynx-mts="1:([^"]+)"/g)].map(m => JSON.parse(decodeURIComponent(m[1]!)));
    expect(bindings).toHaveLength(4);
    const first = bindings[0]['main-thread:bindtap'];
    expect(first._c.element).toEqual(bindings[0]['main-thread:ref']);
    expect(first._c.count).toEqual({ _wvid: -2, _type: 'main-thread', _initValue: 7 });
    expect(first._c.name).toBe('"<&');
    expect(first._jsFn.notify).toEqual({ _isFirstScreen: true });
    expect(bindings[1]['main-thread:gesture'].callbacks.tap).toEqual(first);
    expect(bindings[2]['main-thread:bindtap']._c.count).toEqual({ _wvid: -4, _type: 'main-thread', _initValue: 8 });
    expect(bindings[0]).not.toHaveProperty('bindtap');
    expect(() =>
      renderToString(
        <view main-thread:bindtap={{ _wkltId: 'tap', _c: { f: () => {} } } as any} />,
        options,
      )
    ).toThrow('JSON serializable');
  });

  it('uses main-thread hooks across the server runtime and hooks entry points', async () => {
    const subscribe = vi.fn(() => () => {});
    const getServerSnapshot = vi.fn(() => 'stale');
    const effect = vi.fn();
    const Theme = ReactLynxServer.createContext('light');
    const Token = defineMainThreadObjectType({
      type: 'test.ssr.hooks',
      create: (value: number) => ({ value }),
    });

    function Card() {
      useMainThreadRef(null);
      useMainThreadObject(Token, 1);
      const id = useId();
      const [count] = useState(() => 3);
      const theme = ReactLynxServer.useContext(Theme);
      const value = useSyncExternalStore(subscribe, () => 'current', getServerSnapshot);
      ReactLynxServer.useEffect(effect, []);
      return <text>{`${id}|${count}|${theme}|${value}`}</text>;
    }

    const page = () => (
      <Theme.Provider value='dark'>
        <Card />
        <Card />
      </Theme.Provider>
    );
    const expected = '<text>P0-0|3|dark|current</text><text>P0-1|3|dark|current</text>';
    expect(renderToString(page())).toBe(expected);
    expect(await renderToStringAsync(page())).toBe(expected);
    expect(ReactLynxServer.useState).toBe(useState);
    expect(ReactLynxServer.useSyncExternalStore).toBe(useSyncExternalStore);
    expect(getServerSnapshot).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(effect).not.toHaveBeenCalled();
  });

  it('renders state as escaped text for snapshot roots and parts', () => {
    function Label() {
      const [label] = useState('A & B');
      return (
        <view>
          <text data-lynx-snapshot='__snapshot_label' text={label} />
          <text data-lynx-part='1' text={label} />
        </view>
      );
    }

    expect(renderToString(<Label />)).toBe(
      '<view><text data-lynx-snapshot="__snapshot_label">A &amp; B</text><text data-lynx-part="1">A &amp; B</text></view>',
    );
  });

  it('preserves the snapshot ID in valid XML for mixed text parts', () => {
    const xml = renderToLynxXML(
      <text data-lynx-snapshot='__snapshot_example'>
        <raw-text data-lynx-part='1' text='A' />
        <wrapper data-lynx-part='2'>
          {0}
          {'&'}
          <text>nested</text>
        </wrapper>
        <raw-text data-lynx-part='3' text='B' />
      </text>,
    );
    expect(xml).toContain('data-lynx-snapshot="__snapshot_example"');
    expect(xml).toContain('<text>0</text><text>&amp;</text><text>nested</text>');
    expect(compileLynxXMLPage(xml).success).toBe(true);
  });

  it('renders basic ReactLynx components to valid single-file .lynxml', () => {
    function Card() {
      const [count] = useState(3);
      const mtRef = useMainThreadRef<unknown>(null);
      useLynxGlobalEventListener('refresh', () => {});
      markFirstScreenSyncReady();
      root.render(null);
      root.registerDataProcessors({});

      return (
        <view
          className='card'
          style={{
            flex: 1,
            padding: 16,
            '--accent': '#2563eb',
            opacity: 0.9,
            marginTop: '',
          } as any}
          bindtap={() => {}}
          catchtap={() => {}}
          main-thread:bindtap={() => {}}
          main-thread:ref={mtRef}
          main-thread:gesture={{ __isGesture: true } as any}
          __lynx_timing_flag='first-frame'
          customObj={{ nested: 1 } as any}
          flatten={true}
          data-testid='card-root'
        >
          <text className='title'>Count: {count}</text>
          <view className='' id='' style={{}} />
          <text>
            <raw-text text='' />
            <raw-text text='literal raw' />
          </text>
          <image src='https://cdn.example.com/logo.png' />
        </view>
      );
    }

    const xml = renderToLynxXML(<Card />, {
      engineVersion: '4.2',
      config: { enableCSSSelector: true, enableRemoveCSSScope: true, note: 'it\'s ok' },
      styles: ['.card { background-color: #ffffff; } /* </style> */'],
      mainScripts: ['console.log("mts </script>");'],
      backgroundScripts: ['console.log("bts \u2028\u2029");'],
      ssrData: { count: 3, xss: '</script><alert>' },
      pageAttributes: { class: 'root-page', 'data-ssr': true, id: '' },
    });

    const parsed = parseLynxXML(xml);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !parsed.page) throw new Error('expected valid parsed lynxml');

    const checked = validateLynxXMLPage(parsed.page);
    expect(checked).toEqual({ success: true });

    const compiled = compileLynxXMLPage(xml);
    expect(compiled.success).toBe(true);

    expect(xml).toContain('<page class="root-page" data-ssr>');
    expect(xml).toContain('style="flex:1;padding:16px;--accent:#2563eb;opacity:0.9"');
    expect(xml).toContain('flatten');
    expect(xml).toContain('data-testid="card-root"');
    expect(xml).not.toContain('bindtap');
    expect(xml).not.toContain('main-thread:');
    expect(xml).not.toContain('customObj');
    expect(xml).not.toContain('__lynx_timing_flag');
    expect(xml).toContain('<\\/script>');
    expect(xml).toContain('<\\/style>');
  });

  it('uses the same document serializer for sync and async rendering', async () => {
    const options = {
      pageAttributes: { id: 'default', 'data-label': 'A & B' },
      backgroundScripts: ['start();'],
      ssrData: { label: '</script>' },
    };
    const makePage = () => (
      <page id='app'>
        <text>{'A & B'}</text>
      </page>
    );
    const xml = renderToLynxXML(makePage(), options);
    expect(await renderToLynxXMLAsync(makePage(), options)).toBe(xml);
    expect(xml).toContain('<page id="app" data-label="A &amp; B">');
    expect(xml).toContain('<text>A &amp; B</text>');
    const parsed = parseLynxXML(xml);
    if (!parsed.success) throw new Error(parsed.error.formattedMessage);
    expect(parsed.backgroundThreadScript?.trim()).toBe('globalThis.__SSR_DATA__={"label":"<\\/script>"};\nstart();');
    expect(options.backgroundScripts).toEqual(['start();']);
    expect(renderToLynxXML(makePage())).not.toContain('__SSR_DATA__');
  });

  it('supports renderToString, renderToStaticMarkup, and pre-constructed host vnode trees', () => {
    const sig = makeSignal('sig-class');
    const styleSig = makeSignal(12);
    const tree = (
      <view className={sig as any} style={{ padding: styleSig as any }}>
        {[
          null,
          <text key='a'>Hello</text>,
          'ignored-array-primitive',
        ]}
      </view>
    );

    const out1 = renderToString(tree);
    const out2 = renderToStaticMarkup(
      <view className='simple'>
        <text>Hi</text>
      </view>,
    );
    expect(out1).toBe('<view class="sig-class" style="padding:12px"><text>Hello</text>ignored-array-primitive</view>');
    expect(out2).toBe('<view class="simple"><text>Hi</text></view>');
  });

  it('lifts authored <page> attributes without emitting nested <page>', () => {
    function AuthoredPage() {
      const sig = makeSignal('authored-page');
      return (
        <page
          className={sig as any}
          id=''
          style={{ backgroundColor: '#f8fafc', padding: 8 }}
          data-theme='dark'
          data-enabled={true}
          data-disabled={false}
          data-num={42}
          data-obj={{ drop: true } as any}
          bindtap={() => {}}
          main-thread:bindtap={() => {}}
        >
          <text>Inside authored page</text>
        </page>
      );
    }

    const xml = renderToLynxXML(<AuthoredPage />);
    const parsed = parseLynxXML(xml);
    expect(parsed.success).toBe(true);
    if (!parsed.success || !parsed.page) throw new Error('expected valid lynxml');
    expect(validateLynxXMLPage(parsed.page)).toEqual({ success: true });
    expect(xml).toContain(
      '<page class="authored-page" style="background-color:#f8fafc;padding:8px" data-theme="dark" data-enabled data-num="42">',
    );
    // Ensure authored <page> with empty style object doesn't add style=""
    const xmlEmptyStyle = renderToLynxXML(
      <page style={{}} className='only-class'>
        <text>ok</text>
      </page>,
    );
    expect(xmlEmptyStyle).toContain('<page class="only-class">');
    // Ensure default empty <page> renders cleanly
    const xmlBare = renderToLynxXML(<text>bare</text>);
    expect(xmlBare).toContain('<page>\n    <text>bare</text>\n  </page>');
  });

  it('downgrades <list>/<x-list>/<list-item> in fallback-view mode and preserves them in strict mode', () => {
    function Feed() {
      return (
        <list list-type='single' span-count={1} className='feed'>
          <list-item item-key='a' className='row'>
            <text>Item A</text>
          </list-item>
        </list>
      );
    }

    const fallbackXml = renderToLynxXML(<Feed />);
    const parsedFallback = parseLynxXML(fallbackXml);
    expect(parsedFallback.success).toBe(true);
    if (!parsedFallback.success || !parsedFallback.page) throw new Error('expected valid fallback');
    expect(validateLynxXMLPage(parsedFallback.page)).toEqual({ success: true });
    expect(fallbackXml).toContain('data-ssr-tag="list"');
    expect(fallbackXml).toContain('data-ssr-tag="list-item"');
    expect(fallbackXml).not.toContain('list-type=');
    expect(fallbackXml).not.toContain('item-key=');

    const strictXml = renderToLynxXML(<Feed />, { listMode: 'strict' });
    const parsedStrict = parseLynxXML(strictXml);
    expect(parsedStrict.success).toBe(true);
    if (!parsedStrict.success || !parsedStrict.page) throw new Error('expected parsed strict');
    expect(validateLynxXMLPage(parsedStrict.page).success).toBe(false);
  });

  it('supports async Suspense rendering and isolates concurrent initData/globalProps', async () => {
    const cache = new Map<string, { done: boolean; promise?: Promise<void>; value?: string }>();
    function readAsync(key: string): string {
      const entry = cache.get(key);
      if (entry?.done) return entry.value!;
      if (entry?.promise) throw entry.promise;
      const promise = new Promise<void>((resolve) => {
        setTimeout(() => {
          cache.set(key, { done: true, value: `loaded:${key}` });
          resolve();
        }, 5);
      });
      cache.set(key, { done: false, promise });
      throw promise;
    }

    function AsyncPanel() {
      const data = useInitData() as { user: string };
      const rawUser = (lynx.__initData as { user?: string }).user;
      const globalTheme = (useGlobalProps() as { theme?: string }).theme ?? 'none';
      const loaded = readAsync(rawUser ?? data.user);
      return (
        <view>
          <text>
            {data.user}|{globalTheme}|{loaded}
          </text>
        </view>
      );
    }

    function Page() {
      return (
        <Suspense fallback={<text>loading</text>}>
          <AsyncPanel />
        </Suspense>
      );
    }

    const [xmlA, xmlB, fragA, defaultAsyncFrag, defaultAsyncXml] = await Promise.all([
      renderToLynxXMLAsync(<Page />, {
        baseHref: 'https://cdn.example.com/app/',
        styles: [{ src: 'app.css' }],
        mainScripts: [{ src: 'bridge.js', async: true }, { src: 'sync.js' }],
        ssrData: { user: 'alice' },
        backgroundScripts: [{ src: 'app.js', async: true }, { src: 'bg-sync.js' }, 'console.log("inline-bg");'],
        initData: { user: 'alice' },
        globalProps: { theme: 'light' },
      }),
      renderToLynxXMLAsync(<Page />, {
        initData: { user: 'bob' },
        globalProps: { theme: 'dark' },
        backgroundScripts: ['console.log("no-ssr-data");'],
      }),
      renderToStringAsync(<Page />, {
        initData: { user: 'carol' },
        globalProps: { theme: 'auto' },
      }),
      renderToStringAsync(<text>default-async</text>),
      renderToLynxXMLAsync(<text>default-async-xml</text>),
    ]);

    expect(xmlA).toContain('alice|light|loaded:alice');
    expect(xmlB).toContain('bob|dark|loaded:bob');
    expect(fragA).toContain('carol|auto|loaded:carol');
    expect(defaultAsyncFrag).toBe('<text>default-async</text>');
    expect(defaultAsyncXml).toContain('<text>default-async-xml</text>');

    const parsedResources = parseLynxXMLResources(xmlA);
    expect(parsedResources.success).toBe(true);
    if (!parsedResources.success || !parsedResources.page) throw new Error('expected valid resources doc');
    expect(validateLynxXMLPage(parsedResources.page)).toEqual({ success: true });
    expect(parsedResources.resources).toHaveLength(7);
  });

  it('reuses core initData, globalProps, MainThreadRef, and MainThreadObject APIs on server', async () => {
    const CounterObject = defineMainThreadObjectType<{ seed: number }, { value: number }>({
      type: 'test.ssr.counter',
      create(initialValue) {
        return { value: initialValue.seed };
      },
    });

    class LegacyClassView extends Component<Record<string, never>, { title?: string; local: string }> {
      override state = { local: 'ok' };
      override render() {
        return <text>{`${this.state.title ?? 'none'}:${this.state.local}`}</text>;
      }
    }
    const WrappedClassView = withInitDataInState(LegacyClassView as any);

    let capturedHandle: unknown;
    function AllApis() {
      const init = useInitData() as { title?: string };
      const gp = useGlobalProps() as { theme?: string };
      useInitDataChanged(() => {});
      useGlobalPropsChanged(() => {});
      const mtObj = useMainThreadObject(CounterObject, { seed: 7 });
      capturedHandle = mtObj;
      return (
        <view>
          <text>{`${init.title ?? 'empty'}|${gp.theme ?? 'default'}`}</text>
          <InitDataConsumer>
            {(d) => <text>{`ic:${(d as { title?: string }).title ?? 'empty'}`}</text>}
          </InitDataConsumer>
          <GlobalPropsConsumer>
            {(g) => <text>{`gc:${(g as { theme?: string }).theme ?? 'default'}`}</text>}
          </GlobalPropsConsumer>
          <WrappedClassView />
        </view>
      );
    }

    const rendered = renderToString(
      <InitDataProvider>
        <GlobalPropsProvider>
          <AllApis />
        </GlobalPropsProvider>
      </InitDataProvider>,
      {
        initData: { title: 'Hello' },
        globalProps: { theme: 'dark' },
      },
    );

    expect(rendered).toContain('<text>Hello|dark</text>');
    expect(rendered).toContain('<text>ic:Hello</text>');
    expect(rendered).toContain('<text>gc:dark</text>');
    expect(rendered).toContain('<text>Hello:ok</text>');
    expect(capturedHandle).toBeInstanceOf(MainThreadObjectHandle);
    expect(CounterObject.downcast(capturedHandle)).toBe(capturedHandle);

    // Outside render context, global getters return safe empty defaults.
    expect(lynx.__initData).toEqual({});
    expect(lynx.__globalProps).toEqual({});
    const mod = lynx.getJSModule('GlobalEventEmitter');
    mod.addListener('e', () => {});
    mod.removeListener('e', () => {});
    mod.trigger('e', {});

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    lynx.reportError(new Error('boom'));
    expect(errSpy).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();

    const ref = new MainThreadRef(123);
    expect(ref.current).toBeUndefined();
    expect(typeof ref.toJSON()._wvid).toBe('number');
    expect(await runOnMainThread((x: number) => x + 1)(1)).toBeUndefined();
    expect(await runOnBackground((x: number) => x + 1)(1)).toBeUndefined();
    expect(ReactLynxServer.useInitData).toBe(useInitData);
    expect(ReactLynxServer.withInitDataInState).toBe(withInitDataInState);
    expect(ReactLynxServer.GlobalPropsProvider).toBe(GlobalPropsProvider);
    expect(ReactLynxServer.defineMainThreadObjectType).toBe(defineMainThreadObjectType);
    expect(typeof serverJsx).toBe('function');
    expect(typeof serverJsxDev).toBe('function');

    const ctxResult = runWithServerContext({}, () => ({
      init: lynx.__initData,
      gp: lynx.__globalProps,
    }));
    expect(ctxResult).toEqual({ init: {}, gp: {} });
  });
});

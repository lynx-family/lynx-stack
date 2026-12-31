import type { LynxViewElement } from '@lynx-js/web-core/client';
import './index.css';

// The tag of the runtime's element, which `fixtures.ts` sets in every page of the
// specs it is for.
const viewTag = globalThis.lynxViewTag ?? 'lynx-view';
const isWebCore = viewTag === 'lynx-view';

export const lynxViewTests = (
  lynxView?: LynxViewElement | undefined,
) => {
  if (!lynxView) {
    lynxView = document.createElement(viewTag) as LynxViewElement;
  }
  lynxView.initData = { mockData: 'mockData' };
  if (!isWebCore && location.search.includes('x-overlay-ng')) {
    // An overlay of web-core-wasm is as large as its view, so the overlay cards
    // get a view as tall as the window.
    lynxView.style.height = '100vh';
  } else {
    lynxView.setAttribute('height', 'auto');
  }
  lynxView.globalProps = { backgroundColor: 'pink' };
  lynxView.addEventListener('error', (e) => {
    console.log(e);
    lynxView.setAttribute('style', 'display:none');
    lynxView.innerHTML = '';
  });
  lynxView.addEventListener('timing', (ev) => {
    // @ts-expect-error
    globalThis.timing = Object.assign(globalThis.timing ?? {}, ev.detail);
  });
  if (!lynxView.parentElement) document.body.append(lynxView);

  const nativeModulesMap = {
    CustomModule: URL.createObjectURL(
      new Blob(
        [
          `export default function(NativeModules, NativeModulesCall) {
      return {
        async getColor(data, callback) {
          const color = await NativeModulesCall('getColor', data);
          callback(color);
        },
      }
    };`,
        ],
        { type: 'text/javascript' },
      ),
    ),
  };
  lynxView.nativeModulesMap = nativeModulesMap;
  const color_environment = URL.createObjectURL(
    new Blob(
      [
        `export default function(NapiModules, NapiModulesCall) {
    return {
      getColor() {
        NapiModules.color_methods.getColor({ color: 'green' }, color => {
          console.log(color);
        });
      },
      ColorEngine: class ColorEngine {
        getColor(name) {
          NapiModules.color_methods.getColor({ color: 'green' }, color => {
            console.log(color);
          });
        }
      },
    };
  };`,
      ],
      { type: 'text/javascript' },
    ),
  );

  const color_methods = URL.createObjectURL(
    new Blob(
      [
        `export default function(NapiModules, NapiModulesCall) {
    return {
      async getColor(data, callback) {
        const color = await NapiModulesCall('getColor', data);
        callback(color);
      },
    };
  };`,
      ],
      { type: 'text/javascript' },
    ),
  );
  const event_method = URL.createObjectURL(
    new Blob(
      [
        `export default function(NapiModules, NapiModulesCall, handleDispatch) {
    return {
      async bindEvent() {
        await NapiModulesCall('bindEvent');
        handleDispatch((data) => console.log(\`bts:\${data}\`));
      },
    };
  };`,
      ],
      { type: 'text/javascript' },
    ),
  );

  lynxView.napiModulesMap = {
    color_environment,
    color_methods,
    event_method,
  };
  lynxView.onNapiModulesCall = async (
    name,
    data,
    moduleName,
    _dom,
    dispatchNapiModules,
  ) => {
    if (name === 'getColor' && moduleName === 'color_methods') {
      return {
        data: { color: data.color, tagName: lynxView.tagName },
      };
    }
    if (name === 'bindEvent' && moduleName === 'event_method') {
      document.querySelector(viewTag)?.addEventListener('click', () => {
        dispatchNapiModules('lynx-view');
      });
      return;
    }
    return undefined;
  };

  lynxView.initI18nResources = [
    {
      options: {
        locale: 'en',
        channel: '1',
        fallback_url: '',
      },
      resource: {
        hello: 'hello',
        lynx: 'lynx web platform1',
      },
    },
  ];

  return lynxView;
};

const searchParams = new URLSearchParams(document.location.search);
if (searchParams.get('enableCDP') === 'true') {
  // Dynamically opt into mocked CDP only when requested so default e2e/lighthouse
  // bundle graphs stay untouched.
  const webCoreWasmEntry = '/wcw/cdp/index.js';
  (globalThis as Record<string, unknown>)['__lynxCDPReady'] = isWebCore
    ? import('@lynx-js/web-core/cdp')
    : import(/* webpackIgnore: true */ webCoreWasmEntry);
}
const casename = searchParams.get('casename');
const casename2 = searchParams.get('casename2');
const resourceName = searchParams.get('resourceName');
const hasdir = searchParams.get('hasdir') === 'true';
const isSSR = document.location.pathname.includes('ssr');

if (casename) {
  const lynxTemplateUrl = `/dist/${isSSR ? 'ssr/' : ''}${
    hasdir ? `/${casename}/${casename}.web.bundle` : `${casename}.web.bundle`
  }`;
  const lynxTemplateUrl2 = `/dist/${isSSR ? 'ssr/' : ''}${
    hasdir ? `/${casename2}/${casename2}.web.bundle` : `${casename2}.web.bundle`
  }`;

  const lynxView = lynxViewTests(
    document.querySelector(viewTag) as LynxViewElement | undefined,
  );

  if (casename === 'api-inject-style-rules') {
    lynxView.injectStyleRules = [`.injected-style-rules{background:green}`];
  }
  if (casename === 'api-createLynxView-browserConfig') {
    lynxView.browserConfig = {
      pixelRatio: 1,
      pixelWidth: 1234,
      pixelHeight: 5678,
    };
  }
  lynxView.setAttribute('url', lynxTemplateUrl);
  lynxView.id = 'lynxview1';
  if (casename2) {
    lynxView.setAttribute('lynx-group-id', '2');
  }
  for (const name of ['lynx-group-id', 'lynx-group-scope']) {
    const value = searchParams.get(name);
    if (value) lynxView.setAttribute(name, value);
  }
  if (casename === 'api-nativemodules-call-delay') {
    setTimeout(() => {
      lynxView.onNativeModulesCall = (name, data, moduleName) => {
        if (name === 'getColor' && moduleName === 'CustomModule') {
          return data.color;
        }
        if (name === 'getColor' && moduleName === 'bridge') {
          return data.color;
        }
      };
    }, 2500);
  } else {
    lynxView.onNativeModulesCall = (name, data, moduleName) => {
      if (name === 'getColor' && moduleName === 'CustomModule') {
        return data.color;
      }
      if (name === 'getColor' && moduleName === 'bridge') {
        return data.color;
      }
    };
  }
  if (casename2) {
    const lynxView2 = lynxViewTests();
    lynxView2.id = 'lynxview2';
    lynxView2.setAttribute('url', lynxTemplateUrl2);
    lynxView2.setAttribute('lynx-group-id', '2');
  }
} else {
  console.error('cannot find casename');
}
if (resourceName) {
  const lynxView = lynxViewTests(
    document.querySelector(viewTag) as LynxViewElement | undefined,
  );
  lynxView.setAttribute('url', `/resources/${resourceName}`);
}

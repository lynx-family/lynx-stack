import * as vm from 'vm';
import { decodeTemplate } from './decode.js';
import {
  createElementAPI,
  type SSRBinding,
} from './elementAPIs/createElementAPI.js';
import type { Cloneable, InitI18nResources } from '../types/index.js';
import { createServerLynx } from './createServerLynx.js';
import { EngineMessageEventType } from '../constants.js';
import { LynxEngineContextImpl } from '../client/mainthread/LynxEngineContext.js';

export function executeTemplate(
  templateBuffer: Buffer,
  initData: Cloneable,
  globalProps: Cloneable,
  _initI18nResources: InitI18nResources,
  transformVW: boolean,
  transformVH: boolean,
  viewAttributes?: string,
  transformREM?: boolean,
  transformSP?: boolean,
): string | undefined {
  const result = decodeTemplate(
    templateBuffer,
    transformVW,
    transformVH,
    !!transformREM,
    !!transformSP,
  );
  const config = result.config;

  const binding: SSRBinding = { ssrResult: '' };
  const { globalThisAPIs: elementAPIs } = createElementAPI(
    binding,
    result.styleInfo,
    viewAttributes ?? '',
    {
      enableCSSSelector: config['enableCSSSelector'] === 'true',
      enableCSSInheritance: config['enableCSSInheritance'] === 'true',
      defaultOverflowVisible: config['defaultOverflowVisible'] === 'true',
      defaultDisplayLinear: config['defaultDisplayLinear'] !== 'false', // Default to true if not present or 'true'
      transformVW: transformVW,
      transformVH: transformVH,
      transformREM: !!transformREM,
      transformSP: !!transformSP,
    },
  );

  let renderFailure: { cause: unknown } | undefined;
  const engine = new LynxEngineContextImpl('ENGINECONTEXT', cause => {
    renderFailure ??= { cause };
  });
  const sandbox: Record<string, any> = {
    module: { exports: {} },
    exports: {},
    console: console,
    // Mock globals to match client environment if needed
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    lynx: createServerLynx(
      globalProps,
      result.customSections as unknown as Record<string, Cloneable>,
      engine,
    ),
    __OnLifecycleEvent: () => {},
    _ReportError: (err: Error) => {
      console.error(err);
    },
    ...elementAPIs,
    __QueryComponent: () => {
      return null;
    },
  };

  const context = vm.createContext(sandbox);

  // Style Info block removed as it is passed to createElementAPI

  // Lepus Code
  const rootCodeBuf = result.lepusCode['root'];
  if (rootCodeBuf) {
    const rootCode = new TextDecoder('utf-8').decode(rootCodeBuf);
    const isLazy = config['isLazy'] === 'true';

    const wrappedCode = `
        (function() { 
          "use strict"; 
          const navigator = undefined;
          const postMessage = undefined;
          const window = undefined; 
          ${isLazy ? 'module.exports =' : ''} 
          ${rootCode}
        })()
      `;

    vm.runInContext(wrappedCode, context, {
      filename: `root`,
    });
    const renderPageFunction = sandbox['renderPage'];
    const type = EngineMessageEventType.RenderPage;
    const useEngine = engine.hasEventListener(type);
    if (useEngine || typeof renderPageFunction === 'function') {
      const processData = sandbox['processData'];
      const processedData = (config['enableJSDataProcessor'] !== 'true'
          && config['enableJSDataProcessor'] !== true)
          && processData
        ? processData(initData)
        : initData;
      if (useEngine) {
        engine.dispatchEvent({ type, data: [processedData] });
        if (renderFailure) throw renderFailure.cause;
      } else {
        renderPageFunction(processedData);
      }
      elementAPIs.__FlushElementTree();
      return binding.ssrResult;
    }
  }

  return undefined;
}

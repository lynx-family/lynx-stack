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
  const decoder = new TextDecoder('utf-8');
  const isLazy = config['isLazy'] === 'true';
  let context: vm.Context;

  const runLepusChunk = (chunkName: string, codeBuf: Uint8Array) => {
    const code = decoder.decode(codeBuf);
    const wrappedCode = `
        (function() {
          "use strict";
          const navigator = undefined;
          const postMessage = undefined;
          const window = undefined;
          ${isLazy && chunkName === 'root' ? 'module.exports =' : ''}
          ${code}
        })()
      `;

    vm.runInContext(wrappedCode, context, {
      filename: chunkName,
    });
  };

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
    __LoadLepusChunk: (
      path: string,
      chunkConfig?: { dynamicComponentEntry?: string; chunkType?: number },
    ) => {
      if (
        typeof path !== 'string'
        || (chunkConfig?.dynamicComponentEntry
          && chunkConfig.dynamicComponentEntry !== '__Card__')
        || !Object.prototype.hasOwnProperty.call(result.lepusCode, path)
      ) {
        return false;
      }
      const codeBuf = result.lepusCode[path];
      if (!codeBuf) {
        return false;
      }
      const previousModule = sandbox['module'];
      const previousExports = sandbox['exports'];
      const nextExports = {};
      sandbox['module'] = { exports: nextExports };
      sandbox['exports'] = nextExports;
      try {
        runLepusChunk(path, codeBuf);
      } finally {
        // A nested load must return control to its caller's CommonJS module.
        sandbox['module'] = previousModule;
        sandbox['exports'] = previousExports;
      }
      return true;
    },
    ...elementAPIs,
    __QueryComponent: () => {
      return null;
    },
  };

  context = vm.createContext(sandbox);

  // Style Info block removed as it is passed to createElementAPI

  // Lepus Code
  const rootCodeBuf = result.lepusCode['root'];
  if (rootCodeBuf) {
    runLepusChunk('root', rootCodeBuf);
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

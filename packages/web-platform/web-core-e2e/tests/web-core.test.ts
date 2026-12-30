// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { test, expect } from '@lynx-js/playwright-fixtures';
import type { LynxViewElement } from '@lynx-js/web-core/client';
import type { Page, Worker } from '@playwright/test';

declare global {
  // eslint-disable-next-line no-var
  var runtime: any;
  // eslint-disable-next-line no-var
  var __lynx_worker_type: string;
}

const wait = async (ms: number) => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const goto = async (
  page: Page,
  resourceName: string = 'web-core.main-thread.json',
) => {
  await page.goto(`/?resourceName=${resourceName}`, {
    waitUntil: 'load',
  });
  await wait(500);
};

async function getBackgroundThreadWorker(
  page: Page,
): Promise<Worker> {
  await wait(100);
  for (const i of page.workers()) {
    const isActive = await i.evaluate(() => {
      return globalThis.runtime !== undefined
        && globalThis.__lynx_worker_type === 'background';
    });

    if (isActive) {
      return i;
    }
  }
  throw new Error('background thread worker not found');
}

test.describe('web core tests', () => {
  test('lynx.createIntersectionObserver observes Web elements', async ({ page }) => {
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const target = globalThis.runtime.__CreateView(0);
      globalThis.runtime.__SetID(target, 'intersection-target');
      globalThis.runtime.__SetInlineStyles(
        target,
        'width: 100px; height: 80px;',
      );
      globalThis.runtime.__AppendElement(root, target);
      globalThis.runtime.__FlushElementTree();
    });
    const worker = await getBackgroundThreadWorker(page);

    const entry = await worker.evaluate(() => {
      return new Promise<{
        boundingClientRect: {
          bottom: number;
          left: number;
          right: number;
          top: number;
        };
        intersectionRatio: number;
        intersectionRect: {
          bottom: number;
          left: number;
          right: number;
          top: number;
        };
        isIntersecting: boolean;
        observerId: string;
        relativeRect: {
          bottom: number;
          left: number;
          right: number;
          top: number;
        };
        time: number;
      }>((resolve) => {
        const observer = globalThis.runtime.lynx.createIntersectionObserver(
          { componentId: '' },
          { initialRatio: -1, thresholds: [0] },
        );
        observer.relativeToViewport();
        observer.observe('#intersection-target', (result: unknown) => {
          observer.disconnect();
          resolve(result);
        });
      });
    });

    expect(entry.isIntersecting).toBe(true);
    expect(entry.intersectionRatio).toBe(1);
    expect(entry.observerId).toBe('intersection-target');
    expect(entry.time).toBe(0);
    expect(entry.boundingClientRect.right - entry.boundingClientRect.left)
      .toBe(100);
    expect(entry.boundingClientRect.bottom - entry.boundingClientRect.top)
      .toBe(80);
    expect(entry.intersectionRect).toEqual(entry.boundingClientRect);
    expect(entry.relativeRect.right).toBeGreaterThan(
      entry.boundingClientRect.right,
    );
    expect(entry.relativeRect.bottom).toBeGreaterThanOrEqual(
      entry.boundingClientRect.bottom,
    );
  });

  test('lynx.createIntersectionObserver leaves exact thresholds upward', async ({ page }) => {
    await goto(page);
    await page.evaluate(() => {
      const pageElement = globalThis.runtime.__CreatePage('0', '0', {});
      const root = globalThis.runtime.__CreateView(0);
      globalThis.runtime.__SetID(root, 'intersection-root');
      globalThis.runtime.__SetInlineStyles(
        root,
        'position: relative; width: 100px; height: 100px; overflow: hidden;',
      );
      const target = globalThis.runtime.__CreateView(0);
      globalThis.runtime.__SetID(target, 'intersection-threshold-target');
      globalThis.runtime.__SetInlineStyles(
        target,
        'position: absolute; left: 50px; width: 100px; height: 100px;',
      );
      globalThis.runtime.__AppendElement(root, target);
      globalThis.runtime.__AppendElement(pageElement, root);
      globalThis.runtime.__FlushElementTree();
    });
    const worker = await getBackgroundThreadWorker(page);

    const firstEntry = await worker.evaluate(() => {
      return new Promise<{ intersectionRatio: number }>((resolve) => {
        const workerGlobal = globalThis as any;
        workerGlobal.__thresholdEntries = [];
        const observer = globalThis.runtime.lynx.createIntersectionObserver(
          { componentId: '' },
          { initialRatio: -1, thresholds: [0.5] },
        );
        workerGlobal.__thresholdObserver = observer;
        observer.relativeTo('#intersection-root');
        observer.observe(
          '#intersection-threshold-target',
          (result: { intersectionRatio: number }) => {
            workerGlobal.__thresholdEntries.push(result);
            if (workerGlobal.__thresholdEntries.length === 1) resolve(result);
          },
        );
      });
    });
    expect(firstEntry.intersectionRatio).toBeCloseTo(0.5);

    await page.evaluate(() => {
      const target = document.querySelector('lynx-view')!.shadowRoot!
        .querySelector<HTMLElement>('#intersection-threshold-target')!;
      target.style.left = '40px';
    });
    await expect.poll(() =>
      worker.evaluate(() => (globalThis as any).__thresholdEntries.length)
    ).toBeGreaterThanOrEqual(2);
    const secondEntry = await worker.evaluate(() => {
      const workerGlobal = globalThis as any;
      workerGlobal.__thresholdObserver.disconnect();
      return workerGlobal.__thresholdEntries[1] as {
        intersectionRatio: number;
      };
    });
    expect(secondEntry.intersectionRatio).toBeCloseTo(0.6);
  });

  test('selectComponent', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      const component = globalThis.runtime.__CreateComponent(
        '1',
        '0-13826000',
        '0',
        '',
        '',
        '',
        {},
        {},
      );
      globalThis.runtime.__AddClass(component, 'wrapper');
      globalThis.runtime.__AppendElement(element, component);
      globalThis.runtime.__FlushElementTree();
    });
    await wait(200);
    const backWorker = await getBackgroundThreadWorker(page);
    const isSuccess = await backWorker.evaluate(() => {
      return new Promise(resolve => {
        globalThis.runtime.lynx.getNativeApp().selectComponent(
          'card',
          '.wrapper',
          true,
          (ids: unknown) => {
            if (Array.isArray(ids) && ids[0] === '0-13826000') {
              resolve(true);
            }
          },
        );
      });
    });
    await wait(1000);
    expect(isSuccess).toBeTruthy();
  });
  test('__AddClass when enableCSSSelector is false calls update_css_og_style', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');

    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    page.on('pageerror', err => console.log('PAGE ERROR:', err.message));

    await goto(page, 'web-core.disable-css-selector.json');

    const result = await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);

      const component = globalThis.runtime.__CreateComponent(
        0,
        '0-1234',
        0,
        '__Card__',
        '',
        '',
        {},
        {},
      );
      globalThis.runtime.__AppendElement(element, component);

      const node = globalThis.runtime.__CreateView(
        globalThis.runtime.__GetElementUniqueID(component),
      );
      globalThis.runtime.__AppendElement(component, node);

      globalThis.runtime.__FlushElementTree();

      globalThis.runtime.__AddClass(node, 'my-class');
      globalThis.runtime.__FlushElementTree();

      return {
        color: window.getComputedStyle(node).color,
        fontSize: window.getComputedStyle(node).fontSize,
        classes: globalThis.runtime.__GetClasses(node),
      };
    });

    console.log('RESULT::', result);
    expect(result.classes).toContain('my-class');
    expect(result.color).toBe('rgb(0, 0, 255)'); // 'blue'
    expect(result.fontSize).toBe('16px');
  });

  test('lynx.requireModuleAsync', async ({ page, browserName }) => {
    test.skip(
      browserName === 'firefox',
      'firefox flaky',
    );
    await goto(page);
    const worker = await getBackgroundThreadWorker(page);
    const importedValue = await worker!.evaluate(async () => {
      const { promise, resolve } = Promise.withResolvers<string>();
      globalThis.runtime.lynx.requireModuleAsync(
        'manifest-chunk.js',
        (_: unknown, exports: string) => {
          resolve(exports);
        },
      );
      return promise;
    });
    expect(importedValue).toBe('hello');
  });
  test('lynx.requireModuleAsync-2', async ({ page, browserName }) => {
    test.skip(
      browserName === 'firefox',
      'firefox flaky',
    );
    await goto(page);
    const worker = await getBackgroundThreadWorker(page);
    const [hello, world] = await worker!.evaluate(async () => {
      const chunk1 = Promise.withResolvers<string>();
      const chunk2 = Promise.withResolvers<string>();
      globalThis.runtime.lynx.requireModuleAsync(
        'manifest-chunk.js',
        (_: unknown, exports: string) => {
          chunk1.resolve(exports);
        },
      );
      globalThis.runtime.lynx.requireModuleAsync(
        'manifest-chunk2.js',
        (_: unknown, exports: string) => {
          chunk2.resolve(exports);
        },
      );
      return Promise.all([chunk1.promise, chunk2.promise]);
    });
    expect(hello).toBe('hello');
    expect(world).toBe('world');
  });
  test('lynx.requireModule+sync', async ({ page, browserName }) => {
    test.skip(
      browserName === 'firefox',
      'firefox flaky',
    );
    await goto(page);

    const worker = await getBackgroundThreadWorker(page);
    const [hello, world] = await worker!.evaluate(async () => {
      const chunk1 = Promise.withResolvers<string>();
      const chunk2 = Promise.withResolvers<string>();
      globalThis.runtime.lynx.requireModuleAsync(
        'manifest-chunk.js',
        (_: unknown, exports: string) => {
          chunk1.resolve(exports);
        },
      );
      chunk2.resolve(
        globalThis.runtime.lynx.requireModule('manifest-chunk2.js'),
      );
      return Promise.all([chunk1.promise, chunk2.promise]);
    });
    expect(hello).toBe('hello');
    expect(world).toBe('world');
  });

  test('loadLepusChunk', async ({ page, browserName }) => {
    await goto(page);

    const [success, fail] = await page.evaluate(async () => {
      return [
        globalThis.runtime.__LoadLepusChunk('manifest-chunk2.js'),
        globalThis.runtime.__LoadLepusChunk('manifest-chunk8.js'),
      ];
    });
    expect(success).toBe(true);
    expect(fail).toBe(false);
  });

  test('__QueryComponent without processEvalResult', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await page.evaluate(() => {
      delete (globalThis as any).runtime.processEvalResult;
    });

    const evalResult = await page.evaluate(async () => {
      return new Promise((resolve) => {
        globalThis.addEventListener('unhandledrejection', (e) => {
          resolve({ error: e.reason?.message ?? String(e.reason) });
        });
        globalThis.runtime.__QueryComponent(
          '/resources/mock-component.json',
          (res: any) => {
            resolve(res);
          },
        );
      });
    });

    expect(evalResult).toMatchObject({
      code: 0,
    });
    expect((evalResult as any).data.url).toBe('/resources/mock-component.json');
    expect((evalResult as any).data.evalResult).toEqual({
      mockResult: 'MOCKED_EVAL_RESULT',
    });
  });

  test('__QueryComponent with processEvalResult', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await page.evaluate(() => {
      (globalThis as any).runtime.processEvalResult = (
        exports: any,
        url: string,
      ) => {
        return 'OVERRIDDEN_MOCKED_EVAL_RESULT';
      };
    });

    const evalResult = await page.evaluate(async () => {
      return new Promise((resolve) => {
        globalThis.addEventListener('unhandledrejection', (e) => {
          resolve({ error: e.reason?.message ?? String(e.reason) });
        });
        globalThis.runtime.__QueryComponent(
          '/resources/mock-component.json',
          (res: any) => {
            resolve(res);
          },
        );
      });
    });

    expect(evalResult).toMatchObject({
      code: 0,
    });
    expect((evalResult as any).data.evalResult).toBe(
      'OVERRIDDEN_MOCKED_EVAL_RESULT',
    );
  });

  test('api-enableJSDataProcessor disables processData', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox');
    await goto(page, 'web-core.enable-js-data-processor.json');

    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
    });

    const worker = await getBackgroundThreadWorker(page);

    await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as LynxViewElement;
      lynxView.updateData({ mock: 'data' });
    });

    await wait(300);

    const isProcessed = await worker.evaluate(() => {
      return (globalThis as any).__lastData?.processed === true;
    });

    // Because enableJSDataProcessor is true, the processData logic should NOT run
    // so if we pass some mock data, it should not have `.processed = true`!
    expect(isProcessed).toBeFalsy();
  });

  test('api-nativeApp-readScript', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(3000);
    const backWorker = await getBackgroundThreadWorker(page);
    const jsonContent = await backWorker.evaluate(() => {
      const nativeApp = globalThis.runtime.lynx.getNativeApp();
      return nativeApp.readScript('json');
    });
    await wait(100);
    expect(jsonContent).toBe('{}');
  });
  test('api-nativeApp-callLepusMethod-callback-receives-return-value', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    // Define a lepus method on the main-thread globalThis, like
    // `injectLepusMethods` in @lynx-js/react does for `getUniqueIdListBySnapshotId`.
    await page.evaluate(() => {
      globalThis.runtime.callLepusMethodE2EEcho = (data: { value: number }) => {
        return { doubled: data.value * 2 };
      };
    });

    const backWorker = await getBackgroundThreadWorker(page);
    const ret = await backWorker.evaluate(() => {
      return new Promise((resolve) => {
        globalThis.runtime.lynx.getNativeApp().callLepusMethod(
          'callLepusMethodE2EEcho',
          { value: 21 },
          (ret: unknown) => resolve(ret),
        );
      });
    });
    expect(ret).toEqual({ doubled: 42 });
  });
  test('registerDataProcessor-as-global-var-update', async ({ page, browserName }) => {
    await goto(page);
    const registerDataProcessor = await page.evaluate(() => {
      return globalThis.runtime.registerDataProcessor;
    });
    expect(registerDataProcessor).toBe('pass');
  });

  test('createJSObjectDestructionObserver', async ({ page, browserName }) => {
    test.skip(); // https://github.com/microsoft/playwright/issues/34774
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    const backgroundWorker = await getBackgroundThreadWorker(page);
    const ret = await backgroundWorker!.evaluate(async () => {
      const { promise, resolve } = Promise.withResolvers<string>();
      let arrayCollected = false;
      let obj = globalThis.runtime.lynx.getNativeApp()
        .createJSObjectDestructionObserver(
          () => {
            arrayCollected = true;
            resolve('destructionObserver');
          },
        );
      obj = null;

      let counter = 0;
      (function allocateMemory() {
        // Allocate 50000 functions — a lot of memory!
        Array.from({ length: 50000 }, () => () => {});
        if (counter > 5000 || arrayCollected) return;
        counter++;
        // Use setTimeout to make each allocateMemory a different job
        setTimeout(allocateMemory);
      })();

      setTimeout(() => {
        let counter2 = 0;
        (function allocateMemory() {
          // Allocate 50000 functions — a lot of memory!
          Array.from({ length: 50000 }, () => () => {});
          if (counter2 > 5000 || arrayCollected) return;
          counter2++;
          // Use setTimeout to make each allocateMemory a different job
          setTimeout(allocateMemory);
        })();
      }, 3000);

      return promise;
    });
    expect(ret).toBe('destructionObserver');
  });

  test('api-onNapiModulesCall-func', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(3000);
    const backWorker = await getBackgroundThreadWorker(page);
    let successCallback = false;
    let successCallback2 = false;
    await page.on('console', async (message) => {
      if (message.text().includes('green')) {
        successCallback = true;
      }
      if (message.text().includes('LYNX-VIEW')) {
        successCallback2 = true;
      }
    });
    await backWorker.evaluate(() => {
      const nativeApp = globalThis.runtime.lynx.getNativeApp();
      // @ts-expect-error
      const colorStarter = globalThis[`napiLoaderOnRT${nativeApp.id}`].load(
        'color_environment',
      );
      colorStarter.getColor();
    });
    await wait(100);
    expect(successCallback).toBeTruthy();
    expect(successCallback2).toBeTruthy();
  });
  test('api-onNapiModulesCall-class', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(3000);
    const backWorker = await getBackgroundThreadWorker(page);
    let successCallback = false;
    let successCallback2 = false;
    await page.on('console', async (message) => {
      if (message.text().includes('green')) {
        successCallback = true;
      }
      if (message.text().includes('LYNX-VIEW')) {
        successCallback2 = true;
      }
    });
    await backWorker.evaluate(() => {
      const nativeApp = globalThis.runtime.lynx.getNativeApp();
      // @ts-expect-error
      const colorStarter = globalThis[`napiLoaderOnRT${nativeApp.id}`].load(
        'color_environment',
      );
      const engine = new colorStarter.ColorEngine();
      engine.getColor();
    });
    await wait(500);
    expect(successCallback).toBeTruthy();
    expect(successCallback2).toBeTruthy();
  });
  test('api-onNapiModulesCall-dispatchNapiModules', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);
    await wait(200);

    await wait(3000);
    const backWorker = await getBackgroundThreadWorker(page);
    let successDispatchNapiModule = false;
    await page.on('console', async (message) => {
      if (message.text() === 'bts:lynx-view') {
        successDispatchNapiModule = true;
      }
    });
    await backWorker.evaluate(() => {
      const nativeApp = globalThis.runtime.lynx.getNativeApp();
      const eventMethod = (globalThis as any)[`napiLoaderOnRT${nativeApp.id}`]
        .load(
          'event_method',
        );
      eventMethod.bindEvent();
    });
    await wait(1000);
    await page.evaluate(() => {
      (document.querySelector('lynx-view') as HTMLElement)?.click();
    });
    await wait(1000);
    expect(successDispatchNapiModule).toBeTruthy();
  });
  test('api-i18n-resources-translation', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);
    const success = await page.evaluate(() => {
      if (
        JSON.stringify(globalThis.runtime._I18nResourceTranslation({
          locale: 'en',
          channel: '1',
          fallback_url: '',
        })) === '{"hello":"hello","lynx":"lynx web platform1"}'
      ) {
        return true;
      }
    });
    await wait(2000);
    expect(success).toBeTruthy();
  });
  test('event-i18n-resources-missed', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);
    let success = false;
    await page.evaluate(() => {
      (document.querySelector('lynx-view') as LynxViewElement).addEventListener(
        'i18nResourceMissed',
        (event) => {
          // @ts-expect-error
          if (event.detail.channel === '2') {
            success = true;
          }
        },
      );
    });
    await page.evaluate(() => {
      globalThis.runtime._I18nResourceTranslation({
        locale: 'en',
        channel: '2',
        fallback_url: '',
      });
    });
    await wait(500);
    success = await page.evaluate<boolean>(() => {
      return success;
    });
    expect(success).toBeTruthy();
  });
  test('api-update-i18n-resources', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);
    const first = await page.evaluate(() => {
      if (
        globalThis.runtime._I18nResourceTranslation({
          locale: 'en',
          channel: '2',
          fallback_url: '',
        }) === undefined
      ) {
        return true;
      }
    });
    await wait(500);
    await page.evaluate(() => {
      (document.querySelector('lynx-view') as any)?.updateI18nResources([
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
        {
          options: {
            locale: 'en',
            channel: '2',
            fallback_url: '',
          },
          resource: {
            hello: 'hello',
            lynx: 'lynx web platform2',
          },
        },
      ], {
        locale: 'en',
        channel: '2',
        fallback_url: '',
      });
    });
    await wait(500);
    const second = await page.evaluate(() => {
      if (
        JSON.stringify(globalThis.runtime._I18nResourceTranslation({
          locale: 'en',
          channel: '2',
          fallback_url: '',
        })) === '{"hello":"hello","lynx":"lynx web platform2"}'
      ) {
        return true;
      }
    });
    await wait(500);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
  });
  test('lynx.getI18nResource reads the selected translation at entry and on update', async ({ page }) => {
    await page.route('**/resources/web-core.main-thread.json', async route => {
      const response = await route.fetch();
      const fixture = await response.json();
      fixture.lepusCode.root += `
        _I18nResourceTranslation({ locale: 'en', channel: '1', fallback_url: '' });
      `;
      fixture.manifest['/app-service.js'] += `;
        globalThis.runtime.initialResource = lynx.getI18nResource();
        globalThis.runtime.readyResources = [];
        lynx.getJSModule('GlobalEventEmitter').addListener('onI18nResourceReady', () => {
          globalThis.runtime.readyResources.push(lynx.getI18nResource());
        });
      `;
      await route.fulfill({ json: fixture });
    });
    await goto(page);
    const worker = await getBackgroundThreadWorker(page);
    const initial = await worker.evaluate(() =>
      globalThis.runtime.initialResource
    );
    expect(JSON.parse(initial)).toEqual({
      hello: 'hello',
      lynx: 'lynx web platform1',
    });
    await page.evaluate(() => {
      const view = document.querySelector('lynx-view') as LynxViewElement;
      const options = { locale: 'en', channel: '1', fallback_url: '' };
      view.updateI18nResources(
        [{ options, resource: { hello: '你好' } }],
        options,
      );
    });
    await expect.poll(() =>
      worker.evaluate(() => globalThis.runtime.readyResources)
    )
      .toEqual([initial, '{"hello":"你好"}']);
  });
  test('api-get-i18n-resource-by-mts', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(500);
    const backWorker = await getBackgroundThreadWorker(page);
    expect(
      await backWorker.evaluate(() =>
        globalThis.runtime.lynx.getI18nResource()
      ),
    )
      .toBe('');
    const first = await backWorker?.evaluate(() =>
      globalThis.runtime.lynx.getNativeLynx().getI18nResource() === undefined
    );
    await wait(500);
    await page.evaluate(() => {
      globalThis.runtime._I18nResourceTranslation({
        locale: 'en',
        channel: '1',
        fallback_url: '',
      });
    });
    const second = await backWorker?.evaluate(() =>
      JSON.stringify(globalThis.runtime.lynx.getNativeLynx().getI18nResource())
        === '{"hello":"hello","lynx":"lynx web platform1"}'
    );
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
  });
  test('api-get-i18n-resource-by-lynx-update', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(500);
    const backWorker = await getBackgroundThreadWorker(page);
    const first = await backWorker?.evaluate(() =>
      globalThis.runtime.lynx.getNativeLynx().getI18nResource() === undefined
    );
    await wait(500);
    await page.evaluate(() => {
      (document.querySelector('lynx-view') as any)?.updateI18nResources([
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
        {
          options: {
            locale: 'en',
            channel: '2',
            fallback_url: '',
          },
          resource: {
            hello: 'hello',
            lynx: 'lynx web platform2',
          },
        },
      ], {
        locale: 'en',
        channel: '2',
        fallback_url: '',
      });
    });
    await wait(500);
    const second = await backWorker?.evaluate(() =>
      JSON.stringify(globalThis.runtime.lynx.getNativeLynx().getI18nResource())
        === '{"hello":"hello","lynx":"lynx web platform2"}'
    );
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
  });
  test('api-onI18nResourceReady-by-mts', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(500);
    let success = false;
    await page.on('console', async (message) => {
      if (message.text() === 'onI18nResourceReady') {
        success = true;
      }
    });
    const backWorker = await getBackgroundThreadWorker(page);
    await backWorker?.evaluate(() => {
      globalThis.runtime.GlobalEventEmitter.addListener(
        'onI18nResourceReady',
        () => {
          console.log('onI18nResourceReady');
        },
      );
    });
    await wait(500);
    await page.evaluate(() => {
      globalThis.runtime._I18nResourceTranslation({
        locale: 'en',
        channel: '1',
        fallback_url: '',
      });
    });
    await wait(500);
    expect(success).toBeTruthy();
  });
  test('api-onI18nResourceReady-by-lynx-update', async ({ page, browserName }) => {
    // firefox dose not support this.
    test.skip(browserName === 'firefox');
    await goto(page);

    await wait(500);
    let success = false;
    await page.on('console', async (message) => {
      if (message.text() === 'onI18nResourceReady') {
        success = true;
      }
    });
    const backWorker = await getBackgroundThreadWorker(page);
    await backWorker?.evaluate(() => {
      globalThis.runtime.GlobalEventEmitter.addListener(
        'onI18nResourceReady',
        () => {
          console.log('onI18nResourceReady');
        },
      );
    });
    await wait(500);
    await page.evaluate(() => {
      (document.querySelector('lynx-view') as any)?.updateI18nResources([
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
        {
          options: {
            locale: 'en',
            channel: '2',
            fallback_url: '',
          },
          resource: {
            hello: 'hello',
            lynx: 'lynx web platform2',
          },
        },
      ], {
        locale: 'en',
        channel: '2',
        fallback_url: '',
      });
    });
    await wait(500);
    expect(success).toBeTruthy();
  });
  test('__ElementAnimate START creates animation', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-1',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 1000, fillMode: 'forwards' },
      ]);
    });
    await wait(100);
    const animations = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      return el?.getAnimations().length ?? 0;
    });
    expect(animations).toBe(1);
  });

  test('__ElementAnimate PAUSE pauses animation', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-pause',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000 },
      ]);
      globalThis.runtime.__ElementAnimate(element, [
        2,
        /* PAUSE */ 'test-anim-pause',
      ]);
    });
    await wait(100);
    const playState = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      const anims = el?.getAnimations() ?? [];
      return anims[0]?.playState;
    });
    expect(playState).toBe('paused');
  });

  test('__ElementAnimate PLAY resumes paused animation', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-play',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000 },
      ]);
      globalThis.runtime.__ElementAnimate(element, [
        2,
        /* PAUSE */ 'test-anim-play',
      ]);
      globalThis.runtime.__ElementAnimate(element, [
        1,
        /* PLAY */ 'test-anim-play',
      ]);
    });
    await wait(100);
    const playState = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      const anims = el?.getAnimations() ?? [];
      return anims[0]?.playState;
    });
    expect(playState).toBe('running');
  });

  test('__ElementAnimate CANCEL removes animation', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-cancel',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000, fillMode: 'forwards' },
      ]);
      globalThis.runtime.__ElementAnimate(element, [
        3,
        /* CANCEL */ 'test-anim-cancel',
      ]);
    });
    await wait(100);
    const animations = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      return el?.getAnimations().length ?? 0;
    });
    expect(animations).toBe(0);
  });

  test('__ElementAnimate FINISH finishes animation', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-finish',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000, fillMode: 'forwards' },
      ]);
      globalThis.runtime.__ElementAnimate(element, [
        4,
        /* FINISH */ 'test-anim-finish',
      ]);
    });
    await wait(100);
    const playState = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      const anims = el?.getAnimations() ?? [];
      return anims[0]?.playState;
    });
    expect(playState).toBe('finished');
  });

  test('__ElementAnimate START replaces existing animation with same name', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      // Start first animation
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-replace',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000, fillMode: 'forwards' },
      ]);
      // Start second animation with same name — should cancel the first
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-replace',
        [{ transform: 'translateX(0px)' }, { transform: 'translateX(100px)' }],
        { duration: 5000, fillMode: 'forwards' },
      ]);
    });
    await wait(100);
    const animations = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      return el?.getAnimations().length ?? 0;
    });
    // Only 1 animation should remain (the replaced one was cancelled)
    expect(animations).toBe(1);
  });

  test('__ElementAnimate FINISH replaces existing animation with same name', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const element = globalThis.runtime.__CreateElement('view', '0', {});
      globalThis.runtime.__AppendElement(root, element);
      globalThis.runtime.__FlushElementTree();
      // Start first animation
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-replace-finish',
        [{ opacity: '0' }, { opacity: '1' }],
        { duration: 5000 },
      ]);
      // Finish the animation
      globalThis.runtime.__ElementAnimate(element, [
        4, /* FINISH */
        'test-anim-replace-finish',
      ]);
      // Start second animation with same name - should override the FINISH state
      globalThis.runtime.__ElementAnimate(element, [
        0, /* START */
        'test-anim-replace-finish',
        [{ opacity: '1' }, { opacity: '0.5' }],
        { duration: 5000, fillMode: 'forwards' },
      ]);
    });
    await wait(100);
    const playState = await page.evaluate(() => {
      const lynxView = document.querySelector('lynx-view') as any;
      const root = lynxView?.shadowRoot ?? lynxView;
      const el = root?.querySelector('x-view');
      const anims = el?.getAnimations() ?? [];
      return anims[0]?.playState;
    });
    // The second animation is running, so playState should be 'running'
    expect(playState).toBe('running');
  });

  test('api-triggerComponentEvent dispatches CustomEvent on component', async ({ page, browserName }) => {
    test.skip(browserName === 'firefox');
    await goto(page);
    await page.evaluate(() => {
      const root = globalThis.runtime.__CreatePage('0', '0', {});
      const component = globalThis.runtime.__CreateComponent(
        '1',
        'my-test-comp',
        '0',
        '',
        '',
        '',
        {},
        {},
      );
      globalThis.runtime.__AppendElement(root, component);
      globalThis.runtime.__FlushElementTree();

      (window as any).__eventReceived = null;
      window.addEventListener('my-custom-event', (e: Event) => {
        const ce = e as CustomEvent;
        (window as any).__eventReceived = {
          type: ce.type,
          detail: ce.detail,
          bubbles: ce.bubbles,
          composed: ce.composed,
        };
      });
    });

    await wait(200);
    const backWorker = await getBackgroundThreadWorker(page);
    await backWorker.evaluate(() => {
      globalThis.runtime.lynx.getNativeApp().triggerComponentEvent(
        'my-custom-event',
        {
          componentId: 'my-test-comp',
          eventOption: { bubbles: true, composed: true },
          eventDetail: { foo: 'bar' },
        },
      );
    });

    await wait(500);
    const result = await page.evaluate(() => {
      return (window as any).__eventReceived;
    });

    expect(result).not.toBeNull();
    expect(result.type).toBe('my-custom-event');
    expect(result.detail).toEqual({ foo: 'bar' });
    expect(result.bubbles).toBe(true);
    expect(result.composed).toBe(true);
  });

  test('source-map-release', async ({ page, browserName }) => {
    // firefox not support
    test.skip(browserName === 'firefox');
    await goto(page);

    const backWorker = await getBackgroundThreadWorker(page);
    const isSuccess = await backWorker.evaluate(() => {
      return new Promise(resolve => {
        globalThis.runtime.lynx.getNativeApp().__SetSourceMapRelease({
          message: 'd73160119ef7e77776246caca2a7b98e',
        });
        resolve(
          globalThis.runtime.lynx.getNativeApp().__GetSourceMapRelease()
            === 'd73160119ef7e77776246caca2a7b98e',
        );
      });
    });
    await wait(1000);
    expect(isSuccess).toBeTruthy();
  });

  test('should not throw error when removed immediately after connected', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (err) => {
      errors.push(err);
    });

    await goto(page);

    // Evaluate in browser context
    await page.evaluate(async () => {
      // Verify DOM behavior assumption
      const div = document.createElement('div');
      const shadow = div.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      shadow.appendChild(style);
      document.body.appendChild(div);
      if (!style.sheet) throw new Error('Sheet should exist when connected');

      document.body.removeChild(div);
      if (style.sheet) {
        throw new Error('Sheet should be null when disconnected');
      }

      // Create a new lynx-view
      const view = document.createElement('lynx-view');
      // Connect it
      document.body.appendChild(view);
      // Immediately disconnect it
      document.body.removeChild(view);

      // Wait a bit to ensure microtasks run
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(errors.length).toBe(0);
  });
});

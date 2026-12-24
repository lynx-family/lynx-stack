// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import { beforeEach, describe, expect, rstest, test } from '@rstest/core';
import { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import type { DecodedTemplate } from '../ts/types/DecodedTemplate.js';
import type { PageConfig } from '../ts/types/PageConfig.js';

const entryUrl = 'http://localhost/entry.web.bundle';
const externalUrl = 'http://localhost/external.web.bundle';
const lazyUrl = 'http://localhost/lazy.web.bundle';
const bundles: Record<string, DecodedTemplate> = {
  [entryUrl]: { backgroundCode: { '/app-service.js': 'blob:entry' } },
  [externalUrl]: { backgroundCode: { '/shared.js': 'blob:shared' } },
  [lazyUrl]: { backgroundCode: { '/app-service.js': 'blob:lazy' } },
};

describe('background runtime startup', () => {
  let instance: LynxViewInstance;
  const updateBTSChunk = rstest.fn<
    LynxViewInstance['backgroundThread']['updateBTSChunk']
  >();
  const startBTS = rstest.fn();

  beforeEach(() => {
    updateBTSChunk.mockReset().mockResolvedValue(undefined);
    startBTS.mockReset();
    // Exercise the real callback without creating a Worker or WASM context.
    instance = Object.create(LynxViewInstance.prototype) as LynxViewInstance;
    Object.assign(instance, {
      templateUrl: entryUrl,
      backgroundThread: { updateBTSChunk, startBTS },
    });
  });

  test.each([[externalUrl, true], [lazyUrl, false]] as const)(
    'registers %s without starting the entry runtime early',
    async (url, isExternalBundle) => {
      await instance.onBTSScriptsLoaded(url, isExternalBundle, bundles[url]!);

      expect(updateBTSChunk).toHaveBeenCalledWith(
        url,
        bundles[url]!.backgroundCode,
        isExternalBundle,
        url,
      );
      expect(startBTS).not.toHaveBeenCalled();

      await instance.onBTSScriptsLoaded(entryUrl, false, bundles[entryUrl]!);

      expect(updateBTSChunk).toHaveBeenCalledWith(
        entryUrl,
        bundles[entryUrl]!.backgroundCode,
        false,
        entryUrl,
      );
      expect(startBTS).toHaveBeenCalledTimes(1);
    },
  );

  test('waits for the Worker to acknowledge entry script registration', async () => {
    const registration = Promise.withResolvers<void>();
    updateBTSChunk.mockImplementation((url) =>
      url === entryUrl ? registration.promise : Promise.resolve()
    );

    const entryLoaded = instance.onBTSScriptsLoaded(
      entryUrl,
      false,
      bundles[entryUrl]!,
    );
    await instance.onBTSScriptsLoaded(externalUrl, true, bundles[externalUrl]!);
    expect(updateBTSChunk).toHaveBeenCalledWith(
      entryUrl,
      bundles[entryUrl]!.backgroundCode,
      false,
      entryUrl,
    );
    expect(startBTS).not.toHaveBeenCalled();

    registration.resolve();
    await entryLoaded;
    expect(startBTS).toHaveBeenCalledTimes(1);

    await instance.onBTSScriptsLoaded(lazyUrl, false, bundles[lazyUrl]!);
    expect(updateBTSChunk).toHaveBeenCalledWith(
      lazyUrl,
      bundles[lazyUrl]!.backgroundCode,
      false,
      lazyUrl,
    );
    expect(startBTS).toHaveBeenCalledTimes(1);
  });

  test.each(
    [
      { isExternalBundle: true, isLazy: 'false' },
      { isExternalBundle: false, isLazy: 'true' },
    ] as const,
  )(
    'does not start for a runtime-loaded variant of the entry URL: $isExternalBundle/$isLazy',
    async ({ isExternalBundle, isLazy }) => {
      const bundle = {
        backgroundCode: { '/background': 'blob:runtime-loaded' },
        config: { isLazy } as PageConfig,
      };
      await instance.onBTSScriptsLoaded(entryUrl, isExternalBundle, bundle);

      expect(updateBTSChunk).toHaveBeenCalledWith(
        entryUrl,
        bundle.backgroundCode,
        isExternalBundle,
        entryUrl,
      );
      expect(startBTS).not.toHaveBeenCalled();

      await instance.onBTSScriptsLoaded(entryUrl, false, bundles[entryUrl]!);
      expect(startBTS).toHaveBeenCalledTimes(1);
    },
  );

  test('does not start when entry script registration fails', async () => {
    const error = new Error('Script registration failed');
    updateBTSChunk.mockRejectedValueOnce(error);

    await expect(
      instance.onBTSScriptsLoaded(entryUrl, false, bundles[entryUrl]!),
    )
      .rejects.toBe(error);
    await instance.onBTSScriptsLoaded(externalUrl, true, bundles[externalUrl]!);

    expect(startBTS).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    'preserves the fetched source URL after page navigation and replay (external: %s)',
    async isExternalBundle => {
      const url = './remote.web.bundle';
      const sourceURL = 'https://example.com/app/remote.web.bundle';
      const backgroundCode = { '/background': 'blob:remote' };
      const bundle = { backgroundCode, sourceURL };
      const pageLocation = new URL(
        'https://example.com/after-fetch/index.html',
      );
      rstest.stubGlobal('location', pageLocation);
      try {
        await instance.onBTSScriptsLoaded(url, isExternalBundle, bundle);
        pageLocation.pathname = '/cached-replay/index.html';
        await instance.onBTSScriptsLoaded(url, isExternalBundle, bundle);
        expect(updateBTSChunk.mock.calls).toEqual([
          [url, backgroundCode, isExternalBundle, sourceURL],
          [url, backgroundCode, isExternalBundle, sourceURL],
        ]);
      } finally {
        rstest.unstubAllGlobals();
      }
    },
  );

  test.each([false, true])(
    'resolves background execution URLs against the page (external: %s)',
    async isExternalBundle => {
      const url = './remote.web.bundle';
      const backgroundCode = { '/background': 'blob:remote' };
      rstest.stubGlobal(
        'location',
        new URL('https://example.com/app/index.html'),
      );
      try {
        await instance.onBTSScriptsLoaded(url, isExternalBundle, {
          backgroundCode,
        });
        expect(updateBTSChunk).toHaveBeenCalledWith(
          url,
          backgroundCode,
          isExternalBundle,
          'https://example.com/app/remote.web.bundle',
        );
        expect(startBTS).not.toHaveBeenCalled();
      } finally {
        rstest.unstubAllGlobals();
      }
    },
  );
});

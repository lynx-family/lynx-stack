// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@lynx-js/playwright-fixtures';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_DIR = path.resolve(
  CURRENT_DIR,
  '../../../../examples/react-ssr-lynxml',
);
const SERVER_ENTRY = path.join(EXAMPLE_DIR, 'dist/server/server/index.js');

interface StartedServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

async function startHonoServer(): Promise<StartedServer> {
  const child: ChildProcess = spawn(
    process.execPath,
    ['--conditions=lynx-server', SERVER_ENTRY],
    {
      cwd: EXAMPLE_DIR,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const baseUrl = await new Promise<string>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for Hono SSR server.\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    }, 15_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      const match = /HONO_SSR_READY\s+(http:\/\/[^\s]+)/.exec(stdout);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Hono SSR server exited early with code ${code}.\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    });
  });

  return {
    baseUrl,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
      });
    },
  };
}

test.describe('ReactLynx SSR with Hono server on Lynx for Web', () => {
  let server: StartedServer;

  test.beforeAll(async () => {
    server = await startHonoServer();
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('runs main-thread events before BTS render and preserves the ref on takeover', async ({ page }) => {
    await page.goto(server.baseUrl + '/?deferBts=1');
    const hero = page.locator('.hero');
    const counter = page.locator('#counter-value');
    await expect(hero).toHaveAttribute('data-lynx-mts', /^1:/);
    await expect(hero).toHaveAttribute('has-react-ref', /.+/);
    await hero.click();
    await expect(hero).toHaveAttribute('data-taps', '1');
    await page.locator('#increment-btn').click();
    await expect(counter).toHaveText('Count: 0');
    await expect.poll(async () => {
      await page.locator('lynx-view').evaluate(el => {
        (el as HTMLElement & {
          sendGlobalEvent(name: string, args: unknown[]): void;
        })
          .sendGlobalEvent('startBts', []);
      });
      await page.locator('#increment-btn').click();
      return counter.textContent();
    }).not.toBe('Count: 0');
    await hero.click();
    await expect(hero).toHaveAttribute('data-taps', '2');
  });

  test('hydrates existing SSR Declarative Shadow DOM in place from BTS SnapshotInstance tree without recreating DOM nodes', async ({ page }) => {
    let releaseClientBundle!: () => void;
    let clientBundleRequested!: () => void;
    const bundleRequestedPromise = new Promise<void>((resolve) => {
      clientBundleRequested = resolve;
    });
    const bundleGatePromise = new Promise<void>((resolve) => {
      releaseClientBundle = resolve;
    });

    await page.route('**/main.web.bundle', async (route) => {
      clientBundleRequested();
      await bundleGatePromise;
      await route.continue();
    });

    await page.goto(
      `${server.baseUrl}/?title=Hello%20Hono%20SSR&count=5`,
      { waitUntil: 'domcontentloaded' },
    );

    // Phase 1: Verify SSR DSD first paint BEFORE /main.web.bundle finishes loading.
    await expect(page.locator('#headline')).toHaveText('Hello Hono SSR');
    await expect(page.locator('#counter-value')).toHaveText('Count: 5');
    await expect(page.locator('#ssr-page')).toHaveCSS(
      'background-color',
      'rgb(244, 246, 251)',
    );
    await expect(page.locator('#feed-list .card')).toHaveCount(3);

    await expect(page.locator('.shell')).toHaveAttribute(
      'data-lynx-snapshot',
      /^__snapshot_\w+$/,
    );
    await expect(page.locator('#headline')).toHaveAttribute(
      'data-lynx-part',
      '3',
    );
    await expect(page.locator('.card-tag').first()).toHaveAttribute(
      'data-lynx-part',
      '3',
    );
    await expect(page.locator('#increment-btn')).toHaveText('+1');

    // Record exact SSR DOM node references before client bundle hydrates.
    await page.evaluate(() => {
      const shadow = document.querySelector('#reactlynx-ssr-view')?.shadowRoot;
      const store = window as unknown as Record<string, unknown>;
      store['__ssrPageEl'] = shadow?.querySelector('[part="page"]');
      store['__ssrHeadlineEl'] = shadow?.querySelector('#headline');
      store['__ssrCounterEl'] = shadow?.querySelector('#counter-value');
      store['__ssrBtnEl'] = shadow?.querySelector('#increment-btn');
      store['__ssrFirstCardEl'] = shadow?.querySelector('#feed-list .card');
    });

    // Wait until <lynx-view> requests the client bundle, then verify the SSR
    // host did NOT flash to `display: none` while waiting for the bundle.
    await bundleRequestedPromise;
    await expect(page.locator('#reactlynx-ssr-view')).toHaveCSS(
      'display',
      'flex',
    );
    await expect(page.locator('#headline')).toBeVisible();
    releaseClientBundle();

    // Phase 2: Wait until BTS -> MTS hydration attaches bindtap and makes button interactive.
    await expect
      .poll(async () => {
        await page.locator('#increment-btn').click();
        const text = await page.locator('#counter-value').textContent();
        const value = Number.parseInt(text?.replace('Count: ', '') ?? '0', 10);
        return value;
      })
      .toBeGreaterThanOrEqual(6);

    const countTextBefore = await page.locator('#counter-value').textContent();
    const countBefore = Number.parseInt(
      countTextBefore?.replace('Count: ', '') ?? '0',
      10,
    );
    await page.locator('#increment-btn').click();
    await expect(page.locator('#counter-value')).toHaveText(
      `Count: ${countBefore + 1}`,
    );
    await expect(page.locator('#headline')).toHaveText('Hello Hono SSR');
    await expect(page.locator('#feed-list .card')).toHaveCount(3);

    // Dynamically append a new card into the hydrated SSR container.
    await page.locator('#add-item-btn').click();
    await expect(page.locator('#feed-list .card')).toHaveCount(4);
    await expect(page.locator('#feed-list .card').nth(3)).toContainText(
      'Hydrated Card #4',
    );

    // Phase 3: Prove ZERO DOM recreation — every key SSR node is STILL the EXACT same DOM instance!
    const preserved = await page.evaluate(() => {
      const shadow = document.querySelector('#reactlynx-ssr-view')?.shadowRoot;
      const store = window as unknown as Record<string, unknown>;
      return {
        pageSame: Boolean(
          store['__ssrPageEl']
            && shadow?.querySelector('[part="page"]') === store['__ssrPageEl'],
        ),
        headlineSame: Boolean(
          store['__ssrHeadlineEl']
            && shadow?.querySelector('#headline') === store['__ssrHeadlineEl'],
        ),
        counterSame: Boolean(
          store['__ssrCounterEl']
            && shadow?.querySelector('#counter-value')
              === store['__ssrCounterEl'],
        ),
        btnSame: Boolean(
          store['__ssrBtnEl']
            && shadow?.querySelector('#increment-btn') === store['__ssrBtnEl'],
        ),
        firstCardSame: Boolean(
          store['__ssrFirstCardEl']
            && shadow?.querySelector('#feed-list .card')
              === store['__ssrFirstCardEl'],
        ),
      };
    });
    expect(preserved).toEqual({
      pageSame: true,
      headlineSame: true,
      counterSame: true,
      btnSame: true,
      firstCardSame: true,
    });
  });

  test('replaces only the card with an incompatible server marker', async ({ page }) => {
    await page.route('**/main.web.bundle', async route => {
      await page.evaluate(() => {
        const shadow = document.querySelector('#reactlynx-ssr-view')!
          .shadowRoot!;
        const cards = shadow.querySelectorAll('#feed-list .card');
        cards[0]!.setAttribute('data-lynx-snapshot', '0:old');
        cards[0]!.setAttribute('data-stale', 'true');
        cards[1]!.setAttribute('data-preserved', 'true');
      });
      await route.continue();
    });
    await page.goto(server.baseUrl);
    const cards = page.locator('#feed-list .card');
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).not.toHaveAttribute('data-stale', 'true');
    await expect(cards.nth(1)).toHaveAttribute('data-preserved', 'true');
    await page.locator('#add-item-btn').click();
    await expect(cards).toHaveCount(4);
  });

  test('renders CSR comparison route with the same background-only client bundle', async ({ page }) => {
    await page.goto(
      `${server.baseUrl}/csr?title=Hello%20Hono%20CSR&count=5`,
      { waitUntil: 'load' },
    );

    await expect(page.locator('#headline')).toHaveText('Hello Hono CSR');
    await expect(page.locator('#counter-value')).toHaveText('Count: 5');
    await expect(page.locator('#feed-list .card')).toHaveCount(3);

    await page.locator('#increment-btn').click();
    await expect(page.locator('#counter-value')).toHaveText('Count: 6');

    await page.locator('#add-item-btn').click();
    await expect(page.locator('#feed-list .card')).toHaveCount(4);
  });
});

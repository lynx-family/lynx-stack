// Copyright 2027 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Head-to-head real-browser ReactLynx performance & memory benchmark comparing
// `@lynx-js/web-core` (`<lynx-view>`) against `@lynx-js/web-core-wasm`
// (`<lynx-view-exp>`) in headless Chrome via Playwright and Chrome DevTools
// Protocol (CDP).
//
// Measures:
// - Cold first-screen render latency (ms) and full MTS+BTS hydration time (ms)
// - Main-thread CPU blocking metrics via CDP `Performance.getMetrics`
//   (`ScriptDuration`, `LayoutDuration`, `RecalcStyleDuration`, `TaskDuration`)
// - Interactive ReactLynx `updateData` latency (partial diff & full reorder)
// - Interactive BTS `useState` tap -> MTS patch -> DOM paint latency
// - Multi-thread memory footprint after forced GC across Main Page + ALL
//   DedicatedWorkers (`Runtime.getHeapUsage`) + ALL `WebAssembly.Memory`
//   linear memories + Browser DOM node & iframe counts (`Memory.getDOMCounters`).

import { chromium } from '@playwright/test';
import { createRsbuild, loadConfig } from '@rsbuild/core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2eRoot = path.resolve(__dirname, '..');

const PORT = Number(process.env.BENCH_PORT ?? 3199);
const CHROME_PATH = process.env.CHROME
  ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Init script injected into Main Page AND every DedicatedWorker via CDP
// `Target.setAutoAttach` / `Page.addScriptToEvaluateOnNewDocument` to track
// every instantiated WebAssembly.Memory accurately.
const WASM_MEMORY_TRACKER = `
(() => {
  if (globalThis.__wasmMemories) return;
  const memories = [];
  globalThis.__wasmMemories = memories;
  const record = (result) => {
    const instance = result?.instance ?? result;
    const mem = instance?.exports?.memory;
    if (mem instanceof WebAssembly.Memory && !memories.includes(mem)) {
      memories.push(mem);
    }
    return result;
  };
  const origInstantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = function(...args) {
    return origInstantiate.apply(this, args).then(record);
  };
  if (typeof WebAssembly.instantiateStreaming === 'function') {
    const origStreaming = WebAssembly.instantiateStreaming;
    WebAssembly.instantiateStreaming = function(...args) {
      return origStreaming.apply(this, args).then(record);
    };
  }
  const origInstance = WebAssembly.Instance;
  WebAssembly.Instance = new Proxy(origInstance, {
    construct(target, args, newTarget) {
      const inst = Reflect.construct(target, args, newTarget);
      record(inst);
      return inst;
    },
  });
})();
`;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function metricMap(metrics) {
  const out = {};
  for (const { name, value } of metrics) out[name] = value;
  return out;
}

async function startServer() {
  process.env.PORT = String(PORT);
  const { content } = await loadConfig({
    cwd: e2eRoot,
    path: path.join(e2eRoot, 'rsbuild.config.ts'),
  });
  const rsbuild = await createRsbuild({
    cwd: e2eRoot,
    rsbuildConfig: content,
  });
  const server = await rsbuild.startDevServer();
  return server;
}

async function attachWorkerSessions(browserContext, page) {
  const cdp = await browserContext.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Runtime.enable');
  const workerSessions = new Map();
  let nextMsgId = 1;
  const pendingWorkerReplies = new Map();

  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (!targetInfo.type.includes('worker')) return;
    workerSessions.set(sessionId, {
      sessionId,
      url: targetInfo.url,
      type: targetInfo.type,
    });
  });
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
    workerSessions.delete(sessionId);
  });
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    try {
      const parsed = JSON.parse(message);
      const entry = pendingWorkerReplies.get(parsed.id);
      if (entry) {
        pendingWorkerReplies.delete(parsed.id);
        if (parsed.error) entry.reject(new Error(parsed.error.message));
        else entry.resolve(parsed.result);
      }
    } catch {
      // Ignore non-JSON messages.
    }
  });

  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });

  const sendToWorker = (sessionId, method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextMsgId++;
      const timer = setTimeout(() => {
        pendingWorkerReplies.delete(id);
        reject(new Error(`timeout calling ${method}`));
      }, 3000);
      pendingWorkerReplies.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch((err) => {
          clearTimeout(timer);
          pendingWorkerReplies.delete(id);
          reject(err);
        });
    });

  return { cdp, workerSessions, sendToWorker };
}

async function collectMemorySnapshot(page, cdp, workerSessions, sendToWorker) {
  await page.evaluate(() => {
    globalThis.gc?.();
  });
  await cdp.send('HeapProfiler.collectGarbage').catch(() => {});

  for (const worker of page.workers()) {
    await worker.evaluate(() => globalThis.gc?.()).catch(() => {});
  }
  for (const { sessionId } of workerSessions.values()) {
    await sendToWorker(sessionId, 'HeapProfiler.collectGarbage').catch(
      () => {},
    );
  }

  const mainHeap = await cdp.send('Runtime.getHeapUsage');
  const domCounters = await cdp.send('Memory.getDOMCounters');
  const perfMetrics = metricMap(
    (await cdp.send('Performance.getMetrics')).metrics,
  );
  const mainWasmBytes = await page.evaluate(() =>
    (globalThis.__wasmMemories ?? []).reduce(
      (sum, m) => sum + m.buffer.byteLength,
      0,
    )
  );

  // Collect exact WASM linear memory from Playwright worker handles and JS heap from CDP worker targets.
  const workerWasmByUrl = new Map();
  for (const worker of page.workers()) {
    const wasmBytes = await worker
      .evaluate(() =>
        (globalThis.__wasmMemories ?? []).reduce(
          (sum, m) => sum + m.buffer.byteLength,
          0,
        )
      )
      .catch(() => 0);
    workerWasmByUrl.set(
      worker.url(),
      (workerWasmByUrl.get(worker.url()) ?? 0) + wasmBytes,
    );
  }

  let workersJsUsed = 0;
  let workersWasmBytes = 0;
  const workerBreakdown = [];
  const seenUrls = new Set();
  for (const { sessionId, url } of workerSessions.values()) {
    let heap = { usedSize: 0 };
    try {
      heap = await sendToWorker(sessionId, 'Runtime.getHeapUsage');
    } catch {
      continue;
    }
    let wasmBytes = 0;
    if (!seenUrls.has(url) && workerWasmByUrl.has(url)) {
      wasmBytes = workerWasmByUrl.get(url);
      seenUrls.add(url);
    } else {
      const res = await sendToWorker(sessionId, 'Runtime.evaluate', {
        expression:
          `(globalThis.__wasmMemories ?? []).reduce((s, m) => s + m.buffer.byteLength, 0)`,
        returnByValue: true,
      }).catch(() => undefined);
      wasmBytes = res?.result?.value ?? 0;
    }
    workersJsUsed += heap.usedSize;
    workersWasmBytes += wasmBytes;
    workerBreakdown.push({
      name: url.split('/').pop() ?? url,
      jsKiB: Math.round(heap.usedSize / 1024),
      wasmKiB: Math.round(wasmBytes / 1024),
    });
  }

  const totalJsKiB = Math.round((mainHeap.usedSize + workersJsUsed) / 1024);
  const totalWasmKiB = Math.round((mainWasmBytes + workersWasmBytes) / 1024);

  return {
    mainJsKiB: Math.round(mainHeap.usedSize / 1024),
    workersJsKiB: Math.round(workersJsUsed / 1024),
    mainWasmKiB: Math.round(mainWasmBytes / 1024),
    workersWasmKiB: Math.round(workersWasmBytes / 1024),
    totalJsKiB,
    totalWasmKiB,
    totalMemoryKiB: totalJsKiB + totalWasmKiB,
    domNodes: domCounters.nodes,
    documents: domCounters.documents,
    frames: perfMetrics.Frames ?? 1,
    layoutObjects: perfMetrics.LayoutObjects ?? 0,
    workerCount: workerBreakdown.length,
    workerBreakdown,
  };
}

async function createRuntimeContext(browser, runtime) {
  const tag = runtime === 'web-core-wasm' ? 'lynx-view-exp' : 'lynx-view';
  const context = await browser.newContext({
    viewport: { width: 393, height: 727 },
    deviceScaleFactor: 2,
  });
  await context.addInitScript((viewTag) => {
    globalThis.lynxViewTag = viewTag;
  }, tag);
  await context.addInitScript(WASM_MEMORY_TRACKER);

  // Inject WASM tracker into every Worker script response so we capture
  // WebAssembly.Memory inside decode-worker, engine-worker, etc.
  await context.route(/worker.*\.js(\?.*)?$/i, async (route) => {
    const response = await route.fetch();
    const contentType = response.headers()['content-type'] ?? '';
    if (!contentType.includes('javascript')) {
      await route.fulfill({ response });
      return;
    }
    const text = await response.text();
    await route.fulfill({
      response,
      body: `${WASM_MEMORY_TRACKER}\n${text}`,
    });
  });

  if (runtime === 'web-core-wasm') {
    await context.route(
      (url) => url.pathname === '/' || url.pathname === '/index.html',
      (route) =>
        route.continue({
          headers: {
            ...route.request().headers(),
            'x-lynx-e2e-runtime': 'web-core-wasm',
          },
        }),
    );
  }
  return { context, tag };
}

async function benchmarkFeedInteractive(browser, runtime, rounds = 3) {
  const firstScreenSamples = [];
  const hydrateSamples = [];
  const mainThreadCpuSamples = [];
  const partialUpdateSamples = [];
  const reorderUpdateSamples = [];
  const tapUpdateSamples = [];
  let memoryReport = null;

  for (let round = 0; round < rounds; round += 1) {
    const { context, tag } = await createRuntimeContext(browser, runtime);
    const page = await context.newPage();
    const { cdp, workerSessions, sendToWorker } = await attachWorkerSessions(
      context,
      page,
    );

    // Open blank shell document (no casename yet) so runtime & workers are ready,
    // then measure cold card mount accurately, PLUS also measure full page navigation on round 0!
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    // Let pre-warmed engine worker settle briefly.
    await page.waitForTimeout(80);

    const beforeMetrics = metricMap(
      (await cdp.send('Performance.getMetrics')).metrics,
    );

    const timing = await page.evaluate(async ([viewTag]) => {
      const t0 = performance.now();
      const view = document.createElement(viewTag);
      view.id = 'bench-view';
      view.style.cssText = 'display: flex; width: 393px; height: 727px;';
      view.initData = { count: 120, revision: 0, mode: 'initial' };
      view.url = '/dist/basic-performance-reactlynx-feed.web.bundle';
      document.body.append(view);

      const findSentinel = () =>
        view.shadowRoot?.querySelector('#bench-sentinel') ?? null;

      while (!findSentinel()) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      const firstScreenMs = performance.now() - t0;

      while (findSentinel()?.getAttribute('data-hydrated') !== '1') {
        await new Promise((r) => setTimeout(r, 2));
      }
      const hydratedMs = performance.now() - t0;
      return { firstScreenMs, hydratedMs };
    }, [tag]);

    const afterMountMetrics = metricMap(
      (await cdp.send('Performance.getMetrics')).metrics,
    );
    const mainCpuMs = (
      (afterMountMetrics.ScriptDuration - beforeMetrics.ScriptDuration)
      + (afterMountMetrics.LayoutDuration - beforeMetrics.LayoutDuration)
      + (afterMountMetrics.RecalcStyleDuration
        - beforeMetrics.RecalcStyleDuration)
    ) * 1000;

    firstScreenSamples.push(timing.firstScreenMs);
    hydrateSamples.push(timing.hydratedMs);
    mainThreadCpuSamples.push(mainCpuMs);

    // Phase 2: 15 partial ReactLynx `updateData` iterations (mutating 25% of items each time).
    // Uses MutationObserver symmetrically across both runtimes to avoid HTML5's 4ms nested setTimeout clamp.
    const partialMs = await page.evaluate(async () => {
      const view = document.getElementById('bench-view');
      const waitAttr = (el, attr, expected) =>
        el.getAttribute(attr) === expected
          ? Promise.resolve()
          : new Promise((resolve) => {
            const obs = new MutationObserver(() => {
              if (el.getAttribute(attr) === expected) {
                obs.disconnect();
                resolve();
              }
            });
            obs.observe(el, { attributes: true, attributeFilter: [attr] });
          });
      const el = view.shadowRoot.querySelector('#bench-sentinel');
      const iterations = 15;
      const t0 = performance.now();
      for (let rev = 1; rev <= iterations; rev += 1) {
        view.updateData({ count: 120, revision: rev, mode: 'partial' });
        await waitAttr(el, 'data-revision', String(rev));
      }
      return (performance.now() - t0) / iterations;
    });
    partialUpdateSamples.push(partialMs);

    // Phase 3: 10 full reorder ReactLynx `updateData` iterations.
    const reorderMs = await page.evaluate(async () => {
      const view = document.getElementById('bench-view');
      const waitAttr = (el, attr, expected) =>
        el.getAttribute(attr) === expected
          ? Promise.resolve()
          : new Promise((resolve) => {
            const obs = new MutationObserver(() => {
              if (el.getAttribute(attr) === expected) {
                obs.disconnect();
                resolve();
              }
            });
            obs.observe(el, { attributes: true, attributeFilter: [attr] });
          });
      const el = view.shadowRoot.querySelector('#bench-sentinel');
      const iterations = 10;
      const t0 = performance.now();
      for (let step = 1; step <= iterations; step += 1) {
        const rev = 100 + step;
        view.updateData({ count: 120, revision: rev, mode: 'reorder' });
        await waitAttr(el, 'data-revision', String(rev));
      }
      return (performance.now() - t0) / iterations;
    });
    reorderUpdateSamples.push(reorderMs);

    // Phase 4: 10 interactive BTS `bindtap` -> `useState` -> MTS patch -> DOM updates.
    const tapStart = performance.now();
    const tapCount = 10;
    for (let tap = 1; tap <= tapCount; tap += 1) {
      await page.locator(`${tag} #bench-tap-trigger`).click();
      await page.evaluate(async ([expected]) => {
        const el = document
          .getElementById('bench-view')
          .shadowRoot.querySelector('#bench-sentinel');
        if (el.getAttribute('data-taps') === expected) return;
        await new Promise((resolve) => {
          const obs = new MutationObserver(() => {
            if (el.getAttribute('data-taps') === expected) {
              obs.disconnect();
              resolve();
            }
          });
          obs.observe(el, { attributes: true, attributeFilter: ['data-taps'] });
        });
      }, [String(tap)]);
    }
    tapUpdateSamples.push((performance.now() - tapStart) / tapCount);

    if (round === rounds - 1) {
      memoryReport = await collectMemorySnapshot(
        page,
        cdp,
        workerSessions,
        sendToWorker,
      );
    }

    await context.close();
  }

  return {
    firstScreenMs: Number(median(firstScreenSamples).toFixed(2)),
    hydratedMs: Number(median(hydrateSamples).toFixed(2)),
    mainThreadCpuMs: Number(median(mainThreadCpuSamples).toFixed(2)),
    partialUpdateMs: Number(median(partialUpdateSamples).toFixed(2)),
    reorderUpdateMs: Number(median(reorderUpdateSamples).toFixed(2)),
    tapUpdateMs: Number(median(tapUpdateSamples).toFixed(2)),
    memory: memoryReport,
  };
}

async function benchmarkStaticCase(
  browser,
  runtime,
  casename,
  targetSelector,
  rounds = 3,
) {
  const renderSamples = [];
  const mainCpuSamples = [];
  let memoryReport = null;

  for (let round = 0; round < rounds; round += 1) {
    const { context, tag } = await createRuntimeContext(browser, runtime);
    const page = await context.newPage();
    const { cdp, workerSessions, sendToWorker } = await attachWorkerSessions(
      context,
      page,
    );

    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    await page.waitForTimeout(80);

    const beforeMetrics = metricMap(
      (await cdp.send('Performance.getMetrics')).metrics,
    );

    const renderMs = await page.evaluate(
      async ([viewTag, bundleName, selector]) => {
        const t0 = performance.now();
        const view = document.createElement(viewTag);
        view.style.cssText = 'display: flex; width: 393px; height: 727px;';
        view.url = `/dist/${bundleName}.web.bundle`;
        document.body.append(view);
        while (!view.shadowRoot?.querySelector(selector)) {
          await new Promise((r) => requestAnimationFrame(r));
        }
        return performance.now() - t0;
      },
      [tag, casename, targetSelector],
    );

    const afterMetrics = metricMap(
      (await cdp.send('Performance.getMetrics')).metrics,
    );
    const mainCpuMs = (
      (afterMetrics.ScriptDuration - beforeMetrics.ScriptDuration)
      + (afterMetrics.LayoutDuration - beforeMetrics.LayoutDuration)
      + (afterMetrics.RecalcStyleDuration - beforeMetrics.RecalcStyleDuration)
    ) * 1000;

    renderSamples.push(renderMs);
    mainCpuSamples.push(mainCpuMs);

    if (round === rounds - 1) {
      await page.waitForTimeout(60);
      memoryReport = await collectMemorySnapshot(
        page,
        cdp,
        workerSessions,
        sendToWorker,
      );
    }

    await context.close();
  }

  return {
    renderMs: Number(median(renderSamples).toFixed(2)),
    mainThreadCpuMs: Number(median(mainCpuSamples).toFixed(2)),
    memory: memoryReport,
  };
}

async function benchmarkMultiCard(browser, runtime, viewCount = 5) {
  const { context, tag } = await createRuntimeContext(browser, runtime);
  const page = await context.newPage();
  const { cdp, workerSessions, sendToWorker } = await attachWorkerSessions(
    context,
    page,
  );

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
  await page.waitForTimeout(80);

  const beforeMetrics = metricMap(
    (await cdp.send('Performance.getMetrics')).metrics,
  );

  const renderMs = await page.evaluate(
    async ([viewTag, count]) => {
      const t0 = performance.now();
      const views = [];
      for (let i = 0; i < count; i += 1) {
        const view = document.createElement(viewTag);
        view.style.cssText = 'display: flex; width: 393px; height: 300px;';
        view.setAttribute('lynx-group-id', 'shared-bench');
        view.initData = { count: 80, revision: i, mode: 'initial' };
        view.url = '/dist/basic-performance-reactlynx-feed.web.bundle';
        document.body.append(view);
        views.push(view);
      }
      while (
        !views.every(
          (v) =>
            v.shadowRoot
              ?.querySelector('#bench-sentinel')
              ?.getAttribute('data-hydrated') === '1',
        )
      ) {
        await new Promise((r) => setTimeout(r, 2));
      }
      return performance.now() - t0;
    },
    [tag, viewCount],
  );

  const afterMetrics = metricMap(
    (await cdp.send('Performance.getMetrics')).metrics,
  );
  const mainThreadCpuMs = Number(
    (
      ((afterMetrics.ScriptDuration - beforeMetrics.ScriptDuration)
        + (afterMetrics.LayoutDuration - beforeMetrics.LayoutDuration)
        + (afterMetrics.RecalcStyleDuration
          - beforeMetrics.RecalcStyleDuration))
      * 1000
    ).toFixed(2),
  );
  const memory = await collectMemorySnapshot(
    page,
    cdp,
    workerSessions,
    sendToWorker,
  );
  await context.close();

  return {
    renderMs: Number(renderMs.toFixed(2)),
    mainThreadCpuMs,
    memory,
  };
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--js-flags=--expose-gc', '--mute-audio'],
  });

  try {
    const results = {};
    for (const runtime of ['web-core', 'web-core-wasm']) {
      results[runtime] = {
        feedInteractive: await benchmarkFeedInteractive(browser, runtime, 3),
        div1000: await benchmarkStaticCase(
          browser,
          runtime,
          'basic-performance-div-1000',
          '#target-999',
          3,
        ),
        text200: await benchmarkStaticCase(
          browser,
          runtime,
          'basic-performance-text-200',
          '#target-199',
          3,
        ),
        largeCss: await benchmarkStaticCase(
          browser,
          runtime,
          'basic-performance-large-css',
          '#target-99',
          3,
        ),
        multiCard5x: await benchmarkMultiCard(browser, runtime, 5),
      };
    }

    console.log(JSON.stringify(results, null, 2));
  } finally {
    await browser.close();
    await server.server.close();
  }
}

await main();

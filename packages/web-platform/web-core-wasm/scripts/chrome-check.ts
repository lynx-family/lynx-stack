// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What every Chrome check of this package shares: the assertions and their
// count, the DevTools session to the check page, `evaluate` and `waitFor`
// over it, and `runCheckPage`, which serves the page, starts headless
// Chrome (`chrome.ts`), waits for the page's
// `window.ready`, runs the check and reports. A check names its page, what
// its server answers besides `/` and `dist/`, and what it runs. `mouse` and
// `touch` send one event of real input, and `swipe` is the finger of the checks
// that scroll by touch.
//
// One check runs per process, so the state is the module's: `session` is a
// live binding the checks call `send` on directly.

import { existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromePath, launch, pageSession, type Session } from './chrome.ts';

/** The tag of the package's element. The checks name it by this. */
export { lynxViewTag } from '../ts/shared/lynx-view-tag.ts';

export const dist: string = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../dist',
);

function contentType(file: string): string {
  if (file.endsWith('.wasm')) return 'application/wasm';
  if (file.endsWith('.ttf')) return 'font/ttf';
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  return 'text/javascript; charset=utf-8';
}

export function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

// The live binding the checks send on.
export let session: Session;
const failures: string[] = [];
let checks = 0;

export function check(condition: boolean, message: string): void {
  checks += 1;
  if (!condition) failures.push(message);
}

export function same(
  actual: unknown,
  expected: unknown,
  message: string,
): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(a === b, `${message}: ${a} vs ${b}`);
}

export async function evaluate<T>(
  expression: string,
  sessionId?: string,
): Promise<T> {
  const result = (await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId)) as {
    result: { value?: unknown };
    exceptionDetails?: {
      exception?: { description?: string };
      text?: string;
    };
  };
  if (result.exceptionDetails !== undefined) {
    throw new Error(
      result.exceptionDetails.exception?.description
        ?? result.exceptionDetails.text ?? 'exception',
    );
  }
  return result.result.value as T;
}

export async function waitFor(
  expression: string,
  what: string,
  timeout = 15_000,
): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (!(await evaluate<boolean>(expression))) {
    if (Date.now() > deadline) {
      check(false, `timed out waiting for ${what}`);
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

export interface Point {
  x: number;
  y: number;
}

/** One event of the mouse and its left button; `held` is a move with the button down. */
export async function mouse(
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  at: Point,
  held = false,
): Promise<void> {
  const button = type === 'mouseMoved' && !held ? 'none' : 'left';
  await session.send('Input.dispatchMouseEvent', {
    type,
    ...at,
    button,
    buttons: held || type === 'mousePressed' ? 1 : 0,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });
}

/** One event of the fingers, at `points` after it. */
export async function touch(
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: Point[],
): Promise<void> {
  await session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point, id) => ({ ...point, id })),
  });
}

/** The time between two moves of a `swipe`, in ms. */
const MOVE_MS = 8;
/** How long the finger of a `swipe` that flings nothing rests before it lifts, in ms. */
const REST_MS = 250;

/**
 * Moves one finger from `(x, y)` by `(xDistance, yDistance)` at `speed` px per
 * second. It lifts at once, which Chrome flings, or rests first, which flings
 * nothing.
 *
 * It sends touch events, because in headless Chrome on CI's Linux runners
 * `Input.synthesizeScrollGesture` with touch scrolled nothing. Each event
 * carries the time it was due, so the speed Chrome computes does not depend on
 * how fast the machine sends them; none is sent before that time. An event
 * does not wait for Chrome's answer to the one before: an answer takes about a
 * frame, and with events that late a fling over snap points ended after a
 * third of its way.
 *
 * Returns how many ms after its due time the `touchEnd` was sent.
 */
export async function swipe(
  x: number,
  y: number,
  xDistance: number,
  yDistance: number,
  speed: number,
  release: 'fling' | 'rest' = 'fling',
): Promise<number> {
  const start = Date.now();
  const answers: Promise<unknown>[] = [];
  const send = async (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    at: number,
    touchPoints: { x: number; y: number }[],
  ): Promise<number> => {
    while (Date.now() < start + at) {
      await new Promise((resolve) =>
        setTimeout(resolve, start + at - Date.now())
      );
    }
    const late = Date.now() - start - at;
    answers.push(
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints,
        timestamp: (start + at) / 1000,
      }),
    );
    return late;
  };
  const duration = (Math.hypot(xDistance, yDistance) * 1000) / speed;
  const moves = Math.max(1, Math.round(duration / MOVE_MS));
  await send('touchStart', 0, [{ x, y }]);
  for (let i = 1; i <= moves; i += 1) {
    await send('touchMove', (duration * i) / moves, [{
      x: x + (xDistance * i) / moves,
      y: y + (yDistance * i) / moves,
    }]);
  }
  let late: number;
  if (release === 'rest') {
    // The rest starts when Chrome has answered the last move, however late that is.
    await Promise.all(answers);
    late = await send('touchEnd', Date.now() - start + REST_MS, []);
  } else {
    late = await send('touchEnd', duration, []);
  }
  await Promise.all(answers);
  return late;
}

/** A response a check's server gives: a file on disk or a body with its type, and its Content-Security-Policy. */
export type Served = { file: string; policy?: string } | {
  text: string | Uint8Array;
  type: string;
  policy?: string;
};

const webFonts = fileURLToPath(
  new URL('../../web-core-e2e/resources', import.meta.url),
);

/** The web font a check's page asks for at `/fonts/`: `NotoSansSC-Regular.woff2` or `PressStart2P-Regular.ttf`. */
export function webFont({ pathname }: URL): Served | undefined {
  const name = /^\/fonts\/((?:NotoSansSC|PressStart2P)-Regular\.\w+)$/.exec(
    pathname,
  )?.[1];
  return name === undefined ? undefined : { file: path.join(webFonts, name) };
}

/** A tone as a WAV file. A page takes it by its text, so it is JavaScript inside. */
export function wav(seconds: number): Uint8Array<ArrayBuffer> {
  const rate = 8000,
    samples = rate * seconds,
    bytes = new DataView(new ArrayBuffer(44 + samples));
  const text = (at: number, value: string): void => {
    [...value].forEach((c, i) => {
      bytes.setUint8(at + i, c.charCodeAt(0));
    });
  };
  text(0, 'RIFF');
  bytes.setUint32(4, 36 + samples, true);
  text(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, rate, true);
  bytes.setUint32(28, rate, true);
  bytes.setUint16(32, 1, true);
  bytes.setUint16(34, 8, true);
  text(36, 'data');
  bytes.setUint32(40, samples, true);
  for (let i = 0; i < samples; i++) {
    bytes.setUint8(44 + i, 128 + (i % 16 < 8 ? 2 : -2));
  }
  return new Uint8Array(bytes.buffer);
}

export interface CheckPage {
  /** The name the report prints (`runtime check: N checks passed`). */
  name: string;
  /** The files under `dist/` the check needs, refused with a build hint when missing. */
  needs: string[];
  /** The page at `/`. */
  html: string;
  /** What the server answers besides `/` and `/dist/`. */
  serve?: (
    url: URL,
    headers: IncomingHttpHeaders,
  ) => Served | Promise<Served> | undefined;
  /** What the server answers for a path under `/dist/` in place of the plain file. */
  serveDist?: (
    url: URL,
    headers: IncomingHttpHeaders,
  ) => Served | Promise<Served> | undefined;
  /** The viewport, when the check sets one. */
  metrics?: { width: number; height: number };
  /** Command line flags for Chrome besides those every check has. */
  flags?: string[];
  /** Run on the session before the page loads. */
  prepare?: () => Promise<void>;
  run: () => Promise<void>;
  /**
   * The messages of the assertions known to fail, each with the reason. Such a
   * failure does not fail the check; a listed assertion that no longer fails
   * does, so that its entry is removed.
   */
  known?: ReadonlyMap<string, string>;
}

function served(
  url: URL,
  headers: IncomingHttpHeaders,
  page: CheckPage,
): Served | Promise<Served> | undefined {
  if (url.pathname === '/') {
    return { text: page.html, type: 'text/html; charset=utf-8' };
  }
  if (url.pathname.startsWith('/dist/')) {
    const answer = page.serveDist?.(url, headers);
    if (answer !== undefined) return answer;
    const file = path.join(
      dist,
      path.normalize(url.pathname.slice('/dist/'.length)),
    );
    return file.startsWith(dist) ? { file } : undefined;
  }
  return page.serve?.(url, headers);
}

export async function runCheckPage(page: CheckPage): Promise<void> {
  for (const file of page.needs) {
    if (!existsSync(path.join(dist, file))) {
      throw new Error(
        `dist/${file} is missing: run \`pnpm turbo build --filter @lynx-js/web-core-wasm\` first`,
      );
    }
  }
  const respond = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const answer = await served(
      new URL(request.url ?? '/', 'http://localhost'),
      request.headers,
      page,
    );
    response.setHeader('Cache-Control', 'no-store');
    if (answer?.policy !== undefined) {
      response.setHeader('Content-Security-Policy', answer.policy);
    }
    if (answer !== undefined && 'text' in answer) {
      response.setHeader('Content-Type', answer.type);
      response.end(answer.text);
      return;
    }
    if (answer !== undefined && existsSync(answer.file)) {
      response.setHeader('Content-Type', contentType(answer.file));
      response.end(readFileSync(answer.file));
      return;
    }
    response.statusCode = 404;
    response.end();
  };
  const server = createServer((request, response) => {
    void respond(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const chrome = await launch(chromePath(argument('--chrome')), [
    '--mute-audio',
    ...page.flags ?? [],
  ]);
  try {
    session = await pageSession(chrome.port);
    await page.prepare?.();
    await session.send('Runtime.enable');
    await session.send('Page.enable');
    if (page.metrics !== undefined) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        ...page.metrics,
        deviceScaleFactor: 1,
        mobile: false,
      });
    }
    await session.send('Page.navigate', {
      url: `http://127.0.0.1:${String(port)}/`,
    });
    const deadline = Date.now() + 15_000;
    while (
      (await evaluate<boolean | undefined>(`window.ready`).catch(() =>
        undefined
      )) !== true
    ) {
      if (Date.now() > deadline) throw new Error('the check page did not load');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await page.run();
  } finally {
    session?.close();
    await chrome.stop();
    server.close();
  }
  const known = page.known ?? new Map<string, string>();
  for (const [message, reason] of known) {
    if (failures.includes(message)) {
      console.log(`known failure: ${message} (${reason})`);
    }
  }
  const unexpected = [
    ...failures.filter((message) => !known.has(message)),
    ...[...known.keys()].filter((message) => !failures.includes(message)).map(
      (message) => `listed as a known failure, but it did not fail: ${message}`,
    ),
  ];
  if (unexpected.length > 0) {
    console.error(
      `${String(checks)} checks, ${String(unexpected.length)} wrong:\n${
        unexpected.join('\n')
      }`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `${page.name}: ${String(checks - failures.length)} checks passed${
        failures.length === 0
          ? ''
          : `, ${String(failures.length)} known to fail`
      }`,
    );
  }
}

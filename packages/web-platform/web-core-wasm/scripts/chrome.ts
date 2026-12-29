// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What a check that runs in Chrome needs and nothing else: a headless Google
// Chrome with its DevTools protocol on a port of its own, and a client of that
// protocol over Node's `WebSocket`. No browser-automation dependency.
//
// `launch` owns the browser's profile directory, so no script removes one
// itself: Chrome's child processes can still write to it after the browser
// process exits, and on a CI runner a removal without retries failed with
// ENOTEMPTY after every check had passed.

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface DevToolsEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export interface Session {
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  /** Calls `listener` with every event of the page and its attached Workers. */
  listen(listener: (event: DevToolsEvent) => void): void;
  close(): void;
}

/** `--chrome <path>`, else `CHROME`, else where macOS installs Google Chrome. */
export function chromePath(argument: string | undefined): string {
  return (
    argument
      ?? process.env['CHROME']
      ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  );
}

function connect(url: string): Promise<Session> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let next = 1;
    const pending = new Map<
      number,
      {
        resolve: (value: Record<string, unknown>) => void;
        reject: (error: Error) => void;
      }
    >();
    const listeners: ((event: DevToolsEvent) => void)[] = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: Record<string, unknown>;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      if (message.id === undefined) {
        if (message.method !== undefined) {
          const delivered: DevToolsEvent = {
            method: message.method,
            params: message.params ?? {},
          };
          if (message.sessionId !== undefined) {
            delivered.sessionId = message.sessionId;
          }
          for (const listener of listeners) listener(delivered);
        }
        return;
      }
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error !== undefined) {
        waiter?.reject(new Error(message.error.message));
      } else waiter?.resolve(message.result ?? {});
    });
    socket.addEventListener(
      'error',
      () => reject(new Error(`cannot connect to ${url}`)),
    );
    socket.addEventListener('open', () => {
      resolve({
        send(method, params = {}, sessionId) {
          const id = next;
          next += 1;
          socket.send(JSON.stringify({ id, method, params, sessionId }));
          return new Promise((done, fail) =>
            pending.set(id, { resolve: done, reject: fail })
          );
        },
        listen(listener) {
          listeners.push(listener);
        },
        close() {
          socket.close();
        },
      });
    });
  });
}

/**
 * `CHROME_FLAGS`, split at whitespace: flags a host needs that a check does
 * not choose, such as a CI runner's. Unset adds none.
 */
function hostFlags(): string[] {
  return (process.env['CHROME_FLAGS'] ?? '').split(/\s+/).filter((flag) =>
    flag !== ''
  );
}

const REMOVE_ATTEMPTS = 20;
const REMOVE_DELAY_MS = 100;

/**
 * Removes `directory` and what is in it while other processes may still write
 * there. Each attempt lists the directory again, so a file written after the
 * last listing is removed too. `rmSync` of Node 22 does not do that: its
 * `maxRetries` repeats only the `rmdir` of a directory it has emptied.
 */
async function removeDirectory(directory: string): Promise<void> {
  for (let attempt = 1;; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === REMOVE_ATTEMPTS) throw error;
    }
    await delay(REMOVE_DELAY_MS);
  }
}

/**
 * Starts headless Chrome on `about:blank` with a new profile directory,
 * `flags` and then `hostFlags()`. `stop` ends the browser and removes the
 * directory, retrying while Chrome's other processes still write to it.
 */
export function launch(
  chrome: string,
  flags: string[],
): Promise<{ port: number; stop: () => Promise<void> }> {
  const profile = mkdtempSync(path.join(tmpdir(), 'web-core-wasm-chrome-'));
  let stopped: () => Promise<void> = () => Promise.resolve();
  return new Promise((resolve, reject) => {
    const browser = spawn(
      chrome,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        // A classic scrollbar, which Chrome draws on Linux, takes room from the
        // viewport, and `elementFromPoint` answers `null` over it. macOS lays
        // it over the page. Playwright gives headless Chromium this flag too.
        '--hide-scrollbars',
        ...flags,
        ...hostFlags(),
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let errors = '';
    browser.stderr.setEncoding('utf8');
    browser.stderr.on('data', (text: string) => {
      errors += text;
      const match = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(errors);
      if (match !== null) {
        resolve({ port: Number(match[1]), stop: () => stopped() });
      }
    });
    browser.on('error', (error) => {
      reject(error);
      // Chrome never started, which is the error to report.
      removeDirectory(profile).catch(() => undefined);
    });
    const exited = new Promise<void>((done) =>
      browser.on('exit', () => done())
    );
    browser.on(
      'exit',
      (code) => reject(new Error(`Chrome exited (${String(code)}): ${errors}`)),
    );
    stopped = async () => {
      browser.kill();
      await exited;
      await removeDirectory(profile);
    };
  });
}

/**
 * The DevTools session of the browser's first page, which Chrome may open only
 * after it has named its port.
 */
export async function pageSession(port: number): Promise<Session> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const targets =
      (await (await fetch(`http://127.0.0.1:${String(port)}/json/list`))
        .json()) as {
          type: string;
          webSocketDebuggerUrl: string;
        }[];
    const target = targets.find((candidate) => candidate.type === 'page');
    if (target !== undefined) return connect(target.webSocketDebuggerUrl);
    if (Date.now() > deadline) throw new Error('Chrome opened no page');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

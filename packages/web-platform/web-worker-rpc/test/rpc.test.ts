import { afterAll, describe, test, expect, rstest } from '@rstest/core';
import { MessageChannel, Worker } from 'node:worker_threads';

import { Rpc } from '../src/index.js';
import {
  addAsync,
  addSync,
  throwError,
  throwErrorSync,
  wait,
  waitSync,
  testLazy,
  addAsyncWithTransfer,
  changeLazyHandler,
  callbackifyEndpoint,
} from './endpoints';

const worker = new Worker(new URL('./worker.js', import.meta.url));
const privateChannel = new MessageChannel();

const readyPromise = new Promise<void>((resolve, reject) => {
  function cleanup() {
    privateChannel.port1.removeEventListener('message', handleReady);
    worker.off('error', handleError);
    worker.off('exit', handleExit);
  }

  function handleReady(ev: MessageEvent) {
    if (ev.data.type === 'ready') {
      cleanup();
      resolve();
    }
  }

  function handleError(error: Error) {
    cleanup();
    reject(error);
  }

  function handleExit(code: number) {
    cleanup();
    reject(new Error(`Worker exited before ready with code ${code}`));
  }

  worker.once('error', handleError);
  worker.once('exit', handleExit);
  privateChannel.port1.addEventListener('message', handleReady);
});
const channel = new MessageChannel();
const rpc = new Rpc(channel.port1, 'main');
// @ts-expect-error
worker.postMessage({
  type: 'init',
  port: channel.port2,
  privatePort: privateChannel.port2,
}, [channel.port2, privateChannel.port2]);
await readyPromise;

const addAsyncFn = rpc.createCall(addAsync);
const addSyncFn = rpc.createCall(addSync);
const throwErrorFn = rpc.createCall(throwError);
const throwErrorSyncFn = rpc.createCall(throwErrorSync);
const waitFn = rpc.createCall(wait);
const waitSyncFn = rpc.createCall(waitSync);
const testLazyFn = rpc.createCall(testLazy);
const addAsyncWithTransferFn = rpc.createCall(addAsyncWithTransfer);
const changeLazyHandlerFn = rpc.createCall(changeLazyHandler);
describe('rpc tests', () => {
  afterAll(async () => {
    privateChannel.port1.close();
    privateChannel.port2.close();
    channel.port1.close();
    channel.port2.close();
    await worker.terminate();
  });

  test('addAsync', async () => {
    const ret = await addAsyncFn(2, 3);
    expect(ret).toBe(5);
  });

  test('addSync', () => {
    const ret = addSyncFn(2, 3);
    expect(ret).toBe(5);
  });

  test('throwError async', async () => {
    const promise = throwErrorFn();
    await expect(promise).rejects.toThrow('test async error');
  });

  test('throwError sync', async () => {
    expect(() => {
      throwErrorSyncFn();
    }).toThrow();
  });

  test('wait async', async () => {
    const t1 = performance.now();
    await waitFn(1000);
    const t2 = performance.now();

    expect(t2 - t1).toBeGreaterThan(800);
  });

  test('wait sync', async () => {
    const t1 = performance.now();
    waitSyncFn(1000);
    const t2 = performance.now();

    expect(t2 - t1).toBeGreaterThan(800);
  });

  test('lazy handler', async () => {
    const ret = await testLazyFn(2, 3);
    expect(ret).toBe(5);
  });

  test('lazy handler change object handler', async () => {
    const ret = await testLazyFn(2, 3);
    expect(ret).toBe(5);
    await changeLazyHandlerFn();
    const ret2 = await testLazyFn(2, 3);
    expect(ret2).toBe(100);
  });

  test('async return with transfer', async () => {
    const ret = await addAsyncWithTransferFn() as unknown as ArrayBuffer;
    // The implementation returns { data: buffer, transfer: [buffer] }
    // The RPC implementation unwraps it and returns the data.
    expect(ret).toBeInstanceOf(ArrayBuffer);
    expect(ret.byteLength).toBe(100);
  });

  test('callbackify', async () => {
    const fn = rpc.createCallbackify(callbackifyEndpoint, 2);
    // (a, b, callback)
    const promise = new Promise<number>((resolve) => {
      fn(2, 3, (ret: number) => {
        resolve(ret);
      });
    });
    const ret = await promise;
    expect(ret).toBe(5);
  });

  test('set message port', async () => {
    const channel = new MessageChannel();
    // buffer flush
    const rpc = new Rpc(undefined, 'test');
    rpc.postMessage({
      type: 'test',
    });
    // flush
    rpc.setMessagePort(channel.port1);
    expect(() => {
      rpc.setMessagePort(channel.port1);
    }).toThrow('Rpc port already set');
    channel.port1.close();
    channel.port2.close();
  });

  test('remove handler', () => {
    const rpc = new Rpc(undefined, 'test');
    rpc.registerHandler(addAsync, async (a, b) => a + b);
    rpc.removeHandler(addAsync);
  });

  test.each([
    ['succeeds', false],
    ['fails', true],
  ])('removes the return handler after a call %s', async (_, failed) => {
    const port = { postMessage: rstest.fn() } as unknown as MessagePort;
    const rpc = new Rpc(port, 'test');
    const call = rpc.invoke(addAsync, [2, 3]);
    const { retId } = rstest.mocked(port.postMessage).mock.calls[0]![0];
    const reply = new MessageEvent('message', {
      data: { name: retId, data: [5, failed], sync: false },
    });

    port.onmessage!(reply);
    await expect(call.then(() => false, () => true)).resolves.toBe(failed);

    // Messages without a handler are kept for the next one. If the old handler
    // were still there, it would take this message instead.
    port.onmessage!(reply);
    const nextHandler = rstest.fn();
    rpc.registerHandler({ ...addAsync, name: retId }, nextHandler);
    expect(nextHandler).toHaveBeenCalledExactlyOnceWith(5, failed);
  });
});

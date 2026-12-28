// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The card's end of its background thread (BTS): web-core's Worker, which runs
// the card's app code on `@lynx-js/lynx-core`, spoken to through the endpoints
// web-core exports for it (`@lynx-js/web-core/endpoints`).
//
// One `Rpc` over the port the card's start brings, so what the card's two scripts
// tell each other never waits for the page. The page owns the Worker and starts
// the card in it (`startBackground`): only it has the `Worker` object.
//
// The order at the start is web-core's. `start` has the page post the start
// message, with the data the card's processor made and the other end of the
// channel, while the main-thread script boots. Then the URLs of the background
// scripts go to the Worker, and once it has answered, the handlers
// (`background-handlers.ts`) are registered and the Worker is told to run the
// card. What is sent before that waits in the channel or in the Worker's `Rpc`,
// in order, and so does what the Worker asks before the handlers are there.

import {
  BackgroundThreadStartEndpoint,
  dispatchCoreContextOnBackgroundEndpoint,
  dispatchDevtoolEventOnBackgroundEndpoint,
  dispatchI18nResourceEndpoint,
  dispatchIntersectionObserverEventEndpoint,
  dispatchNapiModuleEndpoint,
  dispatchNativeModuleEventEndpoint,
  disposeEndpoint,
  publicComponentEventEndpoint,
  publishEventEndpoint,
  sendGlobalEventEndpoint,
  updateBTSChunkEndpoint,
  updateDataEndpoint,
  updateGlobalPropsEndpoint,
} from '@lynx-js/web-core/endpoints';
import type {
  Cloneable,
  LynxCrossThreadEvent,
} from '@lynx-js/web-core/endpoints';
import { Rpc, type RpcEndpointAsyncVoid } from '@lynx-js/web-worker-rpc';

import type { BackgroundThreadCalls } from '../engine-realm/card-host.ts';
import type {
  StartBackgroundMessage,
  StartMessage,
} from '../runtime/protocol.ts';
import type {
  ContextMessage,
  IntersectionObserverPayload,
} from '../shared/background-calls.ts';
import { withinDeadline } from '../shared/dispose-deadline.ts';

export interface BackgroundThreadInit
  extends Pick<StartMessage, 'url' | 'manifest'>
{
  port: MessagePort;
  /** Has the page post the start message. */
  start(message: StartBackgroundMessage): void;
  /** Registers what the Worker may ask, right before the card runs. */
  registerHandlers(rpc: Rpc): void;
}

export class BackgroundThread implements BackgroundThreadCalls {
  readonly #init: BackgroundThreadInit;
  readonly #rpc: Rpc;
  #started = false;
  /** The Worker has been told to run the card. */
  #running: Promise<void> | undefined;
  #ended = false;

  constructor(init: BackgroundThreadInit) {
    this.#init = init;
    this.#rpc = new Rpc(init.port, 'main-to-bg');
  }

  start(
    initData: unknown,
    systemInfo: Readonly<Record<string, unknown>>,
  ): void {
    if (this.#started || this.#ended) return;
    const { url, manifest, start, registerHandlers } = this.#init;
    start({ type: 'startBackground', initData, systemInfo });
    this.#started = true;
    void Promise.resolve()
      .then(() => this.#rpc.invoke(updateBTSChunkEndpoint, [url, manifest]))
      .then(() => {
        if (this.#ended) return;
        registerHandlers(this.#rpc);
        this.#running = settled(
          this.#rpc.invoke(BackgroundThreadStartEndpoint, []),
        );
      })
      // Logged by the Worker's `Rpc`.
      .catch(() => undefined);
  }

  /** Tells the Worker the scripts of the container a script names by `name`. */
  addChunks(name: string, manifest: Record<string, string>): void {
    void settled(this.#rpc.invoke(updateBTSChunkEndpoint, [name, manifest]));
  }

  publishEvent(handler: string, event: unknown): void {
    this.#tell(publishEventEndpoint, [
      handler,
      event as LynxCrossThreadEvent,
    ]);
  }

  publicComponentEvent(
    componentId: string,
    handler: string,
    event: unknown,
  ): void {
    this.#tell(publicComponentEventEndpoint, [
      componentId,
      handler,
      event as LynxCrossThreadEvent,
    ]);
  }

  dispatchContextEvent({ type, data }: ContextMessage): void {
    this.#tell(dispatchCoreContextOnBackgroundEndpoint, [
      { type, data: data as Cloneable },
    ]);
  }

  sendGlobalEvent(name: string, params: unknown): void {
    this.#tell(sendGlobalEventEndpoint, [name, params as Cloneable[]]);
  }

  updateData(data: unknown, processorName: string): Promise<void> {
    return this.#rpc.invoke(updateDataEndpoint, [
      data as Cloneable,
      { processorName },
    ]);
  }

  updateGlobalProps(props: unknown): void {
    this.#tell(updateGlobalPropsEndpoint, [props as Cloneable]);
  }

  dispatchIntersectionObserverEvent(
    observerId: number,
    callbackId: number,
    entry: IntersectionObserverPayload,
  ): void {
    this.#tell(dispatchIntersectionObserverEventEndpoint, [
      observerId,
      callbackId,
      entry,
    ]);
  }

  dispatchI18nResource(resource: unknown): void {
    this.#tell(dispatchI18nResourceEndpoint, [resource as Cloneable]);
  }

  sendDevtoolEvent(type: string, data: unknown): void {
    this.#tell(dispatchDevtoolEventOnBackgroundEndpoint, [
      { type, data: data as Cloneable },
    ]);
  }

  sendNativeModuleEvent(module: string, data: unknown): void {
    this.#tell(dispatchNativeModuleEventEndpoint, [module, data]);
  }

  dispatchNapiModule(data: unknown): void {
    this.#rpc.invoke(dispatchNapiModuleEndpoint, [data as Cloneable]);
  }

  /** What the code of a closed card still tells the Worker is dropped. */
  #tell<E extends RpcEndpointAsyncVoid<unknown[]>>(
    endpoint: E,
    parameters: E['_TypeParameters'],
  ): void {
    if (!this.#ended) this.#rpc.invoke(endpoint, parameters);
  }

  /** Ends the card in its Worker, if it runs there, and the channel. Answers whether the page has started the Worker's part. */
  async end(): Promise<boolean> {
    this.#ended = true;
    if (this.#running !== undefined) {
      await withinDeadline(
        this.#running.then(() =>
          settled(this.#rpc.invoke(disposeEndpoint, []))
        ),
      );
    }
    this.#init.port.close();
    return this.#started;
  }
}

/** `call` over, whether or not the Worker threw at it: the Worker has logged what it threw. */
async function settled(call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch {
    // Logged by the Worker's `Rpc`.
  }
}

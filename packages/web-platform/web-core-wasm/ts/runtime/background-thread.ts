// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's end of a card's background thread (BTS): web-core's Worker, which
// runs the card's app code on `@lynx-js/lynx-core`, spoken to through the
// endpoints web-core exports for it (`@lynx-js/web-core/endpoints`).
//
// One `Rpc` over one `MessageChannel`, whose page end is here. The main-thread
// script runs in the engine's Worker, so the page passes on what it calls
// (`BackgroundMessage` in `protocol.ts`) and what the Worker of the card's app
// code asks of it (`background-handlers.ts`).
//
// The order at the start is web-core's. `start` posts the start message, with
// the data the card's processor made and the other end of the channel, while
// the main-thread script boots. Then the URLs of the background scripts go to
// the Worker, and once it has answered, the handlers are registered and the
// Worker is told to run the card. What is sent before that waits in the
// channel or in the Worker's `Rpc`, in order, and so does what the Worker asks
// before the handlers are there.
//
// The decode worker made a blob URL of every background script. They belong to
// the view: `dispose` revokes them once the card has ended in the Worker, or
// has not answered within the time limit.
//
// `scripts/build-programs.ts` writes this module to `dist/` with the RPC and
// the endpoints in it, so that a browser loads `dist/` as it is.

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
  WorkerStartMessage,
} from '@lynx-js/web-core/endpoints';
import { Rpc } from '@lynx-js/web-worker-rpc';

import type {
  BackgroundCalls,
  ContextMessage,
  IntersectionObserverPayload,
} from '../shared/background-calls.ts';
import {
  type BackgroundHost,
  registerHandlers,
} from './background-handlers.ts';
import type { BackgroundWorker } from './background-worker.ts';

/** How long `dispose` waits for the card to end in its Worker. */
const DISPOSE_DEADLINE_MS = 1000;

/** What the element gives its card's background thread. */
export type BackgroundInit =
  & Pick<
    WorkerStartMessage,
    | 'entryTemplateUrl'
    | 'globalProps'
    | 'nativeModulesMap'
    | 'napiModulesMap'
    | 'isProfiling'
  >
  & {
    nativeModulesInitData:
      | WorkerStartMessage['nativeModulesInitData']
      | undefined;
  };

/** What the card's bundle gives it: `manifest` is the URL of each background script by its path. */
export interface BackgroundBundle {
  cardType: string;
  customSections: Record<string, Cloneable>;
  manifest: Record<string, string>;
}

export class BackgroundThread implements BackgroundCalls {
  readonly #worker: BackgroundWorker;
  readonly #init: BackgroundInit;
  readonly #host: BackgroundHost;
  readonly #channel = new MessageChannel();
  readonly #rpc = new Rpc(this.#channel.port1, 'main-to-bg');
  #bundle: BackgroundBundle | undefined;
  /** The Worker has been told to run the card. */
  #running: Promise<void> | undefined;
  #disposal: Promise<void> | undefined;
  #left = false;
  readonly #urls: string[] = [];

  constructor(
    worker: BackgroundWorker,
    init: BackgroundInit,
    host: BackgroundHost,
  ) {
    this.#worker = worker;
    this.#init = init;
    this.#host = host;
  }

  /** Gives what `start` needs of the bundle; before it. */
  prepare(bundle: BackgroundBundle): void {
    this.#bundle = bundle;
  }

  /** Takes over the blob URLs of `manifest`, which are revoked with the view, or now if it is gone. */
  own(manifest: Record<string, string>): void {
    this.#urls.push(...Object.values(manifest));
    if (this.#left) this.#revoke();
  }

  start(
    initData: unknown,
    systemInfo: Readonly<Record<string, unknown>>,
  ): void {
    if (this.#bundle === undefined || this.#disposal !== undefined) return;
    const { manifest, cardType, customSections } = this.#bundle;
    this.#bundle = undefined;
    const { nativeModulesInitData, ...init } = this.#init;
    const message: WorkerStartMessage = {
      ...init,
      ...(nativeModulesInitData && { nativeModulesInitData }),
      mainThreadMessagePort: this.#channel.port2,
      systemInfo,
      initData: initData as Cloneable,
      cardType,
      customSections,
    };
    this.#worker.receiver.postMessage(message, [this.#channel.port2]);
    void Promise.resolve()
      .then(() => this.addChunks(this.#init.entryTemplateUrl, manifest))
      .then(() => {
        if (this.#disposal !== undefined || this.#left) return;
        registerHandlers(this.#rpc, this.#host);
        this.#running = settled(
          this.#rpc.invoke(BackgroundThreadStartEndpoint, []),
        );
      });
  }

  /** Tells the Worker the scripts of the container a script names by `name`. */
  addChunks(name: string, manifest: Record<string, string>): Promise<void> {
    return this.#rpc.invoke(updateBTSChunkEndpoint, [name, manifest]);
  }

  publishEvent(handler: string, event: unknown): void {
    this.#rpc.invoke(publishEventEndpoint, [
      handler,
      event as LynxCrossThreadEvent,
    ]);
  }

  publicComponentEvent(
    componentId: string,
    handler: string,
    event: unknown,
  ): void {
    this.#rpc.invoke(publicComponentEventEndpoint, [
      componentId,
      handler,
      event as LynxCrossThreadEvent,
    ]);
  }

  dispatchContextEvent({ type, data }: ContextMessage): void {
    this.#rpc.invoke(dispatchCoreContextOnBackgroundEndpoint, [
      { type, data: data as Cloneable },
    ]);
  }

  sendGlobalEvent(name: string, params: unknown[]): void {
    this.#rpc.invoke(sendGlobalEventEndpoint, [name, params as Cloneable[]]);
  }

  updateData(data: unknown, processorName: string): Promise<void> {
    return this.#rpc.invoke(updateDataEndpoint, [
      data as Cloneable,
      { processorName },
    ]);
  }

  updateGlobalProps(props: unknown): void {
    this.#rpc.invoke(updateGlobalPropsEndpoint, [props as Cloneable]);
  }

  dispatchIntersectionObserverEvent(
    observerId: number,
    callbackId: number,
    entry: IntersectionObserverPayload,
  ): void {
    this.#rpc.invoke(dispatchIntersectionObserverEventEndpoint, [
      observerId,
      callbackId,
      entry,
    ]);
  }

  dispatchI18nResource(resource: unknown): void {
    this.#rpc.invoke(dispatchI18nResourceEndpoint, [resource as Cloneable]);
  }

  sendDevtoolEvent(type: string, data: Cloneable): void {
    this.#rpc.invoke(dispatchDevtoolEventOnBackgroundEndpoint, [
      { type, data },
    ]);
  }

  sendNativeModuleEvent(module: string, data: unknown): void {
    this.#rpc.invoke(dispatchNativeModuleEventEndpoint, [module, data]);
  }

  dispatchNapiModule(data: Cloneable): void {
    this.#rpc.invoke(dispatchNapiModuleEndpoint, [data]);
  }

  /** Whether the card runs in the Worker, so that its end is waited for. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Ends the card in its Worker and leaves the Worker; a second call answers the first one's promise. */
  dispose(): Promise<void> {
    return this.#disposal ??= this.#end();
  }

  async #end(): Promise<void> {
    if (this.#running !== undefined && !this.#left) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DISPOSE_DEADLINE_MS);
      });
      const disposed = this.#running.then(() =>
        settled(this.#rpc.invoke(disposeEndpoint, []))
      );
      await Promise.race([disposed, deadline]);
      clearTimeout(timer);
    }
    this.leave();
  }

  /** Leaves at once, for a frame that is going away: whatever is posted must be posted in this call. */
  hide(): void {
    if (this.#running !== undefined && !this.#left) {
      void settled(this.#rpc.invoke(disposeEndpoint, []));
    }
    this.leave();
  }

  /** Leaves the Worker without a word to the card. */
  leave(): void {
    if (this.#left) return;
    this.#left = true;
    this.#worker.leave();
    this.#channel.port1.close();
    this.#revoke();
  }

  #revoke(): void {
    for (const url of this.#urls.splice(0)) URL.revokeObjectURL(url);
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

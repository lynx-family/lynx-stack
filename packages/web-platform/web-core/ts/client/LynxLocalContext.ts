import type {
  ContextCrossThreadEvent,
  LynxContextEventTarget,
} from '../types/index.js';
import { DispatchEventResult } from './LynxCrossThreadContext.js';

export class LynxLocalContext extends EventTarget
  implements LynxContextEventTarget
{
  #disposed = false;
  onTriggerEvent?: (event: ContextCrossThreadEvent) => void;

  constructor(private readonly origin: 'JSContext' | 'CoreContext') {
    super();
  }

  // @ts-expect-error Lynx dispatch takes a plain event and returns a numeric status.
  override dispatchEvent({ type, data }: ContextCrossThreadEvent): number {
    if (!this.#disposed) {
      const event = Object.assign(new Event(type), {
        data,
        origin: this.origin,
      });
      this.onTriggerEvent?.(event);
      if (!this.#disposed) super.dispatchEvent(event);
    }
    return DispatchEventResult.NotCanceled;
  }

  postMessage(data: ContextCrossThreadEvent['data']): void {
    this.dispatchEvent({ type: 'message', data });
  }

  dispose(): void {
    this.#disposed = true;
    delete this.onTriggerEvent;
  }
}

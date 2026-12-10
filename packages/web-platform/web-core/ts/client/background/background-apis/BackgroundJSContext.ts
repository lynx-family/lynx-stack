import type {
  ContextCrossThreadEvent,
  LynxContextEventTarget,
} from '../../../types/index.js';
import { DispatchEventResult } from '../../LynxCrossThreadContext.js';

export class BackgroundJSContext implements LynxContextEventTarget {
  #target: EventTarget | undefined = new EventTarget();
  onTriggerEvent?: (event: ContextCrossThreadEvent) => void;

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.#target?.addEventListener(type, listener);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.#target?.removeEventListener(type, listener);
  }

  dispatchEvent({ type, data }: ContextCrossThreadEvent): number {
    if (this.#target) {
      const event = Object.assign(new Event(type), {
        data,
        origin: 'JSContext',
      });
      this.onTriggerEvent?.(event);
      this.#target?.dispatchEvent(event);
    }
    return DispatchEventResult.NotCanceled;
  }

  postMessage(data: ContextCrossThreadEvent['data']): void {
    this.dispatchEvent({ type: 'message', data });
  }

  dispose(): void {
    this.#target = undefined;
    delete this.onTriggerEvent;
  }
}

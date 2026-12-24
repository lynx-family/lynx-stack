import type { PageConfig } from '../../types/PageConfig.js';
import type { TransferredResponse } from '../../types/FetchEvent.js';

export interface DecodeWorkerMessage {
  type: string;
  url: string;
  decodeKey?: string;
}

export interface InitMessage extends DecodeWorkerMessage {
  type: 'init';
  wasmModule: WebAssembly.Module;
}

export interface LoadTemplateMessage extends DecodeWorkerMessage {
  type: 'load';
  fetchUrl: string;
  transformVW: boolean;
  transformVH: boolean;
  transformREM: boolean;
  transformSP: boolean;
  overrideConfig?: Record<string, string>;
  /**
   * The response a `fetch` event listener gave for `fetchUrl`. Without it the
   * worker fetches `fetchUrl` itself.
   */
  response?: TransferredResponse;
}

export interface MarkupSourceMessage {
  type: 'markupSource';
  src: string;
  response?: TransferredResponse;
}

export interface MarkupStylesMessage {
  type: 'markupStyles';
  sources: (string | Blob)[];
  entryName?: string;
  enableCSSSelector: boolean;
  transforms: [boolean, boolean, boolean, boolean];
}

export interface SectionMessage extends DecodeWorkerMessage {
  type: 'section';
  label: number;
  data: any;
  config?: PageConfig;
}

export interface ErrorMessage extends DecodeWorkerMessage {
  type: 'error';
  error: string;
}

export interface DoneMessage extends DecodeWorkerMessage {
  type: 'done';
}

export interface HeartbreakMessage {
  type: 'heartbreak';
}

export interface ReadyMessage {
  type: 'ready';
}

export type WorkerMessage =
  | LoadTemplateMessage
  | HeartbreakMessage
  | MarkupSourceMessage
  | MarkupStylesMessage;
export type MainMessage =
  | SectionMessage
  | ErrorMessage
  | DoneMessage
  | HeartbreakMessage
  | ReadyMessage;

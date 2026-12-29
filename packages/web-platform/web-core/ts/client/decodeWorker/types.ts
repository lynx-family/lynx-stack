import type { PageConfig } from '../../types/PageConfig.js';
import type { TransferredResponse } from '../../types/FetchEvent.js';
import type { TemplateSectionLabel } from '../../constants.js';
import type { DecodedStyleSheet } from '../../../binary/client/client.js';

export interface DecodeWorkerMessage {
  type: string;
  url: string;
}

export interface InitMessage extends DecodeWorkerMessage {
  type: 'init';
  wasmModule: WebAssembly.Module;
}

/**
 * Asks the worker to load a bundle. The worker answers with a
 * {@link SectionMessage} per section and then a {@link DoneMessage}, or with an
 * {@link ErrorMessage}, all with the `url` of this message. That `url` is the
 * only identity of a load, so do not start a second load of a `url` before the
 * first one is done.
 */
export interface LoadTemplateMessage extends DecodeWorkerMessage {
  type: 'load';
  /** The absolute url to fetch. */
  fetchUrl: string;
  transformVW: boolean;
  transformVH: boolean;
  transformREM: boolean;
  transformSP: boolean;
  /** Entries that replace those of the bundle's page configuration. */
  overrideConfig?: Record<string, string>;
  /**
   * The response a `fetch` event listener gave for `fetchUrl`. Without it the
   * worker fetches `fetchUrl` itself.
   */
  response?: TransferredResponse;
  /**
   * The sections to post as the bytes they have in the bundle, as a
   * {@link RawSectionMessage}, instead of decoded. `CustomSectionsStyleInfo` is
   * posted only when it is listed.
   *
   * A load that lists `StyleInfo` does not need the worker's Wasm module. A JSON
   * artifact has no section bytes, so loading one with a section listed here
   * ends with an {@link ErrorMessage}.
   *
   * @defaultValue `undefined`, every section is decoded
   */
  rawSections?: readonly TemplateSectionLabel[];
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

/**
 * The `data` of a decoded section, by its label.
 */
export interface DecodedSectionData {
  /** The page configuration, with the `overrideConfig` of the load applied. */
  [TemplateSectionLabel.Configurations]: PageConfig;
  /** The styles as browser CSS. */
  [TemplateSectionLabel.StyleInfo]: DecodedStyleSheet;
  /** The `blob:` url of each main thread script, wrapped in a function. */
  [TemplateSectionLabel.LepusCode]: Record<string, string>;
  /** The `blob:` url of each background thread script. */
  [TemplateSectionLabel.Manifest]: Record<string, string>;
  /** UTF-16 JSON, or the parsed object when it comes from a JSON artifact. */
  [TemplateSectionLabel.CustomSections]: ArrayBuffer | Record<string, unknown>;
  /** The bytes of the section, which the worker does not decode. */
  [TemplateSectionLabel.ElementTemplates]: Uint8Array;
}

/**
 * A section that the worker decoded.
 */
export interface DecodedSectionMessage<
  Label extends keyof DecodedSectionData = keyof DecodedSectionData,
> extends DecodeWorkerMessage {
  type: 'section';
  label: Label;
  data: DecodedSectionData[Label];
  /** Set for `StyleInfo` and `LepusCode`. */
  config?: PageConfig;
}

/**
 * A section listed in {@link LoadTemplateMessage.rawSections}.
 */
export interface RawSectionMessage<
  Label extends TemplateSectionLabel = TemplateSectionLabel,
> extends DecodeWorkerMessage {
  type: 'section';
  label: Label;
  /** The bytes of the section, in a buffer of their own. */
  data: Uint8Array;
  /**
   * The page configuration, with the `overrideConfig` of the load applied. It
   * is empty for a section that comes before `Configurations` in the bundle.
   */
  config: Partial<PageConfig>;
}

/**
 * A section of a loading bundle. Its `label` tells the type of its `data`.
 *
 * @typeParam Raw - The labels listed in
 * {@link LoadTemplateMessage.rawSections}, whose `data` is a `Uint8Array`.
 */
export type SectionMessage<Raw extends TemplateSectionLabel = never> = {
  [Label in TemplateSectionLabel]: Label extends Raw ? RawSectionMessage<Label>
    : Label extends keyof DecodedSectionData ? DecodedSectionMessage<Label>
    : never;
}[TemplateSectionLabel];

/**
 * The load of `url` failed. No other message of this load follows.
 */
export interface ErrorMessage extends DecodeWorkerMessage {
  type: 'error';
  error: string;
}

/**
 * Every section of `url` was posted.
 */
export interface DoneMessage extends DecodeWorkerMessage {
  type: 'done';
}

/**
 * The periodic message of the worker. The worker sends the next one only after
 * the page posts this message back.
 */
export interface HeartbreakMessage {
  type: 'heartbreak';
}

/**
 * The first message of the worker. Post nothing to the worker before it.
 */
export interface ReadyMessage {
  type: 'ready';
}

/** The messages a page posts to the worker. */
export type WorkerMessage =
  | LoadTemplateMessage
  | HeartbreakMessage
  | MarkupSourceMessage
  | MarkupStylesMessage;
/**
 * The messages the worker posts to the page.
 *
 * @typeParam Raw - The labels listed in
 * {@link LoadTemplateMessage.rawSections}.
 */
export type MainMessage<Raw extends TemplateSectionLabel = never> =
  | SectionMessage<Raw>
  | ErrorMessage
  | DoneMessage
  | HeartbreakMessage
  | ReadyMessage;

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Every bundle a view fetches for its card: binary `.web.bundle` archives are
// sliced directly in memory with zero extra Worker thread, while buildless Lynx
// XML cards are compiled lazily inside the shared `engine-worker` and then
// sliced by the same binary reader.
//
// One load of a URL runs at a time and the next waits for its end. The `fetch`
// event of a load that waits has been fired: a listener hears every view at
// once. Nothing is kept of a bundle after its load.
//
// A Lynx XML card may name scripts and style sheets by URL, or have several
// scripts of one thread, which run in order. Neither is supported yet, and the
// load of such a card fails with an error that says so.

import {
  dispatchFetchEvent,
  templateAcceptHeader,
  TemplateSectionLabel,
} from '@lynx-js/web-core/decode-worker/client';
import type {
  ResponseBodyPortMessage,
  TransferableResponse,
} from '@lynx-js/web-core/decode-worker/client';

import { compileXmlInEngineWorker } from './engine-worker.js';
import type { BundleSections, LoadedBundle, Transferring } from './protocol.js';

/** The end of the last load of a URL that has not ended. */
const ends = new Map<string, Promise<void>>();

const UNSUPPORTED_RESOURCES =
  'this card names a script or style sheet by URL, or has several scripts of one thread, which web-core-wasm does not support yet';

const MAGIC_HEADER_0 = 0x4152_4453;
const MAGIC_HEADER_1 = 0x464f_5257;
const utf8Decoder = new TextDecoder();
const utf16Decoder = new TextDecoder('utf-16le');

function revokeScripts({ manifest }: LoadedBundle): void {
  for (const url of Object.values(manifest)) URL.revokeObjectURL(url);
}

function isBinaryBundle(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );
  return view.getUint32(0, true) === MAGIC_HEADER_0
    && view.getUint32(4, true) === MAGIC_HEADER_1;
}

function startsXMLDocument(source: string): boolean {
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (
      character === ' '
      || character === '\t'
      || character === '\n'
      || character === '\r'
      || character === '\f'
    ) {
      continue;
    }
    return character === '<';
  }
  return false;
}

function streamFromPort(port: MessagePort): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      port.onmessage = ({ data }: MessageEvent<ResponseBodyPortMessage>) => {
        switch (data.type) {
          case 'chunk':
            controller.enqueue(data.chunk);
            break;
          case 'done':
            port.close();
            controller.close();
            break;
          case 'error':
            port.close();
            controller.error(new TypeError(data.message));
            break;
        }
      };
    },
    cancel() {
      port.postMessage({ type: 'cancel' });
      port.close();
    },
  });
}

function decodeManifestUrls(
  buffer: Uint8Array,
  url: string,
): Record<string, string> {
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  if (buffer.byteLength < 4) throw new Error('Buffer too short for count');
  const count = view.getUint32(0, true);
  let offset = 4;
  const manifest: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    if (buffer.byteLength < offset + 4) {
      throw new Error('Buffer too short for key length');
    }
    const keyLen = view.getUint32(offset, true);
    offset += 4;
    if (buffer.byteLength < offset + keyLen) {
      throw new Error('Buffer too short for key');
    }
    const key = utf8Decoder.decode(buffer.subarray(offset, offset + keyLen));
    offset += keyLen;
    if (buffer.byteLength < offset + 4) {
      throw new Error('Buffer too short for value length');
    }
    const valLen = view.getUint32(offset, true);
    offset += 4;
    if (buffer.byteLength < offset + valLen) {
      throw new Error('Buffer too short for value');
    }
    const code = buffer.subarray(offset, offset + valLen);
    offset += valLen;
    const blob = new Blob(
      [code as unknown as BlobPart, '//# sourceURL=', url, '/', key],
      { type: 'text/javascript; charset=utf-8' },
    );
    manifest[key] = URL.createObjectURL(blob);
  }
  return manifest;
}

function parseBinaryBundle(
  url: string,
  bytes: Uint8Array,
): LoadedBundle {
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );
  if (bytes.byteLength < 12) {
    throw new Error('Unexpected EOF reading version');
  }
  const version = view.getUint32(8, true);
  if (version > 1) {
    throw new Error(`Unsupported version: ${String(version)}`);
  }
  const sections: BundleSections = {};
  let manifest: Record<string, string> = {};
  try {
    let at = 12;
    while (at < bytes.byteLength) {
      if (at + 8 > bytes.byteLength) {
        throw new Error('Unexpected EOF reading section length');
      }
      const label = view.getUint32(at, true);
      const length = view.getUint32(at + 4, true);
      at += 8;
      if (at + length > bytes.byteLength) {
        throw new Error(
          `Unexpected EOF reading section content. Expected ${
            String(length)
          } bytes.`,
        );
      }
      const content = bytes.subarray(at, at + length);
      at += length;
      switch (label) {
        case TemplateSectionLabel.Manifest:
          manifest = decodeManifestUrls(content, url);
          break;
        case TemplateSectionLabel.StyleInfo:
          sections.styleInfo = content.slice();
          break;
        case TemplateSectionLabel.LepusCode:
          sections.lepusCode = content.slice();
          break;
        case TemplateSectionLabel.CustomSections:
          sections.customSections = content.slice();
          break;
        case TemplateSectionLabel.ElementTemplates:
          break;
        case TemplateSectionLabel.Configurations: {
          const parsed = JSON.parse(utf16Decoder.decode(content)) as {
            lynxXMLResources?: string;
          };
          sections.config = JSON.stringify(parsed);
          break;
        }
        case TemplateSectionLabel.CustomSectionsStyleInfo:
          sections.customSectionsStyleInfo = content.slice();
          break;
        default:
          throw new Error(`Unknown section label: ${String(label)}`);
      }
    }
    const { lynxXMLResources } = JSON.parse(sections.config ?? '{}') as {
      lynxXMLResources?: string;
    };
    if (lynxXMLResources !== undefined) {
      throw new Error(UNSUPPORTED_RESOURCES);
    }
    return { sections, manifest };
  } catch (error) {
    revokeScripts({ sections, manifest });
    throw error;
  }
}

async function parseBundleBytes(
  url: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<LoadedBundle> {
  if (bytes.byteLength === 0) {
    throw new Error('Empty stream');
  }
  if (isBinaryBundle(bytes)) {
    return parseBinaryBundle(url, bytes);
  }
  if (bytes[0] === 123) {
    throw new Error(
      `Cannot post raw sections of ${url}: it is a JSON artifact, which has no section bytes.`,
    );
  }
  const source = utf8Decoder.decode(bytes);
  if (!startsXMLDocument(source)) {
    const headHex = Array.from(
      bytes.subarray(0, 8),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join(' ');
    throw new Error(
      `Invalid Magic Header: not a Lynx bundle, and not a Lynx XML markup card`
        + ` either - the content does not begin a tag. First bytes: ${headHex}`,
    );
  }
  const compiled = await compileXmlInEngineWorker(source);
  return parseBinaryBundle(url, compiled);
}

/** Runs `load` when the loads of `url` before it have ended. */
function inTurn<T>(url: string, load: () => Promise<T>): Promise<T> {
  const result = (ends.get(url) ?? Promise.resolve()).then(load);
  const ended = (): void => {
    if (ends.get(url) === end) ends.delete(url);
  };
  const end = result.then(ended, ended);
  ends.set(url, end);
  return result;
}

async function readBytes(
  url: string,
  answered: TransferableResponse | undefined,
): Promise<Uint8Array<ArrayBuffer>> {
  if (answered !== undefined) {
    const { body, status, statusText } = answered.response;
    if (!body || status !== 200) {
      throw new Error(`Failed to fetch template: ${statusText}`);
    }
    const stream = body.type === 'stream'
      ? body.stream
      : streamFromPort(body.port);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const response = await fetch(url, {
    headers: { Accept: templateAcceptHeader },
  });
  if (!response.body || response.status !== 200) {
    throw new Error(`Failed to fetch template: ${response.statusText}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** The bundle at the absolute `url`, through the `fetch` event of `host` and direct binary decode (compiling Lynx XML inside the shared engine Worker). */
export async function loadBundle(
  host: EventTarget,
  url: string,
): Promise<LoadedBundle> {
  const request = new Request(url, {
    headers: { Accept: templateAcceptHeader },
  });
  const answered = await dispatchFetchEvent(host, request);
  return inTurn(url, async () => {
    const bytes = await readBytes(url, answered);
    return parseBundleBytes(url, bytes);
  });
}

/**
 * The sections of the bundle that `bytes` are, as one from the absolute `url`:
 * nothing is fetched and no `fetch` event dispatched. Its background scripts
 * are not kept.
 */
export async function decodeBundle(
  url: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<BundleSections> {
  const bundle = await inTurn(url, () => parseBundleBytes(url, bytes));
  revokeScripts(bundle);
  return bundle.sections;
}

/**
 * What the listeners of the `fetch` event of `host` give for the absolute
 * `url` a background script loads, as web-core's handler answers it: nothing
 * when none responds.
 */
export async function viewFetchEvent(
  host: EventTarget,
  url: string,
): Promise<Transferring> {
  try {
    const answer = dispatchFetchEvent(host, new Request(url));
    if (answer === undefined) return { data: undefined };
    const { response, transfer } = await answer;
    return { data: { response }, transfer };
  } catch (error) {
    return { data: { error: (error as Error).message } };
  }
}

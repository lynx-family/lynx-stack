/**
 * The body of the bundle loading worker. It fetches a bundle for each
 * `LoadTemplateMessage` posted to it and posts its sections back. The messages
 * are in `@lynx-js/web-core/decode-worker/client`.
 *
 * @experimental The messages of this worker may change in a minor release.
 *
 * @packageDocumentation
 */

import {
  TemplateSectionLabel,
  MagicHeader0,
  MagicHeader1,
  templateAcceptHeader,
} from '../../constants.js';
import { reviveResponse } from '../transferredResponse.js';
import type {
  InitMessage,
  LoadTemplateMessage,
  WorkerMessage,
  MarkupStylesMessage,
  MarkupSourceMessage,
  MainMessage,
} from './types.js';

import { wasmInstance } from '../wasm.js';
import type { DecodedStyleSheet } from '../../../binary/client/client.js';
import type { PageConfig } from '../../types/PageConfig.js';

let wasmModuleLoadedResolve: () => void;
const wasmModuleLoadedPromise: Promise<void> = new Promise((resolve) => {
  wasmModuleLoadedResolve = resolve;
});

import { loadStyleFromJSON } from './cssLoader.js';
import { decodeBinaryMap } from '../../common/decodeUtils.js';

import { MTS_CODE_WRAPPER_PREFIX } from '../../common/markupResource.js';

/**
 * The bundle compiler, loaded only when a markup (buildless Lynx XML) card
 * actually arrives.
 *
 * This is `@lynx-js/web-core/encode`'s own `encodeLynxXML` - the function the
 * build uses - reached through its source module rather than reimplemented. It is
 * heavy: a CSS parser (`@lynx-js/css-serializer`, which re-exports `css-tree`)
 * plus the `binary/encode` wasm, a few hundred kilobytes a card built ahead of
 * time never needs.
 *
 * It must stay behind this lazy `import()`. `TemplateManager` requests this worker
 * with `webpackPrefetch`, `webpackPreload` and `fetchPriority: "high"`, so
 * anything imported statically here is eagerly fetched for *every* card; the magic
 * comments below undo those inherited hints for this one chunk. Nothing in
 * `decodeWorker/` may import `ts/encode/` statically.
 *
 * Reaching the encoder from a browser bundle at all is what #3589 made possible:
 * `binary/encode`'s glue used to load its wasm through `node:fs` and is now
 * generated with `wasm-bindgen --target bundler`, which a bundler resolves on
 * either platform.
 */
const loadMarkupEncoder = () =>
  import(
    /* webpackChunkName: "web-core-markup-encoder" */
    /* webpackMode: "lazy" */
    /* webpackFetchPriority: "low" */
    /* webpackPrefetch: false */
    /* webpackPreload: false */
    '../../encode/xmlToTasmJSON.js'
  );

const HEARTBREAK_INTERVAL_MS = 1000;
let heartbreakTimer: ReturnType<typeof setTimeout> | undefined;

class StreamReader {
  #reader: ReadableStreamDefaultReader<Uint8Array>;
  #buffer: Uint8Array = new Uint8Array(0);

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.#reader = reader;
  }

  async read(size: number): Promise<Uint8Array | null> {
    if (this.#buffer.length >= size) {
      const result = this.#buffer.slice(0, size);
      this.#buffer = this.#buffer.slice(size);
      return result;
    }

    while (this.#buffer.length < size) {
      const { done, value } = await this.#reader.read();

      if (value) {
        const newBuffer = new Uint8Array(this.#buffer.length + value.length);
        newBuffer.set(this.#buffer);
        newBuffer.set(value, this.#buffer.length);
        this.#buffer = newBuffer;
      }

      if (done) {
        break;
      }
    }

    if (this.#buffer.length < size) {
      if (this.#buffer.length === 0) {
        return null;
      }
      throw new Error(
        `Unexpected end of stream. Expected ${size} bytes, got ${this.#buffer.length}`,
      );
    }

    const result = this.#buffer.slice(0, size);
    this.#buffer = this.#buffer.slice(size);
    return result;
  }

  async readRest(): Promise<Uint8Array> {
    while (true) {
      const { done, value } = await this.#reader.read();
      if (value) {
        const newBuffer = new Uint8Array(this.#buffer.length + value.length);
        newBuffer.set(this.#buffer);
        newBuffer.set(value, this.#buffer.length);
        this.#buffer = newBuffer;
      }
      if (done) {
        break;
      }
    }
    const result = this.#buffer;
    this.#buffer = new Uint8Array(0);
    return result;
  }
}

function decodeJSONMap<T>(buffer: Uint8Array): Record<string, T> {
  const utf16Array = new Uint16Array(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength / 2,
  );
  let jsonString = '';
  const CHUNK_SIZE = 8192;
  for (let i = 0; i < utf16Array.length; i += CHUNK_SIZE) {
    jsonString += String.fromCharCode.apply(
      null,
      utf16Array.subarray(i, i + CHUNK_SIZE) as unknown as number[],
    );
  }

  return JSON.parse(jsonString);
}

/** The main thread section of a lazy bundle built for `lynx.fetchBundle`. */
const LAZY_BUNDLE_MAIN_THREAD_SECTION = 'main-thread';

/** What the text of that section starts with: an uncalled function. */
const LAZY_BUNDLE_FACTORY_START = '(function (';

/**
 * Whether a chunk of a bundle loaded with `lynx.fetchBundle` is the factory of
 * a lazy bundle, `(function (globDynamicComponentEntry) {...})`, or the empty
 * `(function () {})` of a lazy bundle without main thread code.
 *
 * The name alone does not tell: an external library may name an entry
 * `main-thread` too, and its chunk is a list of statements.
 */
function isLazyBundleFactory(key: string, code: Uint8Array): boolean {
  return key === LAZY_BUNDLE_MAIN_THREAD_SECTION
    && new TextDecoder().decode(
        code.subarray(0, LAZY_BUNDLE_FACTORY_START.length),
      ) === LAZY_BUNDLE_FACTORY_START;
}

/**
 * The text put before a `LepusCode` chunk, so that evaluating the chunk leaves
 * in `module.exports` what its consumer reads.
 */
function getLepusChunkPrefix(
  key: string,
  code: Uint8Array,
  config: Partial<PageConfig>,
): string {
  if (config['isExternalBundle'] === 'true') {
    // `lynx.loadScript` returns the factory of a lazy bundle, which its
    // consumer calls. A library chunk is CommonJS-style: it writes to
    // `exports` or `module.exports`.
    return isLazyBundleFactory(key, code)
      ? 'module.exports='
      : 'var exports=(module.exports={}); ';
  }
  return getComponentChunkPrefix(code, config);
}

/**
 * A lazy component loaded with `__QueryComponent` is an expression. A card's
 * own chunk is run for its side effects.
 *
 * The chunk of a lazy bundle without main thread code is empty, for example
 * when it holds only data. There is nothing to assign then, and
 * `module.exports=` alone is a syntax error.
 */
function getComponentChunkPrefix(
  code: string | Uint8Array,
  config: Partial<PageConfig>,
): string {
  return config['isLazy'] === 'true' && code.length > 0
    ? 'module.exports='
    : '';
}

/**
 * Posts a decoded `StyleInfo` section. The style content goes as strings, which
 * the main thread hands to its `<style>` elements without a copy in its own
 * linear memory, and the CSS OG map as a transferred buffer.
 */
function postStyleSheet(
  url: string,
  styleSheet: DecodedStyleSheet,
  config: Partial<PageConfig>,
) {
  postMessage(
    {
      type: 'section',
      label: TemplateSectionLabel.StyleInfo,
      url,
      data: styleSheet,
      config,
    } as MainMessage,
    {
      transfer: styleSheet.cssOgMap ? [styleSheet.cssOgMap.buffer] : [],
    },
  );
}

function postHeartbreak() {
  postMessage({ type: 'heartbreak' } as MainMessage);
}

function unrefTimer(timer: ReturnType<typeof setTimeout>) {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref: () => void }).unref();
  }
}

function scheduleHeartbreak() {
  if (heartbreakTimer !== undefined) {
    return;
  }
  heartbreakTimer = setTimeout(() => {
    heartbreakTimer = undefined;
    postHeartbreak();
  }, HEARTBREAK_INTERVAL_MS);
  unrefTimer(heartbreakTimer);
}

self.onmessage = async (
  event: MessageEvent<WorkerMessage | InitMessage>,
) => {
  const data = event.data;
  if (data.type === 'init') {
    const { wasmModule } = data;
    wasmInstance.initSync({ module: wasmModule });
    wasmModuleLoadedResolve();
  } else if (data.type === 'heartbreak') {
    scheduleHeartbreak();
  } else if (data.type === 'markupSource' || data.type === 'markupStyles') {
    await handleMarkupRequest(data, event.ports[0]!);
  } else if (data.type === 'load') {
    const {
      url,
      fetchUrl,
      overrideConfig,
      transformVW,
      transformVH,
      transformREM,
      transformSP,
      response: respondedResponse,
      rawSections,
    } = data;
    try {
      // A `fetch` event listener on the main thread may have answered the
      // request; its body is still read and decoded here.
      const response = respondedResponse
        ? reviveResponse(respondedResponse)
        : await fetch(fetchUrl, {
          headers: {
            'Accept': templateAcceptHeader,
          },
        });
      if (!response.body || response.status !== 200) {
        throw new Error(`Failed to fetch template: ${response.statusText}`);
      }
      const reader = response.body.getReader();
      await handleStream(
        url,
        reader,
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        overrideConfig,
        rawSections,
      );
      postMessage({ type: 'done', url } as MainMessage);
    } catch (error) {
      postMessage(
        { type: 'error', url, error: (error as Error).message } as MainMessage,
      );
    }
  }
};
async function handleStream(
  url: string,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  transformVW: boolean,
  transformVH: boolean,
  transformREM: boolean,
  transformSP: boolean,
  overrideConfig?: Partial<PageConfig>,
  rawSections?: LoadTemplateMessage['rawSections'],
) {
  const streamReader = new StreamReader(reader);
  let config: Partial<PageConfig> = {};

  // 1. Check MagicHeader
  const headerBytes = await streamReader.read(8);
  if (!headerBytes) {
    throw new Error('Empty stream');
  }

  // Check if JSON (starts with {)
  if (headerBytes[0] === 123) {
    if (rawSections?.length) {
      throw new Error(
        `Cannot post raw sections of ${url}: it is a JSON artifact, which has no section bytes.`,
      );
    }
    const rest = await streamReader.readRest();
    const decoder = new TextDecoder();
    const jsonStr = decoder.decode(headerBytes) + decoder.decode(rest);
    const json = JSON.parse(jsonStr);
    await handleJSON(
      json,
      url,
      transformVW,
      transformVH,
      transformREM,
      transformSP,
      overrideConfig,
    );
    return;
  }

  const view = new DataView(
    headerBytes.buffer,
    headerBytes.byteOffset,
    headerBytes.byteLength,
  );
  const magic0 = view.getUint32(0, true);
  const magic1 = view.getUint32(4, true);
  if (magic0 !== MagicHeader0 || magic1 !== MagicHeader1) {
    // Neither a bundle nor JSON, so the one artifact shape left is a Lynx XML
    // markup card. It arrives here rather than being sniffed for up front
    // because it is the only shape that cannot be streamed - the XML parser has
    // no incremental mode - and making every artifact pay for a look-ahead in
    // order to route the one that does not stream had it backwards. By this
    // point the header is already in hand and nothing has to be replayed.
    await handleMarkup(
      headerBytes,
      await streamReader.readRest(),
      url,
      transformVW,
      transformVH,
      transformREM,
      transformSP,
      overrideConfig,
      rawSections,
    );
    return;
  }

  // 2. Check Version
  const versionBytes = await streamReader.read(4);
  if (!versionBytes) {
    throw new Error('Unexpected EOF reading version');
  }
  const versionView = new DataView(
    versionBytes.buffer,
    versionBytes.byteOffset,
    versionBytes.byteLength,
  );
  const version = versionView.getUint32(0, true);
  if (version > 1) {
    throw new Error(`Unsupported version: ${version}`);
  }

  // 3. Read Sections
  while (true) {
    const labelBytes = await streamReader.read(4);
    if (!labelBytes) {
      break; // EOF
    }
    const labelView = new DataView(
      labelBytes.buffer,
      labelBytes.byteOffset,
      labelBytes.byteLength,
    );
    const label = labelView.getUint32(0, true);

    const lengthBytes = await streamReader.read(4);
    if (!lengthBytes) {
      throw new Error('Unexpected EOF reading section length');
    }
    const lengthView = new DataView(
      lengthBytes.buffer,
      lengthBytes.byteOffset,
      lengthBytes.byteLength,
    );
    const length = lengthView.getUint32(0, true);

    const content = await streamReader.read(length);
    if (!content) {
      throw new Error(
        `Unexpected EOF reading section content. Expected ${length} bytes.`,
      );
    }

    // Read even when it is posted raw, as the other sections depend on it.
    if (label === TemplateSectionLabel.Configurations) {
      config = overrideConfig
        ? { ...decodeJSONMap<string>(content), ...overrideConfig }
        : decodeJSONMap<string>(content);
    }

    if (rawSections?.includes(label as TemplateSectionLabel)) {
      postMessage(
        { type: 'section', label, url, data: content, config } as MainMessage<
          TemplateSectionLabel
        >,
        [content.buffer],
      );
      continue;
    }

    switch (label) {
      case TemplateSectionLabel.Configurations: {
        postMessage(
          { type: 'section', label, url, data: config } as MainMessage,
        );
        break;
      }
      case TemplateSectionLabel.StyleInfo: {
        await wasmModuleLoadedPromise;
        postStyleSheet(
          url,
          wasmInstance.decode_style_sheet(
            content,
            config['isLazy'] === 'true' ? url : undefined,
            config['enableCSSSelector'] === 'true',
            transformVW,
            transformVH,
            transformREM,
            transformSP,
          ),
          config,
        );
        break;
      }
      case TemplateSectionLabel.LepusCode: {
        const codeMap = decodeBinaryMap(content);
        const blobMap: Record<string, string> = {};
        for (const [key, code] of Object.entries(codeMap)) {
          const blob = new Blob([
            MTS_CODE_WRAPPER_PREFIX,
            getLepusChunkPrefix(key, code, config),
            code as unknown as BlobPart,
            ' \n })()\n//# sourceURL=',
            url,
            '/',
            key,
            '\n',
          ], {
            type: 'text/javascript; charset=utf-8',
          });
          blobMap[key] = URL.createObjectURL(blob);
        }
        postMessage(
          { type: 'section', label, url, data: blobMap, config } as MainMessage,
        );
        break;
      }
      case TemplateSectionLabel.ElementTemplates: {
        postMessage(
          { type: 'section', label, url, data: content } as MainMessage,
          [content.buffer],
        );
        break;
      }
      case TemplateSectionLabel.CustomSections: {
        postMessage(
          { type: 'section', label, url, data: content.buffer } as MainMessage,
          {
            transfer: [content.buffer],
          },
        );
        break;
      }
      case TemplateSectionLabel.Manifest: {
        const codeMap = decodeBinaryMap(content);
        const blobMap: Record<string, string> = {};
        for (const [key, code] of Object.entries(codeMap)) {
          const blob = new Blob([
            code as unknown as BlobPart,
            '//# sourceURL=',
            url,
            '/',
            key,
          ], {
            type: 'text/javascript; charset=utf-8',
          });
          blobMap[key] = URL.createObjectURL(blob);
        }
        postMessage(
          { type: 'section', label, url, data: blobMap } as MainMessage,
        );
        break;
      }
      case TemplateSectionLabel.CustomSectionsStyleInfo: {
        // Encoded for the style engine, not consumed by the runtime yet.
        break;
      }
      default:
        throw new Error(`Unknown section label: ${label}`);
    }
  }
}

/**
 * Whether the text begins an XML document, i.e. its first non-whitespace
 * character opens a tag.
 *
 * This is not a sniff and nothing is routed by it: by the time it runs the
 * artifact has already been classified as markup, by elimination. It exists only
 * so that {@link handleMarkup} can tell the two failures apart - a document the
 * author wrote wrong, and bytes that were never a Lynx artifact of any kind.
 *
 * The rule is deliberately the parser's own precondition rather than a new one:
 * `parseLynxXML` skips a BOM (already stripped by `TextDecoder` here) and the
 * same ASCII whitespace set, then accepts a leading comment, `<!doctype lynx>`
 * or `<lynx`. Anything this rejects would have been rejected there too, one
 * step later and with a message about a missing root element.
 */
function startsXMLDocument(source: string): boolean {
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (
      character === ' ' || character === '\t' || character === '\n'
      || character === '\r' || character === '\f'
    ) {
      continue;
    }
    return character === '<';
  }
  return false;
}

/**
 * Compiles a Lynx XML markup card into a bundle and loads that, the artifact
 * shape reached by elimination.
 *
 * A markup card is not a third kind of artifact. It is compiled here, in the
 * browser, by the same `encodeLynxXML` a build would run, into the same
 * `.web.bundle` bytes a build would emit - magic header, version, and the five
 * sections in the encoder's order - and those bytes are then handed back to
 * {@link handleStream}. Every section is read by the reader that already exists,
 * so there is no markup-specific decoding anywhere: not in this worker, and not
 * on the main thread.
 *
 * The recursion terminates after exactly one extra level. `encode` writes
 * `MagicHeader0`/`MagicHeader1` at offset 0 unconditionally, so the second
 * `handleStream` takes the binary branch. Were that ever untrue the bytes would
 * reach {@link startsXMLDocument}, whose answer for a bundle's first byte (`S`)
 * is `false`, and the recursion would end in a thrown error rather than a loop.
 *
 * ## Why it reports two different failures
 *
 * Because it is the fallback, a corrupted binary bundle lands here too: a single
 * flipped bit in the magic header is enough. Handing those bytes to the XML
 * parser would answer with
 * `expected '<lynx engine-version="...">' root element`, which sends whoever is
 * reading it looking for a markup bug in a file that is not markup. So the
 * bytes are checked for the shape of a text document first, and if they do not
 * have it the diagnosis `handleStream` used to give -
 * `Invalid Magic Header` - is reported instead, with the offending header bytes.
 * That check also keeps the several hundred kilobyte compiler chunk from being
 * fetched only to reject a corrupt bundle.
 */
async function handleMarkup(
  head: Uint8Array,
  rest: Uint8Array,
  url: string,
  transformVW: boolean,
  transformVH: boolean,
  transformREM: boolean,
  transformSP: boolean,
  overrideConfig?: Partial<PageConfig>,
  rawSections?: LoadTemplateMessage['rawSections'],
) {
  const bytes = new Uint8Array(head.length + rest.length);
  bytes.set(head);
  bytes.set(rest, head.length);
  // Joined before a single `TextDecoder` pass rather than decoded in two,
  // because a multi-byte sequence can straddle the eight byte header. Nothing
  // observable rests on it today: bytes 0..7 of a Lynx XML document are ASCII
  // by grammar - `<!doctype`, `<lynx` or whitespace - so a character can only
  // straddle inside a leading comment, which is discarded. It costs three
  // lines and stops being a question.
  // `TextDecoder` strips a leading UTF-8 BOM for us.
  const source = new TextDecoder().decode(bytes);

  if (!startsXMLDocument(source)) {
    const headHex = Array.from(head, byte => byte.toString(16).padStart(2, '0'))
      .join(' ');
    throw new Error(
      `Invalid Magic Header: not a Lynx bundle, and not a Lynx XML markup card`
        + ` either - the content does not begin a tag. First bytes: ${headHex}`,
    );
  }

  const { encodeLynxXML } = await loadMarkupEncoder();
  const compiled = encodeLynxXML(source);
  if (!compiled.success) {
    throw new Error(compiled.message);
  }

  await handleStream(
    url,
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(compiled.buffer);
        controller.close();
      },
    }).getReader(),
    transformVW,
    transformVH,
    transformREM,
    transformSP,
    overrideConfig,
    rawSections,
  );
}

async function handleMarkupRequest(
  data: MarkupSourceMessage | MarkupStylesMessage,
  port: MessagePort,
) {
  try {
    if (data.type === 'markupSource') {
      const controller = new AbortController();
      port.onmessage = () => controller.abort();
      const response = data.response
        ? reviveResponse(data.response)
        : await fetch(data.src, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} loading ${data.src}`);
      }
      // Blobs can cross threads without copying their contents.
      port.postMessage(await response.blob());
      return;
    }
    const { sources, entryName, enableCSSSelector, transforms } = data;
    const { encodeMarkupStyles } = await loadMarkupEncoder();
    const texts = await Promise.all(
      sources.map(source =>
        typeof source === 'string' ? source : source.text()
      ),
    );
    await wasmModuleLoadedPromise;
    const sheet = wasmInstance.decode_style_sheet(
      encodeMarkupStyles(texts),
      entryName,
      enableCSSSelector,
      ...transforms,
    );
    port.postMessage(sheet, sheet.cssOgMap ? [sheet.cssOgMap.buffer] : []);
  } catch (error) {
    port.postMessage(String(error));
  } finally {
    port.close();
  }
}

async function handleJSON(
  json: any,
  url: string,
  transformVW: boolean,
  transformVH: boolean,
  transformREM: boolean,
  transformSP: boolean,
  overrideConfig?: Partial<PageConfig>,
) {
  // Configurations
  let config: Partial<PageConfig> = {};
  if (json.pageConfig) {
    config = { ...json.pageConfig };
  }
  if (json.lepusCode?.root && typeof json.lepusCode.root === 'string') {
    const appType = json.appType
      ?? (json.lepusCode.root.startsWith('(function (globDynamicComponentEntry')
        ? 'lazy'
        : 'card');
    config.cardType = json.cardType ?? json.pageConfig?.cardType ?? 'react';
    config.appType = config.appType ?? appType;
    config.isLazy = (appType === 'card') ? 'false' : 'true';
  }

  if (overrideConfig) {
    config = { ...config, ...overrideConfig };
  }
  config = Object.fromEntries(
    Object.entries(config).map(([key, value]) => [key, value.toString()]),
  );
  postMessage({
    type: 'section',
    label: TemplateSectionLabel.Configurations,
    url,
    data: config,
  } as MainMessage);

  // StyleInfo
  if (json.styleInfo) {
    await wasmModuleLoadedPromise;
    postStyleSheet(
      url,
      loadStyleFromJSON(
        json.styleInfo,
        config['enableCSSSelector'] === 'true',
        transformVW,
        transformVH,
        transformREM,
        transformSP,
        config['isLazy'] === 'true' ? url : undefined,
      ),
      config,
    );
  }

  // LepusCode
  if (json.lepusCode) {
    // Flattened structure in json: { root: "...", chunk1: "..." }
    const blobMap: Record<string, string> = {};
    for (const [key, code] of Object.entries(json.lepusCode)) {
      if (typeof code !== 'string') continue;
      const prefix = `${MTS_CODE_WRAPPER_PREFIX}${
        getComponentChunkPrefix(code, config)
      } `;
      const suffix = ` \n })()\n//# sourceURL=${url}/${key}\n`;
      const blob = new Blob([prefix, code, suffix], {
        type: 'text/javascript; charset=utf-8',
      });
      blobMap[key] = URL.createObjectURL(blob);
    }
    postMessage({
      type: 'section',
      label: TemplateSectionLabel.LepusCode,
      url,
      data: blobMap,
      config,
    } as MainMessage);
  }

  // Manifest
  if (json.manifest) {
    const blobMap: Record<string, string> = {};
    for (const [key, code] of Object.entries(json.manifest)) {
      if (typeof code !== 'string') continue;
      const blob = new Blob([code], {
        type: 'text/javascript;',
      });
      blobMap[key] = URL.createObjectURL(blob);
    }
    postMessage({
      type: 'section',
      label: TemplateSectionLabel.Manifest,
      url,
      data: blobMap,
    } as MainMessage);
  }

  // CustomSections
  if (json.customSections) {
    // Currently we don't have a way to encode custom sections here.
    // If main thread accepts generic object, we send it.
    // But TemplateManager expects buffer?
    // TemplateManager: case CustomSections: #setCustomSection(url, data). data: any.
    // So passing object is fine!
    postMessage({
      type: 'section',
      label: TemplateSectionLabel.CustomSections,
      url,
      data: json.customSections,
    } as MainMessage);
  }

  // ElementTemplates
  if (json.elementTemplates && Object.keys(json.elementTemplates).length > 0) {
    // TemplateManager expects Uint8Array for ElementTemplates.
    // We can't support this easily for JSON.
    throw new Error(
      'ElementTemplates in JSON artifacts are not supported yet.',
    );
  }
}

postMessage({ type: 'ready' } as MainMessage);
scheduleHeartbreak();

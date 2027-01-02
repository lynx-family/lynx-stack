// Copyright 2027 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Decodes the JavaScript-owned sections of a `.web.bundle` container directly
// in the Worker's JavaScript realm (`Configurations`, `LepusCode`, and
// `CustomSections`) and places each main-thread chunk under its section URL,
// without round-tripping JS source strings or JSON through WebAssembly linear
// memory.

import {
  sectionURL,
  type WebCoreWasmNative,
} from '@lynx-js/web-core-wasm-builtins';

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const UTF16LE_FATAL = new TextDecoder('utf-16le', { fatal: true });

const PROLOGUE =
  '"use strict"; const navigator = void 0, postMessage = void 0; let window = void 0; ';
const CHUNK_SCOPE_OPEN = '(function () { ';
const CHUNK_SCOPE_CLOSE = '\n})();';

export type CustomSectionsRecord = ReturnType<
  WebCoreWasmNative['customSections']
>;

export interface ParsedPageConfig {
  defaultDisplayLinear: boolean;
  defaultOverflowVisible: boolean;
  enableCSSSelector: boolean;
  enableCSSInheritance: boolean;
  isLazy: boolean;
  enableJSDataProcessor: boolean;
}

export function parsePageConfig(
  configText: string | undefined,
): ParsedPageConfig {
  if (configText === undefined) {
    return {
      defaultDisplayLinear: false,
      defaultOverflowVisible: false,
      enableCSSSelector: false,
      enableCSSInheritance: false,
      isLazy: false,
      enableJSDataProcessor: false,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(configText);
  } catch (error) {
    throw new Error(
      `the bundle could not be decoded: invalid JSON in Configurations section: ${
        (error as Error).message
      }`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'the bundle could not be decoded: invalid Configurations section: expected a JSON object',
    );
  }
  const map = parsed as Record<string, unknown>;
  return {
    defaultDisplayLinear: map['defaultDisplayLinear'] === 'true',
    defaultOverflowVisible: map['defaultOverflowVisible'] === 'true',
    enableCSSSelector: map['enableCSSSelector'] === 'true',
    enableCSSInheritance: map['enableCSSInheritance'] === 'true',
    isLazy: map['isLazy'] === 'true',
    enableJSDataProcessor: map['enableJSDataProcessor'] === 'true',
  };
}

export function decodeLepusCode(
  bytes: Uint8Array | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (bytes === undefined) return map;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;

  const readU32 = (): number => {
    if (bytes.byteLength - pos < 4) {
      throw new Error(
        `the bundle could not be decoded: unexpected end of input at offset ${
          String(pos)
        } (needed ${String(4 - (bytes.byteLength - pos))} more bytes)`,
      );
    }
    const val = view.getUint32(pos, true);
    pos += 4;
    return val;
  };

  const readUtf8 = (): string => {
    const len = readU32();
    if (bytes.byteLength - pos < len) {
      throw new Error(
        `the bundle could not be decoded: unexpected end of input at offset ${
          String(pos)
        } (needed ${String(len - (bytes.byteLength - pos))} more bytes)`,
      );
    }
    const slice = bytes.subarray(pos, pos + len);
    pos += len;
    try {
      return UTF8_FATAL.decode(slice);
    } catch (error) {
      throw new Error(
        `the bundle could not be decoded: invalid LepusCode section: invalid UTF-8: ${
          (error as Error).message
        }`,
      );
    }
  };

  const count = readU32();
  for (let i = 0; i < count; i += 1) {
    const key = readUtf8();
    const value = readUtf8();
    map.set(key, value);
  }
  if (pos !== bytes.byteLength) {
    throw new Error(
      `the bundle could not be decoded: invalid LepusCode section: ${
        String(bytes.byteLength - pos)
      } trailing bytes after string map`,
    );
  }
  return map;
}

export function decodeCustomSections(
  bytes: Uint8Array | undefined,
): CustomSectionsRecord {
  if (bytes === undefined) return undefined;
  if (bytes.byteLength % 2 !== 0) {
    throw new Error(
      `the bundle could not be decoded: invalid CustomSections section: UTF-16 payload has odd length ${
        String(bytes.byteLength)
      }`,
    );
  }
  let text: string;
  try {
    text = UTF16LE_FATAL.decode(bytes);
  } catch (error) {
    throw new Error(
      `the bundle could not be decoded: invalid CustomSections section: invalid UTF-16: ${
        (error as Error).message
      }`,
    );
  }
  try {
    return JSON.parse(text) as CustomSectionsRecord;
  } catch (error) {
    throw new Error(
      `the bundle could not be decoded: invalid JSON in CustomSections section: ${
        (error as Error).message
      }`,
    );
  }
}

export function wrapFunctionBody(
  kind: 'lepus' | 'custom',
  name: string,
  isLazy: boolean,
  body: string,
): string {
  const bare = name.startsWith('/') ? name.slice(1) : name;
  if (kind === 'custom' && bare.endsWith('.json')) {
    return body;
  }
  if (
    isLazy
    && (bare === 'root' || bare === 'main-thread')
    && body.length > 0
  ) {
    return `${PROLOGUE}${CHUNK_SCOPE_OPEN}module.exports = ${body}${CHUNK_SCOPE_CLOSE}`;
  }
  return `${PROLOGUE}${CHUNK_SCOPE_OPEN}${body}${CHUNK_SCOPE_CLOSE}`;
}

export function placeContainerSources(
  target: Map<string, string>,
  containerUrl: string,
  isLazy: boolean,
  lepusCode: Map<string, string>,
  customSections: CustomSectionsRecord,
): void {
  // Validate the container's own placements atomically before merging into `target`,
  // so a failed container leaves `target` untouched.
  const staged = new Map<string, string>();
  const insert = (url: string, body: string): void => {
    const existing = staged.get(url);
    if (existing !== undefined && existing !== body) {
      throw new Error(
        `two different sections of the container are placed at ${url}`,
      );
    }
    if (existing === undefined) {
      staged.set(url, body);
    }
  };

  for (const [name, body] of lepusCode) {
    insert(
      sectionURL(name, containerUrl),
      wrapFunctionBody('lepus', name, isLazy, body),
    );
  }

  if (
    customSections !== undefined
    && customSections !== null
    && typeof customSections === 'object'
    && !Array.isArray(customSections)
  ) {
    for (const [name, section] of Object.entries(customSections)) {
      if (
        section !== null
        && typeof section === 'object'
        && typeof section.content === 'string'
      ) {
        insert(
          sectionURL(name, containerUrl),
          wrapFunctionBody('custom', name, isLazy, section.content),
        );
      }
    }
  }

  for (const [url, body] of staged) {
    target.set(url, body);
  }
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { NativeLynx } from '../../../types/index.js';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { createCanvasAudio } from './createCanvasAudio.js';

type FileResult = ArrayBuffer | string | false;
interface CanvasHost extends Partial<NativeLynx> {
  krypton?: {
    _loadAsync?: (
      url: string,
      format: number,
      callback: (result: FileResult) => void,
    ) => void;
    toString?: (
      data?: ArrayBuffer | ArrayBufferView,
      encoding?: string,
    ) => string;
  };
  getAudioContext?: () => unknown;
}

function decode(
  this: object,
  data?: ArrayBuffer | ArrayBufferView,
  encoding = 'utf8',
): string {
  if (data === undefined) return Object.prototype.toString.call(this);
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  if (encoding === 'base64') {
    // Bound the argument count even for multi-megabyte textures.
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  }
  return new TextDecoder(encoding).decode(bytes);
}

// CanvasNG exposes its backing NAPI module as lynx.krypton. Some web
// implementations provide the canvas and image classes alone.
export function installCanvasBindings(
  lynx: CanvasHost,
  fetchResource: (url: string) => Promise<Response>,
  rpc: Rpc,
): void {
  const canvas = lynx.krypton;
  if (!canvas || !Object.isExtensible(canvas)) return;
  if (!canvas._loadAsync) {
    canvas._loadAsync = (url, format, callback) => {
      // readFile requests text (1) or bytes (2) and signals failure with false.
      void fetchResource(url).then(async (response): Promise<FileResult> => {
        if (!response.ok) return false;
        return format === 1 ? response.text() : response.arrayBuffer();
      }).then(callback, () => callback(false));
    };
  }
  if (!canvas.toString || canvas.toString === Object.prototype.toString) {
    canvas.toString = decode;
  }
  if (!lynx.getAudioContext && Object.isExtensible(lynx)) {
    let audio: ReturnType<typeof createCanvasAudio> | undefined;
    lynx.getAudioContext = () => audio ??= createCanvasAudio(rpc);
  }
}

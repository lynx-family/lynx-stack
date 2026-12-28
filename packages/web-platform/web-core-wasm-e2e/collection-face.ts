// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// One face of a TrueType collection as a font file of its own: its table
// directory with the offsets of the copied tables, and `head`'s checksum
// adjustment recomputed over the new file. macOS keeps PingFang in one file with
// every weight and region.

const HEAD = 0x68656164;
const NAME = 0x6e616d65;
const COLLECTION = 0x74746366; // 'ttcf'
/** The Name ID of a PostScript name. */
const POSTSCRIPT_NAME = 6;

interface TableRecord {
  tag: number;
  checksum: number;
  offset: number;
  length: number;
}

const viewOf = (file: Uint8Array) =>
  new DataView(file.buffer, file.byteOffset, file.byteLength);

function tablesAt(file: Uint8Array, directory: number): TableRecord[] {
  const view = viewOf(file);
  return Array.from(
    { length: view.getUint16(directory + 4) },
    (_, index) => {
      const record = directory + 12 + index * 16;
      return {
        tag: view.getUint32(record),
        checksum: view.getUint32(record + 4),
        offset: view.getUint32(record + 8),
        length: view.getUint32(record + 12),
      };
    },
  );
}

/** From the Windows (UTF-16BE) or the Macintosh (ASCII) record. */
function postscriptName(
  file: Uint8Array,
  directory: number,
): string | undefined {
  const name = tablesAt(file, directory).find(({ tag }) => tag === NAME);
  if (name === undefined) return undefined;
  const view = viewOf(file);
  const strings = name.offset + view.getUint16(name.offset + 4);
  for (let index = 0; index < view.getUint16(name.offset + 2); index += 1) {
    const record = name.offset + 6 + index * 12;
    const platform = view.getUint16(record);
    if (
      view.getUint16(record + 6) !== POSTSCRIPT_NAME
      || (platform !== 3 && platform !== 1)
    ) continue;
    const start = strings + view.getUint16(record + 10);
    return new TextDecoder(platform === 3 ? 'utf-16be' : 'latin1').decode(
      file.subarray(start, start + view.getUint16(record + 8)),
    );
  }
  return undefined;
}

/** The face of the collection `file` whose PostScript name is `name`. */
export function collectionFace(
  file: Uint8Array,
  name: string,
): Uint8Array | undefined {
  const collection = viewOf(file);
  if (collection.getUint32(0) !== COLLECTION) return undefined;
  const directory = Array.from(
    { length: collection.getUint32(8) },
    (_, index) => collection.getUint32(12 + index * 4),
  ).find((candidate) => postscriptName(file, candidate) === name);
  if (directory === undefined) return undefined;

  const aligned = (length: number) => Math.ceil(length / 4) * 4;
  const records = tablesAt(file, directory);
  let offset = 12 + records.length * 16;
  const output = new Uint8Array(
    records.reduce((total, { length }) => total + aligned(length), offset),
  );
  const view = viewOf(output);
  output.set(file.subarray(directory, directory + 12));
  let head: number | undefined;
  for (const [index, record] of records.entries()) {
    const entry = 12 + index * 16;
    view.setUint32(entry, record.tag);
    view.setUint32(entry + 4, record.checksum);
    view.setUint32(entry + 8, offset);
    view.setUint32(entry + 12, record.length);
    output.set(
      file.subarray(record.offset, record.offset + record.length),
      offset,
    );
    if (record.tag === HEAD) head = offset;
    offset += aligned(record.length);
  }
  if (head !== undefined) {
    view.setUint32(head + 8, 0);
    let sum = 0;
    for (let word = 0; word < output.length; word += 4) {
      sum = (sum + view.getUint32(word)) >>> 0;
    }
    view.setUint32(head + 8, (0xb1b0afba - sum) >>> 0);
  }
  return output;
}

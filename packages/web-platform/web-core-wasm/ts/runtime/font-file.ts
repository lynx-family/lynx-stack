// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The one font of a file that both the engine and the browser take.
//
// A `FontFace` made from a font collection (a `.ttc` file) is the
// collection's first font, whatever weight is asked for, while the engine
// would file every font of the collection under the alias and choose one by
// weight. The two then set a text in different fonts. So the first font is
// copied out into a file of its own before either side sees it.
//
// Whether that font has a `wght` axis decides how its `FontFace` is declared
// (`fonts.ts`), so it is read here too.
//
// The browser reads WOFF and WOFF2 and the engine does not, so such a file is
// refused here.

const COLLECTION = 0x74746366;
const FVAR = 0x66766172;
const WGHT = 0x77676874;
const COMPRESSED = new Set([0x774f4646, 0x774f4632]);

const padded = (length: number): number => Math.ceil(length / 4) * 4;

function firstOfCollection(
  file: Uint8Array<ArrayBuffer>,
  view: DataView,
): ArrayBuffer {
  const directory = view.getUint32(12);
  const count = view.getUint16(directory + 4);
  const header = 12 + count * 16;
  const records = Array.from({ length: count }, (_, index) => {
    const record = directory + 12 + index * 16;
    return {
      offset: view.getUint32(record + 8),
      length: view.getUint32(record + 12),
    };
  });
  const output = new Uint8Array(
    records.reduce((size, record) => size + padded(record.length), header),
  );
  output.set(file.subarray(directory, directory + header));
  const written = new DataView(output.buffer);
  let offset = header;
  records.forEach((record, index) => {
    written.setUint32(12 + index * 16 + 8, offset);
    output.set(
      file.subarray(record.offset, record.offset + record.length),
      offset,
    );
    offset += padded(record.length);
  });
  return output.buffer;
}

/** The bytes both sides are given for `bytes`; throws for a file the engine cannot read. */
export function sharedFontFile(bytes: ArrayBuffer): ArrayBuffer {
  if (bytes.byteLength < 4) return bytes;
  const view = new DataView(bytes);
  const signature = view.getUint32(0);
  if (COMPRESSED.has(signature)) {
    throw new Error(
      'the engine reads no WOFF or WOFF2 file; give a TrueType or OpenType file',
    );
  }
  return signature === COLLECTION
    ? firstOfCollection(new Uint8Array(bytes), view)
    : bytes;
}

/** Whether the font `bytes` hold has a `wght` axis, as the engine reads its `fvar` table. */
export function hasWeightAxis(bytes: ArrayBuffer): boolean {
  const view = new DataView(bytes);
  if (view.byteLength < 12) return false;
  const tables = Math.min(
    view.getUint16(4),
    Math.floor((view.byteLength - 12) / 16),
  );
  const fvar = Array.from({ length: tables }, (_, index) => 12 + index * 16)
    .find((record) => view.getUint32(record) === FVAR);
  if (fvar === undefined) return false;
  const table = view.getUint32(fvar + 8);
  if (table + 16 > view.byteLength) return false;
  const [axes, count, size] = [
    table + view.getUint16(table + 4),
    view.getUint16(table + 8),
    view.getUint16(table + 10),
  ];
  for (
    let axis = axes;
    axis < axes + count * size && axis + 4 <= view.byteLength;
    axis += size
  ) {
    if (view.getUint32(axis) === WGHT) return true;
  }
  return false;
}

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The card of `card-check.ts`'s long lists: 10,000 rows of 100 px or of another
// size, estimated at 100 px, in a list of 400 px, with or without `item-snap`.
// It is Lynx XML with a main-thread script that calls the Element PAPI and no
// framework, and it is encoded when the check's server is asked for it, so no
// fixture is built.

import { encodeLynxXML } from '@lynx-js/web-core/encode';

export const ROWS = 10_000;

export function longListCard(snaps: boolean, height = 100): Uint8Array {
  const encoded = encodeLynxXML(`<lynx engine-version="4.2"><style>
.list { width: 400px; height: 400px; }
.cell { width: 100%; height: ${String(height)}px; }
</style><script thread="main">
globalThis.processData = (data) => data
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  const build = (list, listID, at) => {
    const item = __CreateElement('list-item', 0), cell = __CreateView(0)
    __SetClasses(cell, 'cell')
    __SetID(cell, 'cell-' + at)
    __AppendElement(item, cell)
    __SetAttribute(item, 'item-key', String(at))
    __SetAttribute(item, 'estimated-main-axis-size-px', 100)
    __AppendElement(list, item)
    const elementID = __GetElementUniqueID(item)
    __FlushElementTree(item, { triggerLayout: true, operationID: 0, elementID, listID })
    return elementID
  }
  const list = __CreateList(0, build, () => {})
  __SetClasses(list, 'list')
  __SetID(list, 'list')
  ${snaps ? `__SetAttribute(list, 'item-snap', { factor: 0, offset: 0 })` : ''}
  const row = (_, position) => ({ position, type: 'row', 'item-key': String(position), 'estimated-main-axis-size-px': 100 })
  __SetAttribute(list, 'update-list-info', { insertAction: Array.from({ length: ${
    String(ROWS)
  } }, row), removeAction: [], updateAction: [] })
  __AppendElement(page, list)
  __FlushElementTree(page)
}
</script><script thread="background">void 0</script></lynx>`);
  if (!encoded.success) throw new Error(`the long list: ${encoded.message}`);
  return encoded.buffer;
}

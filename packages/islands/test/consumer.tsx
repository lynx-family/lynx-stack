// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { requestIslandBundle } from '@lynx-js/islands';
import type { IslandEntry, IslandRenderer } from '@lynx-js/islands';
import { Island } from '@lynx-js/islands/react';
import type { IslandEntry as ReactIslandEntry } from '@lynx-js/islands/react';
import type { ElementRef } from '@lynx-js/type-element-api';

const entry: IslandEntry = {
  url: 'bundle',
  name: 'card',
} satisfies ReactIslandEntry;
<Island entry={entry} name='container' props={{ title: 'Hello' }} />;
<Island entry={{ ...entry, mode: 'sync' }} props={{ title: 'Hello' }} />;
<Island entry={{ ...entry, mode: 'async' }} props={{ title: 'Hello' }} />;
requestIslandBundle(entry.url, 'sync');
requestIslandBundle(entry.url, 'async');
const inline: IslandEntry = { name: 'label' };
<Island entry={inline} props={{ title: 'Inline' }} />;
<Island entry={{ url: 'default', name: 'label' }} props={{}} />;
requestIslandBundle();
// @ts-expect-error Host entries require a logical resource name.
<Island entry={{ url: 'default' }} props={{}} />;
// @ts-expect-error Only sync and async loading modes are supported.
<Island entry={{ ...entry, mode: 'blocking' }} props={{}} />;
// @ts-expect-error The runtime uses the same loading modes as IslandEntry.
requestIslandBundle(entry.url, 'blocking');
// @ts-expect-error The logical entry name is required even when the native view has a name.
<Island entry={{ url: 'bundle' }} name='container' props={{}} />;

const renderer: IslandRenderer<{ title: string }> = {
  render({ page, pageId, container }, props) {
    const nativePage: ElementRef = page;
    const nativeContainer: ElementRef = container;
    const node = __CreateText(pageId);
    __AppendElement(nativeContainer, node);
    __AppendElement(node, __CreateRawText(props.title));
    void nativePage;
  },
  update: () => undefined,
  dispose: () => undefined,
};
void renderer;

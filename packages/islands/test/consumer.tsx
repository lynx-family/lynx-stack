// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { mountIsland, requestIslandBundle } from '@lynx-js/islands';
import type {
  IslandEntry,
  IslandEvent,
  IslandRenderer,
} from '@lynx-js/islands';
import { Island } from '@lynx-js/islands/react';
import type {
  IslandFallback,
  IslandFallbackState,
  IslandMetrics,
  IslandProps,
  IslandEntry as ReactIslandEntry,
} from '@lynx-js/islands/react';
import { createBackgroundIsland, createIsland } from '@lynx-js/islands/runtime';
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
  render({ page, pageId, container, emit }, props) {
    const nativePage: ElementRef = page;
    const nativeContainer: ElementRef = container;
    const node = __CreateText(pageId);
    __AppendElement(nativeContainer, node);
    __AppendElement(node, __CreateRawText(props.title));
    void emit({ type: 'mounted' });
    void emit({ type: 'quote', payload: { price: 42 } });
    void emit({ type: 'quote', payload: quote });
    const typedReply: Promise<{ accepted: boolean } | undefined> = emit<{
      accepted: boolean;
    }>({ type: 'confirm', payload: { price: 42 } });
    void emit(quoteEvent);
    const typedNamedReply: Promise<{ accepted: boolean } | undefined> = emit<{
      accepted: boolean;
    }>(quoteEvent);
    void typedReply;
    void typedNamedReply;
    // @ts-expect-error Events must have a string type.
    void emit({ type: 123 });
    // @ts-expect-error Events must declare a type field.
    void emit({ payload: { price: 42 } });
    void nativePage;
  },
  onBackgroundReady(_props) {
    void _props;
  },
  update: () => undefined,
  dispose: () => undefined,
};
renderer.onBackgroundReady?.({ title: 'Preview' });
declare const hostContainer: ElementRef;
mountIsland('bundle', 'card', hostContainer, { title: 'Hello' });
mountIsland('bundle', 'card', hostContainer, { title: 'Hello' }, event => {
  const kind: string = event.type;
  void kind;
});

interface Quote {
  symbol: string;
  price: number;
}
interface QuoteEvent {
  type: 'quote';
  payload: Quote;
}
declare const quote: Quote;
declare const quoteEvent: QuoteEvent;
const handleQuote = (event: QuoteEvent) => event.payload.price;
const handleQuoteAsync = async (event: QuoteEvent) => {
  await Promise.resolve(event.payload.price);
};
declare const enabled: boolean;
declare const handleError: (message: string) => void;
const quoteProps = { symbol: 'LYNX' };
<Island
  entry={inline}
  props={quoteProps}
  onEvent={enabled ? handleQuote : undefined}
  onError={enabled ? handleError : undefined}
/>;
<Island entry={inline} props={quoteProps} onEvent={handleQuoteAsync} />;
// @ts-expect-error A quote-only handler cannot handle every IslandEvent.
const tooNarrow: IslandProps<typeof quoteProps, IslandEvent>['onEvent'] =
  handleQuote;
void tooNarrow;

const renderFallback: IslandFallback = state => {
  if (state.status === 'error') {
    const message: string = state.error;
    const retry: () => void = state.retry;
    return <text bindtap={retry}>{message}</text>;
  }
  const missing: undefined = state.error;
  const noRetry: undefined = state.retry;
  void missing;
  void noRetry;
  return <text>Loading</text>;
};
const fallbackStateCheck: IslandFallbackState = { status: 'loading' };
const fallbackErrorStateCheck: IslandFallbackState = {
  status: 'error',
  error: 'failed',
  retry: () => undefined,
};
void fallbackStateCheck;
void fallbackErrorStateCheck;
<Island entry={entry} props={{ title: 'Hello' }} fallback={renderFallback} />;
<Island
  entry={entry}
  props={{ title: 'Hello' }}
  fallback={<text>Loading</text>}
/>;
<Island
  entry={entry}
  props={{ title: 'Hello' }}
  fallback={enabled ? renderFallback : undefined}
/>;
<Island
  entry={entry}
  props={{ title: 'Hello' }}
  // @ts-expect-error Fallback renderers run without a receiver.
  fallback={function(this: { ok: boolean }) {
    return this.ok ? <text>ok</text> : null;
  }}
/>;

const handleMetrics = (metrics: IslandMetrics) => {
  const cached: boolean = metrics.cacheHit;
  const loadMs: number | undefined = metrics.loadDuration;
  const paintEnd: number | undefined = metrics.pipeline?.paintEnd;
  const error: string | undefined = metrics.error;
  void cached;
  void loadMs;
  void paintEnd;
  void error;
};
<Island
  entry={entry}
  props={{ title: 'Hello' }}
  onMetrics={enabled ? handleMetrics : undefined}
/>;
<Island
  entry={entry}
  props={{ title: 'Hello' }}
  // @ts-expect-error Metrics handlers run without a receiver.
  onMetrics={function(this: { ok: boolean }) {
    void this.ok;
  }}
/>;

const makeRenderer: () => IslandRenderer<{ title: string }> = createIsland(
  runtime => {
    const api: typeof import('@lynx-js/lynx-runtime/mts') = runtime;
    api.onRenderPage(({ title }) => void title);
  },
);
void makeRenderer;
createBackgroundIsland(runtime => {
  const api: typeof import('@lynx-js/lynx-runtime/bts') = runtime;
  api.bindPage().getInitData();
}, 'card');

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  allocateIslandInstanceId,
  emitIslandEvent,
  registerIslandEventListener,
  requestIslandBundle,
} from '@lynx-js/islands';
import type {
  IslandBackgroundContext,
  IslandEntry,
  IslandEvent,
  IslandEventCallback,
  IslandRenderer,
} from '@lynx-js/islands';
import { Island } from '@lynx-js/islands/react';
import type {
  IslandFallback,
  IslandFallbackState,
  IslandMetrics,
  IslandProps,
  IslandEntry as ReactIslandEntry,
  IslandEventCallback as ReactIslandEventCallback,
} from '@lynx-js/islands/react';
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
  onBackgroundReady(_props, context) {
    const id: string | undefined = context?.instanceId;
    void id;
  },
  update: () => undefined,
  dispose: () => undefined,
};
renderer.onBackgroundReady?.({ title: 'Preview' });
const context: IslandBackgroundContext = {
  instanceId: allocateIslandInstanceId(),
};
renderer.onBackgroundReady?.({ title: 'Mounted' }, context);

interface Quote {
  symbol: string;
  price: number;
}
interface QuoteEvent {
  type: 'quote';
  payload: Quote;
}
const handleQuote = (event: QuoteEvent) => event.payload.price;
declare const enabled: boolean;
declare const handleError: (message: string) => void;
const quoteProps = { symbol: 'LYNX' };
<Island
  entry={inline}
  props={quoteProps}
  onEvent={enabled ? handleQuote : undefined}
  onError={enabled ? handleError : undefined}
/>;
// @ts-expect-error A quote-only handler cannot handle every IslandEvent.
const tooNarrow: IslandProps<typeof quoteProps, IslandEvent>['onEvent'] =
  handleQuote;
void tooNarrow;
const unregister = registerIslandEventListener<QuoteEvent>(
  context.instanceId,
  handleQuote,
);
emitIslandEvent<QuoteEvent>(context.instanceId, {
  type: 'quote',
  payload: { symbol: 'LYNX', price: 42 },
});
// @ts-expect-error QuoteEvent requires a payload.
emitIslandEvent<QuoteEvent>(context.instanceId, { type: 'quote' });
unregister();
// @ts-expect-error Events must have a string type.
emitIslandEvent(context.instanceId, { type: 123 });

interface QuoteReply {
  accepted: boolean;
}
const onQuoteReply: IslandEventCallback<QuoteReply> = reply => {
  const accepted: boolean | undefined = reply?.accepted;
  void accepted;
};
const reactReplyTypeCheck: ReactIslandEventCallback<QuoteReply> = onQuoteReply;
void reactReplyTypeCheck;
const handleQuoteWithReply = (
  event: QuoteEvent,
  callback?: ReactIslandEventCallback<QuoteReply>,
) => {
  callback?.({ accepted: event.payload.price > 0 });
  callback?.();
};
const handleQuoteWithDefaultCallback = (
  _event: QuoteEvent,
  callback?: ReactIslandEventCallback,
) => {
  callback?.();
  callback?.({ accepted: true });
};
const handleQuoteAck = (_event: QuoteEvent, callback?: () => void) => {
  callback?.();
};
<Island entry={inline} props={quoteProps} onEvent={handleQuoteWithReply} />;
<Island
  entry={inline}
  props={quoteProps}
  onEvent={handleQuoteWithDefaultCallback}
/>;
<Island entry={inline} props={quoteProps} onEvent={handleQuoteAck} />;
<Island
  entry={inline}
  props={quoteProps}
  onEvent={(_event, callback) => {
    callback?.({ accepted: true });
    callback?.();
  }}
/>;
const unregisterWithReply = registerIslandEventListener<QuoteEvent>(
  context.instanceId,
  (event, callback) => {
    callback?.({ accepted: event.payload.price > 0 });
    callback?.();
  },
);
emitIslandEvent<QuoteEvent, QuoteReply>(
  context.instanceId,
  { type: 'quote', payload: { symbol: 'LYNX', price: 42 } },
  reply => {
    const accepted: boolean | undefined = reply?.accepted;
    void accepted;
  },
);
emitIslandEvent<QuoteEvent, QuoteReply>(
  context.instanceId,
  { type: 'quote', payload: { symbol: 'LYNX', price: 42 } },
  // @ts-expect-error Reply callbacks must tolerate bare acknowledgments without a value.
  (reply: QuoteReply) => {
    return reply.accepted;
  },
);
emitIslandEvent(
  context.instanceId,
  { type: 'quote', payload: { symbol: 'LYNX', price: 42 } },
  () => undefined,
);
emitIslandEvent(
  context.instanceId,
  { type: 'quote', payload: { symbol: 'LYNX', price: 42 } },
  undefined,
);
emitIslandEvent(
  context.instanceId,
  { type: 'quote', payload: { symbol: 'LYNX', price: 42 } },
  // @ts-expect-error Event reply callbacks run without a receiver.
  function(this: { ok: boolean }) {
    return this.ok;
  },
);
unregisterWithReply();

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

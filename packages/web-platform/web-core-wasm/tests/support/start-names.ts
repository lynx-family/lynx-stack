// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A main-thread script that keeps what its own first line reads of its names in
// `atStart` of its scope, and what each value is expected to be. A test in Node
// runs it, and one in a browser on a page with a Content-Security-Policy.
//
// It replaces `__CreateView` before anything is drawn and counts the bare calls
// in `created`. `props()` answers the global props that code which has already run
// reads.

/** The Lynx names a card has as globals, but for the Element PAPI. */
const LYNX_NAMES = [
  '__globalProps',
  'SystemInfo',
  'lynx',
  '__OnLifecycleEvent',
  '__LoadLepusChunk',
  '_AddEventListener',
  '_ReportError',
  '_SetSourceMapRelease',
  '_I18nResourceTranslation',
  '__QueryComponent',
  '__LoadStyleSheet',
  '__AdoptStyleSheet',
  '__Card__',
];

export const START_NAMES = `
const thrown = (run) => { try { run(); return 'nothing' } catch (error) { return error.name } }
globalThis.atStart = {
  absent: ${
  JSON.stringify(LYNX_NAMES)
}.filter((name) => globalThis[name] === undefined),
  same: lynx === globalThis.lynx && SystemInfo === globalThis.SystemInfo && __Card__ === globalThis.__Card__,
  modules: typeof NativeModules,
  undefinedNames: [typeof navigator, typeof postMessage, typeof window],
  navigator: thrown(() => { navigator = 1 }),
  postMessage: thrown(() => { postMessage = 1 }),
  window: thrown(() => { window = 1 }),
  receiver: typeof this,
}
globalThis.props = () => __globalProps
const createView = __CreateView
globalThis.created = 0
globalThis.__CreateView = (...values) => { created += 1; return createView(...values) }
globalThis.renderPage = () => {
  const page = __CreatePage('0', 0)
  __AppendElement(page, __CreateView(0))
}
`;

export const AT_START = {
  absent: [],
  same: true,
  modules: 'undefined',
  undefinedNames: ['undefined', 'undefined', 'undefined'],
  navigator: 'TypeError',
  postMessage: 'TypeError',
  window: 'nothing',
  receiver: 'undefined',
};

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A card whose background script leaves its own names in its Worker, for a spec to
// call as the script of a card does: they are parameters of the card's code, which
// no other script of the Worker can read. `backgroundCards` has those of each card,
// under the `name` of its global properties. What the card has heard is there too,
// from its first line on. An effect makes `#target` wider, so its width says that
// the background script has run.
import { root, useEffect, useState } from '@lynx-js/react';

if (__BACKGROUND__) {
  const heard = [];
  lynx.getCoreContext().addEventListener(
    'ask',
    ({ data }) => {
      heard.push(['ask', data]);
      lynx.getCoreContext().dispatchEvent({ type: 'answer', data });
    },
  );
  // The time of an animation frame against the clock of the script. A Worker that
  // several frames of a page share has no `requestAnimationFrame` of its own.
  lynx.getCoreContext().addEventListener('frame', () => {
    requestAnimationFrame((time) => {
      const own = typeof globalThis.requestAnimationFrame;
      const data = { own, late: performance.now() - time };
      lynx.getCoreContext().dispatchEvent({ type: 'answer', data });
    });
  });
  const emitter = lynx.getJSModule('GlobalEventEmitter');
  emitter.addListener('step', (step) => heard.push(['step', step]));
  emitter.addListener(
    'onGlobalPropsChanged',
    ({ step }) => heard.push(['props', step]),
  );
  emitter.addListener('onI18nResourceReady', () =>
    heard.push([
      'i18n',
      lynx.getNativeLynx().getI18nResource(),
    ]));
  (globalThis.backgroundCards ??= {})[lynx.__globalProps.name ?? 'view'] = {
    lynx,
    NativeModules,
    setTimeout,
    setInterval,
    requestAnimationFrame,
    heard,
  };
}

function App() {
  const [width, setWidth] = useState(30);
  useEffect(() => {
    setWidth(70);
  }, []);
  return (
    <view
      id='target'
      style={{ width: `${width}px`, height: '20px', background: 'green' }}
    />
  );
}

root.render(<App />);

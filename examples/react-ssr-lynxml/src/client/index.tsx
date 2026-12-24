import { root } from '@lynx-js/react';

import { App } from '../App.js';

import '../styles.css';

function start() {
  root.render(
    <background-only>
      <App />
    </background-only>,
  );
}

// The demo can hold the first BTS render until the host explicitly releases it.
if (
  __BACKGROUND__
  && (lynx as typeof lynx & { __initData?: { deferBts?: boolean } }).__initData
    ?.deferBts
) {
  const events = lynx.getJSModule('GlobalEventEmitter');
  const resume = () => {
    events.removeListener('startBts', resume);
    start();
  };
  events.addListener('startBts', resume);
} else {
  start();
}

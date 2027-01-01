// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A card that is open to the CSS hot update. Its main-thread script has the
// runtime file that `@lynx-js/css-extract-webpack-plugin` puts there when a
// development server builds a card, and its background script leaves `hotUpdate`,
// which sends the event of the plugin's other half. That half is for the module
// scope of such a build and loads the update from the server.
//
// `#test` and the rows after it have rules of the sheet, and the browser runs the
// animations `fade` and `still` while the engine samples `grow`.
import { root } from '@lynx-js/react';

import './index.css';

if (__MAIN_THREAD__) {
  require(
    '../../../../../webpack/css-extract-webpack-plugin/runtime/hotModuleReplacement.lepus.cjs',
  );
}
if (__BACKGROUND__) {
  globalThis.hotUpdate = (data) =>
    lynx.getCoreContext().dispatchEvent({ type: 'lynx.hmr.css', data });
}

const MS = 100_000;
const row = (animation) => ({
  height: '5px',
  animation: `${animation} linear`,
});

root.render(
  <view
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'flex-start',
    }}
  >
    <view id='test' className='test' />
    <view id='after' className='after' />
    <view id='fade' style={row(`fade ${MS}ms`)} />
    <view id='still' style={row(`still ${MS}ms`)} />
    <view id='grow' style={row(`grow ${MS}ms`)} />
    <view id='over' style={row('fade 1ms')} />
  </view>,
);

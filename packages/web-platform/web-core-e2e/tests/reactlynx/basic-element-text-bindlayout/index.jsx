// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useCallback, useState } from '@lynx-js/react';
function App() {
  const [detail, setDetail] = useState();
  const bindLayout = useCallback((e) => {
    setDetail(e.detail);
  }, [setDetail]);
  return (
    <view style='display:flex;flex-direction: column;'>
      <view style='display:flex;flex-direction: row'>
        <text style='width:100px' bindlayout={bindLayout}>
          bind-layout-a-long-long-string
        </text>
        <text>bind-layout-a-long-long-string</text>
        <text>bind-layout-a-long-long-string</text>
        <text>bind-layout-a-long-long-string</text>
      </view>
      <view style='display:flex;'>
        <text id='detail'>{JSON.stringify(detail)}</text>
      </view>
    </view>
  );
}
root.render(<App></App>);

// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root } from '@lynx-js/react';
import './index.css';

function App() {
  return (
    <view id='list' class='list'>
      <view id='box' class='box' style='opacity:0.5' />
      <text id='text'>
        <raw-text text='Hello inspector' />
      </text>
      <x-input id='field' style='width:80px;height:20px' />
      <view id='hidden' style='display:none' />
      <view
        id='turned'
        style='width:40px;height:20px;border:1px solid;transform:rotate(90deg)'
      />
      <view id='busy' />
    </view>
  );
}

root.render(<App></App>);

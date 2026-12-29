/*
// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
*/
import { Component, root } from '@lynx-js/react';
class Page extends Component {
  render() {
    return (
      <view
        id='parent'
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexDirection: 'column',
          flexWrap: 'wrap',
          height: '200px',
        }}
      >
        <view
          id='child'
          style={{
            display: 'linear',
            linearGravity: 'space-between',
            height: '100px',
            width: '100px',
          }}
        >
          <view id='first' style={{ width: '20px', height: '20px' }} />
          <view id='second' style={{ width: '20px', height: '20px' }} />
        </view>
        <view id='sibling' style={{ width: '100px', height: '50px' }} />
        <view id='wrapped' style={{ width: '100px', height: '100px' }} />
      </view>
    );
  }
}
root.render(<Page></Page>);

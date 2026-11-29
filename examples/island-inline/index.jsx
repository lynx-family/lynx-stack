import { Island } from '@lynx-js/islands/react';
import { root } from '@lynx-js/react';

root.render(
  <view>
    <text>Inline bundle results</text>
    <Island entry={{ name: 'math' }} props={{ a: 6, b: 7 }} />
  </view>,
);

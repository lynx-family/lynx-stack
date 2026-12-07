// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useState } from '@lynx-js/react';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';

import './transfer-chat.css';

export function ChatBubble(props: Record<string, unknown>) {
  const [count, setCount] = useState(0);
  const user = props['role'] === 'user';
  const text = typeof props['text'] === 'string' ? props['text'] : '';
  return (
    <view className={`chat-row ${user ? 'chat-user' : 'chat-assistant'}`}>
      <view
        className='chat-bubble'
        bindtap={() => setCount(value => value + 1)}
      >
        <text className='chat-text'>{text}</text>
        <text className='chat-counter'>{count} taps (+1)</text>
      </view>
    </view>
  );
}

TransferRegistry.registerComponent('ChatBubble', () => ChatBubble);
root.render(
  <text>
    Ordinary page: create ChatBubble instances from the native Transfer host.
  </text>,
);

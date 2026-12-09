import { root, runOnMainThread } from '@lynx-js/react'

function notifyMainThread() {
  'main thread'
}

const callMainThread = () => runOnMainThread(notifyMainThread)()

root.render(
  <view>
    <text>{typeof callMainThread}</text>
  </view>,
)

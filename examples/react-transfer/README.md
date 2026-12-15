# ReactLynx Transfer

These Snapshot examples register native-hosted components through
`@lynx-js/react/experimental/transfer`. The ordinary `root.render` page remains
visible alongside the Transfer instances. Ordered ref operations require Lynx
SDK 2.16 or later. Element Template and standalone lazy bundles are not supported.

## Build And Run

From the repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm turbo build --concurrency=2
corepack pnpm --filter @lynx-js/example-react-transfer dev --port 4411
adb reverse tcp:4411 tcp:4411
adb shell am start -W -n com.lynx.explorer/.LynxViewShellActivity \
  --es lynx_initial_url 'http://127.0.0.1:4411/transfer-chat.lynx.bundle?transferPlayground=true'
```

Use an Android Explorer Transfer playground that supports the native commands
below. Replace `transfer-chat` in the URL with another entry to run that demo.
The examples do not implement or install the native playground themselves.

## Native Protocol

Native sends object events through `lynx.getNative()`:

| Event               | Payload                                       | Effect                                    |
| ------------------- | --------------------------------------------- | ----------------------------------------- |
| `__CreateTransfer`  | `{ transferId, componentName, initialProps }` | Render a new instance.                    |
| `__UpdateTransfer`  | `{ transferId, props }`                       | Update props, preserving component state. |
| `__ReloadTransfer`  | `{ transferId, props }`                       | Remount this instance, resetting state.   |
| `__DestroyTransfer` | `{ transferId }`                              | Retire this instance on both threads.     |

Transfer IDs are unique per page lifetime and cannot be reused after destruction.
Page reload retires its Transfer instances; create replacements with new IDs.

The runtime sends opaque first screens in `__TransferSyncFirstScreen` and patches
in `__TransferUpdateMainThread`. Do not rewrite the snapshot string. There is no
commit ACK or sequence protocol. The old `__TransferFirstFrame`, `__TransferCommit`,
`__TransferCommitResult` and `__TransferDisposed` events are no longer used.

## Chat

In `transfer-chat`, create two `ChatBubble` instances with props
`{"role":"user","text":"Hello"}` and `{"role":"assistant","text":"Hi"}`.
Tap each bubble to increment its own counter. Update its text: the count stays.
Reload it: only that bubble's count resets. Destroy one: the other still responds.

## Independent First Screens

In `transfer-first-frame`, create `FirstFrameWorklet` with
`{"name":"A","hold":true}` and another with `{"name":"B"}`.
A stays at zero completed worklets while B reaches one. Tap B's **Run late worklet**:
B reaches two without releasing A. Tap the ordinary page's **deliver held first
screens** button: A's queued worklet completes. Reload A with
`{"name":"A","revision":1}` to check its new main-thread ref lifetime while B
keeps its counter.

In `transfer-run-on-background`, create `FirstScreenRunOnBackground` with the same
A/B props. Tap A's **Call runOnBackground** twice before releasing its first screen.
B's button works independently. After releasing A, its two queued taps execute;
later taps continue incrementing its count. Destroying A before releasing it must
discard its queued frame and calls without affecting B.

`hold-first-screen.ts` is demo-only transport instrumentation. It holds only a
selected instance's first screen, leaves patches untouched, and discards held
frames on reload or destruction. No test helper or internal renderer is used.

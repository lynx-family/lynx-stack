# @lynx-js/react-signals

## 0.0.8

### Patch Changes

- Allow ReactLynx 0.130 in peer dependency ranges while retaining support for previously accepted releases. ([#4489](https://github.com/lynx-family/lynx-stack/pull/4489))

## 0.0.7

### Patch Changes

- Support `@lynx-js/react@0.129.0`, `@lynx-js/react-webpack-plugin@0.14.0`, and `@lynx-js/react-rsbuild-plugin@0.22.0`. ([#4026](https://github.com/lynx-family/lynx-stack/pull/4026))

## 0.0.6

### Patch Changes

- Allow the ReactLynx 0.128 runtime release in the peer dependency range. ([#4066](https://github.com/lynx-family/lynx-stack/pull/4066))

## 0.0.5

### Patch Changes

- Add typed `MainThreadObject` handles whose target factory is defined by a Main Thread Function, with identity-preserving capture and hydration, runtime-owned reference release, and exact-type handle downcasting for readonly creation-payload access. V1 intentionally exposes no user-land disposal API. Applications import the APIs from `@lynx-js/react`. ([#3788](https://github.com/lynx-family/lynx-stack/pull/3788))

## 0.0.4

### Patch Changes

- Updated dependency `@preact/signals` to `^2.11.2`. ([#3830](https://github.com/lynx-family/lynx-stack/pull/3830))

## 0.0.3

### Patch Changes

- Accept `@lynx-js/react` 0.126, which ships Preact 11. ([#3450](https://github.com/lynx-family/lynx-stack/pull/3450))

## 0.0.2

### Patch Changes

- Widen the `@lynx-js/react` peer dependency range to include 0.125. ([#3551](https://github.com/lynx-family/lynx-stack/pull/3551))

## 0.0.1

### Patch Changes

- Register the snapshot and worklet definitions collected from the background build on the main thread, so a definition the main-thread bundle dropped no longer fails with `Snapshot not found`. ([#3393](https://github.com/lynx-family/lynx-stack/pull/3393))

- Add `@lynx-js/react-signals`, a thread-aware Preact Signals adapter that keeps Signals dependencies out of `@lynx-js/react`. Signal reactivity runs on the background thread, while main-thread rendering uses static signal values with inactive setters, subscriptions, and effects. ([#3346](https://github.com/lynx-family/lynx-stack/pull/3346))

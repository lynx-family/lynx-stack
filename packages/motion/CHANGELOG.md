# @lynx-js/motion

## 0.0.10

### Patch Changes

- Wait for main-thread Motion values before subscribing so tab indicators and other Motion listeners keep receiving updates when initialization is delayed. Ignore missing refs during teardown. ([#4549](https://github.com/lynx-family/lynx-stack/pull/4549))

## 0.0.9

### Patch Changes

- Fix TypeScript resolution of `@lynx-js/motion/mini` for projects using `moduleResolution: "node"`, so consumers no longer need a local module declaration. ([#4263](https://github.com/lynx-family/lynx-stack/pull/4263))

## 0.0.8

### Patch Changes

- Compile Motion dependencies against private Lynx runtime imports instead of installing DOM and microtask polyfills on host globals. ([#4243](https://github.com/lynx-family/lynx-stack/pull/4243))

  Bundle upstream type declarations so upstream Motion packages are only needed as development dependencies.

  Select private DOM and scheduling imports from a predefined Lynx runtime preset, including animation-frame scheduling with a timer fallback.

## 0.0.7

### Patch Changes

- Updated dependency `motion-dom` to `13.4.2`. ([#3853](https://github.com/lynx-family/lynx-stack/pull/3853))

- Updated dependency `motion-utils` to `13.5.0`. ([#3982](https://github.com/lynx-family/lynx-stack/pull/3982))

- Updated dependency `motion` to `13.4.3`. ([#3852](https://github.com/lynx-family/lynx-stack/pull/3852))

## 0.0.6

### Patch Changes

- Updated dependency `motion-dom` to `13.0.0`. ([#3424](https://github.com/lynx-family/lynx-stack/pull/3424))

- Updated dependency `motion-utils` to `13.0.0`. ([#3425](https://github.com/lynx-family/lynx-stack/pull/3425))

- Updated dependency `motion` to `13.0.0`. ([#3422](https://github.com/lynx-family/lynx-stack/pull/3422))

## 0.0.5

### Patch Changes

- Allow the Motion main-thread shim to provide its Lynx element and window compatibility surfaces in Lynx for Web. ([#3295](https://github.com/lynx-family/lynx-stack/pull/3295))

## 0.0.4

### Patch Changes

- Update `motion-dom` from `12.23.12` to `12.42.2` ([#3124](https://github.com/lynx-family/lynx-stack/pull/3124))

- Update `framer-motion` from `12.34.1` to `12.42.2` ([#3119](https://github.com/lynx-family/lynx-stack/pull/3119))

- Update dependencies: ([#3066](https://github.com/lynx-family/lynx-stack/pull/3066))

  - `framer-motion` removed (was `12.42.2`)
  - `motion` to `12.42.2`

- Update `motion-utils` from `12.23.6` to `12.39.0` ([#3125](https://github.com/lynx-family/lynx-stack/pull/3125))

## 0.0.3

### Patch Changes

- Fix an issue that motion/mini will accidentally imports full version, causing compiling error ([#2204](https://github.com/lynx-family/lynx-stack/pull/2204))

## 0.0.2

### Patch Changes

- Add initial support for `@lynx-js/motion` ([#1062](https://github.com/lynx-family/lynx-stack/pull/1062))

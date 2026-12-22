# @lynx-js/runtime-config-webpack-plugin

## 0.0.4

### Patch Changes

- Updated dependencies [[`1563c98`](https://github.com/lynx-family/lynx-stack/commit/1563c98d41851006849e2eb443f2a21cd7318794)]:
  - @lynx-js/webpack-runtime-globals@0.0.10

## 0.0.3

### Patch Changes

- Reset the page-scoped runtime configuration to the current host bundle's configuration on every entry evaluation. Replace the previous object without freezing the new one, preventing read-only property errors and stale configuration after reload. ([#4312](https://github.com/lynx-family/lynx-stack/pull/4312))

## 0.0.2

### Patch Changes

- Updated dependencies [[`7336d1e`](https://github.com/lynx-family/lynx-stack/commit/7336d1e5459ef3e46feafd597848e40a02d9a98d)]:
  - @lynx-js/webpack-runtime-globals@0.0.9

## 0.0.1

### Patch Changes

- Move runtime attribute-name configuration to the page-scoped `lynx` object and ([#3718](https://github.com/lynx-family/lynx-stack/pull/3718))
  inject it from the host compilation through a standalone webpack plugin. Lazy
  and external bundles reuse the host-injected configuration without applying
  the plugin themselves. The runtime-config webpack plugin is published through
  its own DSL-neutral package entry and accepts arbitrary runtime configuration
  keys without depending on ReactLynx. The merged top-level configuration is
  shallow-frozen to prevent accidental mutation after host initialization.
- Updated dependencies [[`76126fc`](https://github.com/lynx-family/lynx-stack/commit/76126fcad0f16e649c372d22c013e90ad88640df)]:
  - @lynx-js/webpack-runtime-globals@0.0.8

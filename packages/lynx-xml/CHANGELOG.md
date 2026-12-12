# @lynx-js/lynx-xml

## 0.3.0

### Minor Changes

- Expose the JSON object in the LynXML root `config` attribute as `result.config` on a successful parse. For example, `<lynx engine-version="4.2" config='{"defaultDisplayLinear":true}'>` overrides the Web page's default layout setting. ([#4551](https://github.com/lynx-family/lynx-stack/pull/4551))

## 0.2.0

### Minor Changes

- Return the root `engine-version` attribute as `engineVersion` on successful `parseLynxXML` results. ([#4539](https://github.com/lynx-family/lynx-stack/pull/4539))

## 0.1.0

### Minor Changes

- Extract the single-file Lynx XML parser into the `@lynx-js/lynx-xml/parser` entry point and use it in the Web encoder. ([#4394](https://github.com/lynx-family/lynx-stack/pull/4394))

  Add `@lynx-js/lynx-xml` to the packages supported by `upgrade-rspeedy`.

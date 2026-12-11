// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * @packageDocumentation
 *
 * `@lynx-js/lynx-bundle-rslib-config` is the package that provides the configurations for bundling Lynx bundle with {@link https://rslib.rs/ | Rslib}.
 */
import type { RslibConfig } from '@rslib/core'

import {
  defineExternalBundleRslibConfig as createExternalBundleConfig,
} from './externalBundleRslibConfig.js'
import type {
  EncodeOptions,
  ExternalBundleLibConfig,
} from './externalBundleRslibConfig.js'
import { inferLynxmlEngineVersion } from './lynxmlEngineVersion.js'

/**
 * Get the rslib config for building Lynx external bundles.
 *
 * @remarks
 * An explicit `engineVersion` takes precedence over the version declared by
 * LynXML entries. With no explicit target, the bundle uses their shared
 * version when available and otherwise defaults to `'3.5'`.
 *
 * @example
 * ```js
 * import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config'
 * import { pluginReactLynx, LAYERS } from '@lynx-js/react-rsbuild-plugin'
 *
 * export default defineExternalBundleRslibConfig({
 *   id: 'utils-lib',
 *   source: {
 *     entry: {
 *       // lynx.loadScript('background', ...) on the background thread
 *       background: { import: './src/background.ts', layer: LAYERS.BACKGROUND },
 *       // lynx.loadScript('main', ...) on the main thread
 *       main: { import: './src/main.ts', layer: LAYERS.MAIN_THREAD },
 *       // 'shared' on the background thread and 'shared__main-thread' on the main thread
 *       shared: './src/shared.ts',
 *     },
 *   },
 *   plugins: [pluginReactLynx()],
 * })
 * ```
 *
 * @public
 */
export function defineExternalBundleRslibConfig(
  userLibConfig: ExternalBundleLibConfig,
  encodeOptions: EncodeOptions = {},
): RslibConfig {
  const config = createExternalBundleConfig(userLibConfig, encodeOptions)
  if (encodeOptions.engineVersion === undefined) {
    const bundleName = userLibConfig.id ?? 'index'
    const filename = `${bundleName}.${encodeOptions.target ?? 'lynx'}.bundle`
    config.plugins!.push(inferLynxmlEngineVersion(filename))
  }
  return config
}

export {
  LAYERS,
  builtInExternalsPresetDefinitions,
  reactLynxExternalsPreset,
  DEFAULT_EXTERNAL_BUNDLE_LIB_CONFIG as defaultExternalBundleLibConfig,
} from './externalBundleRslibConfig.js'
export type {
  EncodeOptions,
  ExposedLayers,
  ExternalBundleLibConfig,
  ExternalObject,
  Externals,
  ExternalsPresetDefinition,
  ExternalsPresetDefinitions,
  ExternalsPresets,
  ExternalsPresetValue,
  OutputConfig,
} from './externalBundleRslibConfig.js'
export { MainThreadRuntimeWrapperWebpackPlugin } from './webpack/MainThreadRuntimeWrapperWebpackPlugin.js'
export type { MainThreadRuntimeWrapperWebpackPluginOptions } from './webpack/MainThreadRuntimeWrapperWebpackPlugin.js'

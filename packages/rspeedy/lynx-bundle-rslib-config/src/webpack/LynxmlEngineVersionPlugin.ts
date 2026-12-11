// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rspack } from '@rslib/core'

import type { LynxTemplatePlugin } from '@lynx-js/template-webpack-plugin'

export type GetLynxmlDocument = (
  compilation: Rspack.Compilation,
  file: string,
) => Promise<{ engineVersion: string }>

export class LynxmlEngineVersionPlugin {
  constructor(
    private template: typeof LynxTemplatePlugin,
    private filename: string,
    private getDocument: GetLynxmlDocument,
  ) {}

  apply(compiler: Rspack.Compiler): void {
    const name = LynxmlEngineVersionPlugin.name
    compiler.hooks.thisCompilation.tap(name, compilation => {
      this.template.getLynxTemplatePluginHooks(compilation).beforeEncode
        .tapPromise(name, async args => {
          if (args.filenameTemplate !== this.filename) return args

          // Only direct entry modules set the target. Inline Islands and other
          // transitive dependencies inherit it, even when they also use LynXML.
          const files = new Set<string>()
          for (const group of args.chunkGroups) {
            if (!group.isInitial() || group.name == null) continue
            const entry = compilation.entries.get(group.name)
            for (const dep of entry?.dependencies ?? []) {
              const module = compilation.moduleGraph.getResolvedModule(dep)
              if (module instanceof compiler.webpack.NormalModule) {
                const file = module.resourceResolveData?.path
                if (file?.endsWith('.lynxml')) files.add(file)
              }
            }
          }

          const versions = new Set<string>()
          for (const file of files) {
            const { engineVersion } = await this.getDocument(compilation, file)
            versions.add(engineVersion)
          }
          const options = args.encodeData.compilerOptions
          const [version] = versions
          if (versions.size > 1) {
            compilation.warnings.push(
              new compiler.webpack.WebpackError(
                `${args.filenameTemplate}: LynXML entries declare different engine versions (${
                  [...versions].sort().join(', ')
                }). Using "${options.targetSdkVersion}". Set engineVersion to choose a target for this bundle.`,
              ),
            )
          } else if (version !== undefined) {
            options.targetSdkVersion = version
          }
          return args
        })
    })
  }
}

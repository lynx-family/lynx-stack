// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { promisify } from 'node:util'

import type { Rspack } from '@rsbuild/core'

import { parseLynxXML } from '@lynx-js/lynx-xml/parser'

const metadataKey: unique symbol = Symbol.for(
  '@lynx-js/rsbuild-plugin:lynxml-metadata-by-file',
)
interface Metadata {
  engineVersion: string
}
type Compilation =
  & Pick<Rspack.Compilation, 'fileDependencies' | 'inputFileSystem'>
  & {
    [metadataKey]?: Map<string, Promise<Metadata>>
  }

function metadataByFile(
  compilation: Compilation,
): Map<string, Promise<Metadata>> {
  return compilation[metadataKey] ??= new Map()
}

export function getLynxmlMetadata(
  compilation: Compilation,
  file: string,
): Promise<Metadata> {
  const index = metadataByFile(compilation)
  let metadata = index.get(file)
  if (!metadata) {
    metadata = readMetadata(compilation, file)
    index.set(file, metadata)
  }
  return metadata
}

async function readMetadata(
  compilation: Compilation,
  file: string,
): Promise<Metadata> {
  const fs = compilation.inputFileSystem
  if (!fs) {
    throw new Error(
      `Cannot read LynXML metadata for ${file}: missing input filesystem`,
    )
  }
  compilation.fileDependencies.add(file)
  const source = await promisify(fs.readFile.bind(fs))(file)
  if (source === undefined) {
    throw new Error(`Cannot read LynXML metadata for ${file}: no content`)
  }
  const parsed = parseLynxXML(source.toString('utf8'))
  if (!parsed.success) {
    throw new Error(`${file}: ${parsed.error.formattedMessage}`)
  }
  return { engineVersion: parsed.engineVersion }
}

export default function lynxmlLoader(
  this: Rspack.LoaderContext<{
    section: 'main' | 'background' | 'style'
    includeStyle?: boolean
  }>,
  source: string,
): string {
  const parsed = parseLynxXML(source)
  if (!parsed.success) throw new Error(parsed.error.formattedMessage)

  const { section, includeStyle } = this.getOptions()
  if (section === 'style') return parsed.style ?? ''
  metadataByFile(this._compilation).set(
    this.resourcePath,
    Promise.resolve({
      engineVersion: parsed.engineVersion,
    }),
  )
  const script = section === 'main'
    ? parsed.mainThreadScript
    : parsed.backgroundThreadScript ?? ''
  if (!includeStyle || parsed.style === undefined) return script

  // Match the normal CSS pipeline while resolving URLs beside the original XML.
  const loader = this.loaders[this.loaderIndex]!.path
  const style =
    `${this.resourcePath}.css!=!${loader}?{"section":"style"}!${this.resource}`
  return `${script}\n;require(${JSON.stringify(style)});\n`
}

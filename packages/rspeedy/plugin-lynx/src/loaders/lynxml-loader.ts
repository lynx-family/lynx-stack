// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { promisify } from 'node:util'

import type { Rspack } from '@rsbuild/core'

import { parseLynxXML } from '@lynx-js/lynx-xml/parser'
import type { LynxXMLParseSuccess } from '@lynx-js/lynx-xml/parser'

const documentsKey: unique symbol = Symbol.for(
  '@lynx-js/rsbuild-plugin:lynxml-documents-by-file',
)
type Document = Readonly<Extract<LynxXMLParseSuccess, { page?: undefined }>>
type Compilation = Rspack.Compilation & {
  [documentsKey]?: Map<string, Promise<Document>>
}

export function getLynxmlDocument(
  compilation: Compilation,
  file: string,
  source?: string,
): Promise<Document> {
  const documents = compilation[documentsKey] ??= new Map<
    string,
    Promise<Document>
  >()
  let document = documents.get(file)
  if (!document) {
    document = parseDocument(compilation, file, source)
    documents.set(file, document)
  }
  return document
}

async function parseDocument(
  compilation: Compilation,
  file: string,
  source?: string,
): Promise<Document> {
  const parsed = parseLynxXML(source ?? await readSource(compilation, file))
  if (!parsed.success) {
    throw new Error(`${file}: ${parsed.error.formattedMessage}`)
  }
  if (parsed.page !== undefined) {
    throw new Error(`${file}: '<page>' is not supported in lynxml-loader yet`)
  }
  return parsed
}

async function readSource(
  compilation: Compilation,
  file: string,
): Promise<string> {
  const fs = compilation.inputFileSystem
  if (!fs) {
    throw new Error(`Cannot read LynXML ${file}: missing input filesystem`)
  }
  compilation.fileDependencies.add(file)
  const source = await promisify(fs.readFile.bind(fs))(file)
  if (source === undefined) {
    throw new Error(`Cannot read LynXML ${file}: no content`)
  }
  return source.toString('utf8')
}

export default async function lynxmlLoader(
  this: Rspack.LoaderContext<{
    section: 'main' | 'background' | 'style'
    includeStyle?: boolean
  }>,
  source: string,
): Promise<string> {
  const parsed = await getLynxmlDocument(
    this._compilation,
    this.resourcePath,
    source,
  )
  const { section, includeStyle } = this.getOptions()
  if (section === 'style') return parsed.style ?? ''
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

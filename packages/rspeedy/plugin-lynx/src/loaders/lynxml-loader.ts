// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { promisify } from 'node:util'

import type { Rspack } from '@rsbuild/core'

import { parseLynxXMLResources } from '@lynx-js/lynx-xml/parser'
import type {
  LynxXMLElementNode,
  LynxXMLResource,
  LynxXMLResourceDocument,
} from '@lynx-js/lynx-xml/parser'

const documentsKey: unique symbol = Symbol.for(
  '@lynx-js/rsbuild-plugin:lynxml-documents-by-file',
)
type Document = Readonly<
  LynxXMLResourceDocument & {
    sections: Record<LynxXMLResource['kind'], LynxXMLResource[]>
    style: string | undefined
    mainThreadScript: string | undefined
    backgroundThreadScript: string | undefined
  }
>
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
  const parsed = parseLynxXMLResources(
    source ?? await readSource(compilation, file),
  )
  if (!parsed.success) {
    throw new Error(`${file}: ${parsed.error.formattedMessage}`)
  }
  const sections: Document['sections'] = { main: [], background: [], style: [] }
  for (const resource of parsed.resources) {
    sections[resource.kind].push(resource)
  }
  // Retain the original section fields for single-block consumers.
  return {
    ...parsed,
    sections,
    style: singleInline(sections.style),
    mainThreadScript: singleInline(sections.main),
    backgroundThreadScript: singleInline(sections.background),
  }
}

function singleInline(blocks: LynxXMLResource[]): string | undefined {
  const [first, second] = blocks
  return first && !second && first.src === undefined ? first.content : undefined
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

type LynxmlLoaderContext =
  & Rspack.LoaderContext<{
    section: LynxXMLResource['kind']
    includeStyle?: boolean
    index?: number
  }>
  & {
    lynxmlPage?: {
      loader: string
      transform(page: LynxXMLElementNode, script: string, file: string): string
    }
  }

export default async function lynxmlLoader(
  this: LynxmlLoaderContext,
  source: string,
): Promise<string> {
  const parsed = await getLynxmlDocument(
    this._compilation,
    this.resourcePath,
    source,
  )
  const { section, includeStyle, index } = this.getOptions()
  const blocks = parsed.sections[section]
  if (index !== undefined) {
    const block = blocks[index]
    if (!block || block.src !== undefined) {
      throw new Error(
        `${this.resourcePath}: invalid inline ${section} index ${index}`,
      )
    }
    return block.content
  }
  if (section === 'style') return parsed.style ?? ''

  // Only a consumer in this request's loader chain can claim its page.
  const handler = section === 'main' ? this.lynxmlPage : undefined
  const claimed = handler
    && this.loaders.slice(0, this.loaderIndex).some(loader =>
      loader.path === handler.loader
    )
  let script = threadScript(
    this,
    section,
    blocks,
    claimed ? handler.loader : undefined,
  )
  if (section === 'main' && parsed.page) {
    if (!claimed) {
      throw new Error(
        `${this.resourcePath}: <page> requires a LynXML page transform. Configure the build plugin for this entry.`,
      )
    }
    script = handler.transform(parsed.page, script, this.resourcePath)
  }
  if (!includeStyle || parsed.sections.style.length === 0) return script

  // Each style enters the CSS pipeline in cascade order. Inline URLs resolve
  // relative to the XML, external URLs relative to the stylesheet itself.
  const styles = parsed.sections.style.map((style, index) => {
    const request = style.src ?? inlineRequest(this, 'style', index)
    return `require(${JSON.stringify(request)});`
  })
  return `${script}\n;${styles.join('\n')}\n`
}

function inlineRequest(
  context: LynxmlLoaderContext,
  section: LynxXMLResource['kind'],
  index: number,
  entryLoader?: string,
): string {
  const loader = context.loaders[context.loaderIndex]!.path
  const options = JSON.stringify({ section, index })
  const request = `${loader}?${options}!${context.resource}`
  if (section === 'style') return `${context.resourcePath}.css!=!${request}`
  const entry = entryLoader ? `${entryLoader}!` : ''
  return `${context.resourcePath}.__lynxml_script!=!!!${entry}${request}`
}

// Compile blocks as separate modules. Only the dependency edges are generated,
// keeping each script's directives, scope and relative imports intact.
function threadScript(
  context: LynxmlLoaderContext,
  section: 'main' | 'background',
  scripts: LynxXMLResource[],
  entryLoader?: string,
): string {
  if (scripts.length === 0) return ''
  const single = singleInline(scripts)
  if (single !== undefined) return single

  return scripts.map((block, index) => {
    const last = index === scripts.length - 1
    if (block.src !== undefined && block.async) {
      throw new Error(
        `${context.resourcePath}: async script src is not supported in synchronous LynXML bundles: ${block.src}`,
      )
    }
    const request = block.src
      ?? inlineRequest(context, section, index, last ? entryLoader : undefined)
    return `${last ? 'module.exports = ' : ''}require(${
      JSON.stringify(request)
    });`
  }).join('\n')
}

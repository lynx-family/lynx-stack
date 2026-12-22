// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createContext, runInContext } from 'node:vm'

import { rstest } from '@rstest/core'

export interface LynxmlNode {
  id: number
  children: LynxmlNode[]
  text?: string
  className?: string
}

export interface LabelModule {
  create(): {
    render(
      context: { container: LynxmlNode, pageId: number },
      props: { title: string },
    ): void
    update(props: { title: string }): void
    onBackgroundReady(props: { title: string }): void
    dispose(): void
  }
}

interface Message {
  type: string
  data?: unknown
}

function eventTarget() {
  const listeners = new Map<string, Set<(event: Message) => void>>()
  return {
    addEventListener(type: string, listener: (event: Message) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(listener)
    },
    removeEventListener(type: string, listener: (event: Message) => void) {
      listeners.get(type)?.delete(listener)
    },
    emit(event: Message) {
      for (const listener of [...listeners.get(event.type) ?? []]) {
        listener(event)
      }
    },
    count() {
      return [...listeners.values()].reduce((sum, set) => sum + set.size, 0)
    },
  }
}

export function createLynxmlHost() {
  const engine = eventTarget()
  const native = eventTarget()
  const mainMessages = eventTarget()
  const backgroundMessages = eventTarget()
  const pending: Array<() => void> = []
  function dispatch(target: ReturnType<typeof eventTarget>, event: Message) {
    if (!Object.hasOwn(event, 'data') || event.data === undefined) {
      throw new Error(
        'ContextProxy dispatchEvent requires an explicit data payload',
      )
    }
    pending.push(() => target.emit(event))
  }
  const flush = rstest.fn()
  let nextId = 0
  let page: LynxmlNode | undefined
  const node = (text?: string): LynxmlNode => ({
    id: ++nextId,
    children: [],
    ...(text === undefined ? {} : { text }),
  })
  const parents = new WeakMap<LynxmlNode, LynxmlNode>()
  const main = createContext({
    lynx: {
      getEngine: () => engine,
      getNative: () => native,
      getJSContext: () => ({
        ...mainMessages,
        dispatchEvent: (event: Message) => dispatch(backgroundMessages, event),
      }),
    },
    __CreatePage: () => page = node(),
    __GetPageElement: () => page,
    __CreateView: () => node(),
    __CreateText: () => node(),
    __CreateRawText: (text: string) => node(text),
    __SetClasses: (element: LynxmlNode, className: string) => {
      element.className = className
    },
    __GetElementUniqueID: (element: LynxmlNode) => element.id,
    __GetChildren: (element: LynxmlNode) => element.children,
    __GetParent: (element: LynxmlNode) => parents.get(element),
    __ElementIsEqual: (a: LynxmlNode, b: LynxmlNode) => a.id === b.id,
    __AppendElement: (parent: LynxmlNode, child: LynxmlNode) => {
      parents.set(child, parent)
      parent.children.push(child)
    },
    __SetAttribute: (element: LynxmlNode, key: string, value: string) => {
      if (key === 'text') element.text = value
    },
    __RemoveElement: (parent: LynxmlNode, child: LynxmlNode) => {
      const index = parent.children.indexOf(child)
      if (index === -1) throw new Error('Cannot remove a non-child')
      parents.delete(child)
      parent.children.splice(index, 1)
    },
    __FlushElementTree: flush,
  })
  const backgroundLynx = {
    getCoreContext: () => ({
      ...backgroundMessages,
      dispatchEvent: (event: Message) => dispatch(mainMessages, event),
    }),
    Promise,
  }
  const backgroundModules = new Map<string, object>()
  let backgroundExports: object | undefined
  const background = createContext({
    lynx: backgroundLynx,
    tt: {
      define(
        name: string,
        factory: (
          require: undefined,
          module: { exports: object },
          exports: object,
          ...injected: unknown[]
        ) => void,
      ) {
        const entryModule = { exports: {} }
        factory(
          undefined,
          entryModule,
          entryModule.exports,
          // RuntimeWrapperWebpackPlugin injects 13 globals before lynx.
          ...Array.from({ length: 13 }, () => undefined),
          backgroundLynx,
        )
        backgroundModules.set(name, entryModule.exports)
        backgroundExports = entryModule.exports
      },
      require: (name: string) => backgroundModules.get(name),
    },
  })

  function textContent(element: LynxmlNode): string {
    return element.text
      ?? element.children.map(child => textContent(child)).join('')
  }

  return {
    mainMessages,
    native,
    pending,
    flush,
    node,
    get page() {
      return page
    },
    rows: (container: LynxmlNode) =>
      container.children.map(child => textContent(child)),
    runMain: (script: string) => runInContext(script, main) as unknown,
    runBackground: (script: string) =>
      runInContext(script, background) as unknown,
    runBackgroundModule(script: string): unknown {
      backgroundExports = undefined
      runInContext(script, background)
      return backgroundExports
    },
    emitEngine(type: string, data: object = {}, options: object = {}) {
      // Native payloads belong to the receiving VM, including flush options.
      const payload = runInContext(
        `JSON.parse(${JSON.stringify(JSON.stringify([data, options]))})`,
        main,
      ) as unknown
      engine.emit({ type, data: payload })
    },
    drain() {
      while (pending.length > 0) pending.shift()!()
    },
  }
}

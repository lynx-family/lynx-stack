// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { describe, expect, rstest, test } from '@rstest/core'

let registeredOnExit: ((signal: number) => Promise<void>) | undefined

rstest.mock('exit-hook', () => ({
  asyncExitHook: rstest.fn((cb: (signal: number) => Promise<void>) => {
    registeredOnExit = cb
    return () => {
      registeredOnExit = undefined
    }
  }),
  gracefulExit: rstest.fn(),
}))

describe('CLI - exit', () => {
  test('awaits registered beforeExit callbacks, shares in-flight shutdown, and supports unregister', async () => {
    const { registerBeforeExit } = await import('../../src/cli/exit.js')

    let resolveCleanup!: () => void
    const cleanupPromise = new Promise<void>((resolve) => {
      resolveCleanup = resolve
    })
    const activeCallback = rstest.fn(() => cleanupPromise)
    const unregisteredCallback = rstest.fn(() => Promise.resolve())

    registerBeforeExit(activeCallback)
    const unregister = registerBeforeExit(unregisteredCallback)
    unregister()

    expect(registeredOnExit).toBeDefined()

    let firstDone = false
    let secondDone = false
    const first = registeredOnExit!(130).then(() => {
      firstDone = true
    })
    // Re-entrant exit call while cleanup is in flight should await the same promise.
    const second = registeredOnExit!(1).then(() => {
      secondDone = true
    })

    await Promise.resolve()
    expect(activeCallback).toHaveBeenCalledTimes(1)
    expect(unregisteredCallback).not.toHaveBeenCalled()
    expect(firstDone).toBe(false)
    expect(secondDone).toBe(false)

    resolveCleanup()
    await Promise.all([first, second])

    expect(firstDone).toBe(true)
    expect(secondDone).toBe(true)
    expect(activeCallback).toHaveBeenCalledTimes(1)
  })
})

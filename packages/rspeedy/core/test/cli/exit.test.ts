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
  test('runs registered beforeExit callbacks on exit and supports unregister', async () => {
    const { registerBeforeExit } = await import('../../src/cli/exit.js')

    const activeCallback = rstest.fn(() => Promise.resolve())
    const unregisteredCallback = rstest.fn(() => Promise.resolve())

    registerBeforeExit(activeCallback)
    const unregister = registerBeforeExit(unregisteredCallback)
    unregister()

    expect(registeredOnExit).toBeDefined()
    await registeredOnExit!(130)

    expect(activeCallback).toHaveBeenCalledTimes(1)
    expect(unregisteredCallback).not.toHaveBeenCalled()

    // Subsequent exit invocations should not re-run cleared callbacks.
    await registeredOnExit!(130)
    expect(activeCallback).toHaveBeenCalledTimes(1)
  })
})

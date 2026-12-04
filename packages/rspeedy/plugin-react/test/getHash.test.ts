// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { NormalizedEnvironmentConfig } from '@rsbuild/core'
import { describe, expect, test } from '@rstest/core'

import { getHash } from '../src/entry.js'

function createConfig(filenameHash: unknown): NormalizedEnvironmentConfig {
  return {
    output: {
      filenameHash,
    },
  } as NormalizedEnvironmentConfig
}

describe('getHash', () => {
  describe('production', () => {
    test('returns default hash for undefined or true', () => {
      expect(getHash(createConfig(undefined), true, false)).toBe(
        '.[contenthash:8]',
      )
      expect(getHash(createConfig(true), true, false)).toBe('.[contenthash:8]')
    })

    test('returns empty hash for false or empty string', () => {
      expect(getHash(createConfig(false), true, false)).toBe('')
      expect(getHash(createConfig(''), true, false)).toBe('')
    })

    test('returns custom hash for non-empty string', () => {
      expect(getHash(createConfig('contenthash'), true, false)).toBe(
        '.[contenthash]',
      )
    })

    test('supports normalized object form from @rsbuild/core >= 2.3.8', () => {
      expect(
        getHash(
          createConfig({ enable: true, format: 'contenthash:8' }),
          true,
          false,
        ),
      ).toBe('.[contenthash:8]')
      expect(
        getHash(
          createConfig({ enable: 'always', format: 'contenthash:10' }),
          true,
          false,
        ),
      ).toBe('.[contenthash:10]')
      expect(
        getHash(
          createConfig({ enable: false, format: 'contenthash:10' }),
          true,
          false,
        ),
      ).toBe('')
    })
  })

  describe('development', () => {
    test('returns empty hash by default or for true/false/empty string', () => {
      expect(getHash(createConfig(undefined), false, false)).toBe('')
      expect(getHash(createConfig(true), false, false)).toBe('')
      expect(getHash(createConfig(false), false, false)).toBe('')
      expect(getHash(createConfig(''), false, false)).toBe('')
    })

    test('returns custom hash for non-empty string', () => {
      expect(getHash(createConfig('contenthash'), false, false)).toBe(
        '.[contenthash]',
      )
    })

    test('supports normalized object form from @rsbuild/core >= 2.3.8', () => {
      expect(
        getHash(
          createConfig({ enable: true, format: 'contenthash:8' }),
          false,
          false,
        ),
      ).toBe('.[contenthash:8]')
      expect(
        getHash(
          createConfig({ enable: 'always', format: 'contenthash:10' }),
          false,
          false,
        ),
      ).toBe('.[contenthash:10]')
      expect(
        getHash(
          createConfig({ enable: false, format: 'contenthash:10' }),
          false,
          false,
        ),
      ).toBe('')
    })
  })
})
